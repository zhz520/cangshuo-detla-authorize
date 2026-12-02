import metadata from '../package.json' with { type: 'json' }
import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,randomUUID} from 'node:crypto'
import {AuthorityStore} from '../server/store.mjs'
import {createAuthorityServer} from '../server/http.mjs'

test('operations HTTP routes support a complete isolated customer/project/license workflow',async()=>{
 const {privateKey}=generateKeyPairSync('ed25519',{privateKeyEncoding:{type:'pkcs8',format:'pem'}})
 const store=new AuthorityStore({database:':memory:',privateKey,ownerUsername:'owner',ownerPassword:'HTTP-test-only-password-2026'})
 const server=createAuthorityServer(store,{staticDirectory:new URL('../dist/',import.meta.url).pathname.replace(/^\/([A-Za-z]:)/,'$1')});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
 const base='http://127.0.0.1:'+server.address().port;let cookie='',csrf='';const checked=[]
 async function call(route,method='GET',body,expected=200){const response=await fetch(base+route,{method,headers:{Cookie:cookie,'X-CSRF-Token':csrf,...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});const result=await response.json();assert.equal(response.status,expected,method+' '+route+': '+JSON.stringify(result));checked.push(method+' '+route);return {result,response}}
 try{
  assert.equal((await call('/health')).result.version, metadata.version);await call('/api/session');await call('/api/data','GET',undefined,401)
  await call('/api/wechat-template-schemes','GET',undefined,401)
  const login=await call('/api/login','POST',{username:'owner',password:'HTTP-test-only-password-2026'});cookie=login.response.headers.get('set-cookie').split(';')[0];csrf=login.result.csrf
  await call('/api/data');await call('/api/public-key')
  const selectNewOrder=rows=>rows.find(row=>row.role==='ADMIN'&&row.scenario==='new_order')
  const defaultScheme=selectNewOrder((await call('/api/wechat-template-schemes?productId=detla')).result)
  assert.equal(defaultScheme.source,'DEFAULT')
  assert(defaultScheme.example&&defaultScheme.fieldSuggestions.length)
  assert.deepEqual(defaultScheme.fields,{})
  assert.equal(defaultScheme.templateIdShort,'');assert.deepEqual(defaultScheme.keywordNames,[])
  await call('/api/wechat-template-schemes','POST',{role:'ADMIN',scenario:'new_order',name:'非法方案',fields:{thing1:'message'},keywordNames:['无编号']},400)
  const spec={productId:'detla',role:'ADMIN',scenario:'new_order',name:'管理员 · 新订单',mappingMode:'SEMANTIC',templateIdShort:'TEST001',keywordNames:['服务','单号'],fields:{},fieldSuggestions:[{label:'服务',type:'thing',source:'message'},{label:'单号',type:'character_string',source:'orderNo'}],status:'ACTIVE'}
  const scheme=(await call('/api/wechat-template-schemes','POST',spec,201)).result
  const schemes=(await call('/api/wechat-template-schemes?productId=detla')).result
  assert.deepEqual(selectNewOrder(schemes).fields,{})
  assert.deepEqual(selectNewOrder(schemes).fieldSuggestions,spec.fieldSuggestions)
  assert.equal(selectNewOrder(schemes).mappingMode,'SEMANTIC')
  assert(!schemes.some(row=>row.id===defaultScheme.id))
  await call('/api/wechat-template-schemes/'+scheme.id,'PUT',{...spec,expectedVersion:0},409)
  await call('/api/wechat-template-schemes/'+scheme.id,'PUT',{...spec,expectedVersion:1})
  await call('/api/wechat-template-schemes/'+scheme.id+'/status','PATCH',{status:'DISABLED',expectedVersion:1},409)
  const disabledScheme=(await call('/api/wechat-template-schemes/'+scheme.id+'/status','PATCH',{status:'DISABLED',expectedVersion:2})).result
  assert.equal(disabledScheme.status,'DISABLED');assert.equal(disabledScheme.version,3)
  await call('/api/wechat-template-schemes/batch','POST',{action:'PUBLISH',items:[{id:scheme.id,expectedVersion:3}]})
  await call('/api/wechat-template-schemes/batch','POST',{action:'DELETE',items:[{id:scheme.id}]})
  assert.deepEqual(selectNewOrder((await call('/api/wechat-template-schemes')).result),defaultScheme)
  const imported=(await call('/api/wechat-template-schemes/import','POST',{mode:'CREATE_ONLY',schemes:[{...spec,status:'DRAFT'}]},201)).result
  assert.equal(imported.created,1)
  await call('/api/wechat-template-schemes/import','POST',{mode:'CREATE_ONLY',schemes:[spec]},409)
  const upserted=(await call('/api/wechat-template-schemes/import','POST',{mode:'UPSERT',schemes:[{...spec,name:'HTTP 导入更新',status:'ACTIVE'}]},201)).result
  assert.equal(upserted.updated,1)
  await call('/api/wechat-template-schemes/'+upserted.schemes[0].id,'DELETE')
  assert.deepEqual(selectNewOrder((await call('/api/wechat-template-schemes')).result),defaultScheme)
  await call('/api/customers','POST',{id:'http-customer',name:'接口测试'},201)
  await call('/api/customers/http-customer','PUT',{name:'更新名称',note:'隔离测试',status:'ACTIVE'})
  const detlaProject=(await call('/api/projects','POST',{customerId:'http-customer',productId:'detla',name:'HTTP 电竞项目',maintenanceUntil:'2030-12-01T00:00:00Z'},201)).result.id
  const detlaInstance=randomUUID()
  await call('/api/instances','POST',{id:detlaInstance,customerId:'http-customer',projectId:detlaProject,name:'HTTP 电竞实例',domains:['detla-http.example.com']},201)
  const instanceList=(await call('/api/wechat-template-instances')).result
  assert.equal(instanceList.length,1);assert.equal(instanceList[0].instanceId,detlaInstance)
  await call('/api/wechat-template-instances/'+detlaInstance,'PUT',{expectedRevision:0,confirmDomain:'detla-http.example.com',schemes:[{role:'ADMIN',scenario:'staff_approved',name:'HTTP 审批提醒',templateHint:'人员录入审批通过提醒',templateIdShort:'52838',keywordNames:['审批人','审批时间'],fieldSuggestions:[{label:'审批人',type:'thing',source:'approvalOperator'},{label:'审批时间',type:'time',source:'approvalTime'}]}]})
  const effective=(await call('/api/wechat-template-instances/'+detlaInstance+'/effective')).result
  assert.equal(effective.effective.find(row=>row.scenario==='staff_approved').effectiveOrigin,'INSTANCE')
  await call('/api/products','POST',{id:'other',name:'其他网站',kind:'WEB'},201)
  await call('/api/products/other','PUT',{name:'其他网站',kind:'WEB',repository:'owner/other'})
  const project=(await call('/api/projects','POST',{customerId:'http-customer',productId:'other',name:'独立项目',maintenanceUntil:'2030-12-01T00:00:00Z'},201)).result.id
  await call('/api/projects/'+project,'PUT',{name:'独立项目',maintenanceUntil:'2031-12-01T00:00:00Z',depositAmountCents:10000,balanceAmountCents:20000})
  const id=randomUUID();await call('/api/instances','POST',{id,customerId:'http-customer',projectId:project,name:'接口实例',domains:['http.example.com']},201)
  await call('/api/instances/'+id,'PUT',{name:'接口实例',domains:['http.example.com'],maintenanceUntil:'2031-12-01T00:00:00Z'})
  const identity=(await call('/api/instances/'+id+'/identity')).result
  await call('/api/client/report','POST',{license:identity,version:'1.2.0'})
  await call('/api/usage/accounts/'+id+'/credit','POST',{amountCents:1000,reference:'http-test-credit'})
  const usageAccounts=(await call('/api/usage/accounts')).result
  assert.equal(usageAccounts.find(row=>row.instance_id===id).balance_cents,1000)
  await call('/api/client/identity/verify','POST',{license:identity,version:'1.15.0',idempotencyKey:'http-identity-0001',realName:'张三',idNumber:'11010519491231002X'},401)
  await call('/api/modules','POST',{id:'http_module',productId:'other',name:'测试功能',description:'接口测试',minVersion:'1.2.0'},201)
  await call('/api/modules/http_module','PUT',{priceCents:100,termDays:365,status:'ACTIVE'})
  await call('/api/modules','POST',{id:'module_crud',productId:'other',name:'增删改查测试',description:'新增',minVersion:'1.2.0',priceCents:10000,status:'ACTIVE'},201)
  await call('/api/modules/module_crud','PUT',{name:'增删改查测试已修改',description:'修改后',minVersion:'1.3.0',priceCents:20000,status:'DRAFT'})
  await call('/api/modules/module_crud','DELETE')
  assert(!store.lists().modules.some(row=>row.id==='module_crud'))
  const preview=(await call('/api/orders/preview?instanceId='+encodeURIComponent(id)+'&moduleId=http_module')).result
  assert.equal(preview.priceCents,100);assert.equal(preview.termDays,365);assert.equal(preview.renewal,false);assert.equal(preview.days,365)
  const cancelled=(await call('/api/orders','POST',{instanceId:id,moduleId:'http_module'},201)).result
  await call('/api/orders/'+cancelled.id+'/cancel','POST',{reason:'interface-test'})
  assert.equal(store.lists().orders.find(row=>row.id===cancelled.id).status,'CANCELLED')
  const order=(await call('/api/orders','POST',{instanceId:id,moduleId:'http_module'},201)).result
  await call('/api/orders/'+order.id+'/paid','POST',{reference:'isolated-test'})
  const license=(await call('/api/orders/'+order.id+'/issue','POST',{})).result
  await call('/api/licenses/'+license.id)
  let entitlements=(await call('/api/entitlements')).result
  assert.equal(entitlements.length,1);assert.equal(entitlements[0].module_name,'测试功能');assert.equal(entitlements[0].enabled,true)
  const disabled=(await call('/api/entitlements/'+id+'/http_module','PUT',{enabled:false})).result
  assert.equal(disabled.enabled,false)
  const disabledReport=(await call('/api/client/report','POST',{license:identity,version:'1.2.0'})).result
  const disabledClaims=JSON.parse(Buffer.from(disabledReport.license.payload,'base64url')),disabledProject=JSON.parse(Buffer.from(disabledReport.project.payload,'base64url'))
  assert.deepEqual(disabledClaims.features,['core_platform']);assert.equal(disabledClaims.featureStartsAt,undefined);assert.equal(disabledProject.featureEnabled.http_module,false)
  assert(disabledProject.featureStartsAt.http_module);assert(disabledProject.featureExpiresAt.http_module)
  await call('/api/entitlements/'+id+'/http_module/renew','POST',{},404)
  const renewalQuote=(await call('/api/orders/preview?instanceId='+encodeURIComponent(id)+'&moduleId=http_module')).result
  assert.equal(renewalQuote.renewal,true)
  const renewalOrder=(await call('/api/orders','POST',{instanceId:id,moduleId:'http_module'},201)).result
  await call('/api/orders/'+renewalOrder.id+'/paid','POST',{reference:'renewal-test'})
  await call('/api/orders/'+renewalOrder.id+'/issue','POST',{})
  entitlements=(await call('/api/entitlements')).result;assert.equal(entitlements[0].enabled,true)
  await call('/api/entitlements/'+id+'/http_module','DELETE')
  entitlements=(await call('/api/entitlements')).result;assert.equal(entitlements.length,0)
  const manualFrom=new Date().toISOString(),manualUntil=new Date(Date.now()+30*86400000).toISOString()
  await call('/api/entitlements','POST',{instanceId:id,moduleId:'http_module',validFrom:manualFrom,validUntil:manualUntil,enabled:true},201)
  await call('/api/entitlements/'+id+'/http_module','PUT',{enabled:false,validFrom:manualFrom,validUntil:manualUntil})
  await call('/api/entitlements/'+id+'/http_module','DELETE')
  await call('/api/payments/wechat_pay','PUT',{enabled:false,methods:['H5'],config:{}})
  const mailSettings=(await call('/api/mail/settings','PUT',{enabled:true,host:'smtp.example.com',port:465,security:'TLS',username:'operator@example.com',password:'TEST-ONLY-NOT-REAL',from:'operator@example.com',operatorEmails:['operator@example.com','second-operator@example.com','OPERATOR@example.com']})).result
  assert.deepEqual(mailSettings.operatorEmails,['operator@example.com','second-operator@example.com'])
  await call('/api/mail/test','POST',{recipient:'recipient@example.com, RECIPIENT@example.com; second@example.com'})
  assert.equal(store.lists().mailQueue.filter(row=>row.event==='TEST').length,2)
  const mail=store.lists().mailQueue.find(row=>row.event==='TEST');store.db.prepare("UPDATE mail_queue SET status='FAILED' WHERE id=?").run(mail.id)
  await call('/api/mail/'+mail.id+'/retry','POST',{})
  await call('/api/releases','POST',{productId:'other',version:'2.0.0',channel:'stable',notes:'其他软件更新 https://github.com/owner/private/blob/main/secret',sourceUrl:'https://github.com/owner/other/releases/tag/v2.0.0'},201)
  await call('/api/products/other/releases/2.0.0/items','PUT',{items:[{id:'other_backend',name:'修复接口',description:'说明 https://github.com/owner/private',component:'backend',required:true}]})
  await call('/api/releases/2.0.0/publish','POST',{productId:'other'})
  assert.equal(store.db.prepare("SELECT status FROM release_catalog WHERE product_id='other' AND version='2.0.0'").get().status,'PUBLISHED')
  const publicReleases=await call('/public/releases')
  assert.doesNotMatch(JSON.stringify(publicReleases.result),/github\.com/i)
  const notes=await fetch(base+'/public/release-notes/other/2.0.0'),notesHtml=await notes.text()
  assert.equal(notes.status,200);assert.match(notesHtml,/其他软件更新/);assert.match(notesHtml,/修复接口/);assert.doesNotMatch(notesHtml,/github\.com/i)
  const report=await call('/api/client/report','POST',{license:identity,version:'1.2.0'})
  assert.match(report.result.updates.releases[0].sourceUrl,/\/public\/release-notes\/other\/2\.0\.0$/)
  assert.doesNotMatch(JSON.stringify(report.result.updates),/github\.com/i)
  assert.equal(report.result.modules.find(row=>row.id==='http_module').priceCents,100)
  await call('/api/releases','POST',{version:'2.0.0',channel:'stable',notes:'invalid link',sourceUrl:'not-url'},400)
  await call('/api/customers/http-customer','DELETE',undefined,409)
  await call('/api/no-such-route','GET',undefined,404)
  await call('/api/client/update-plan','POST',{license:identity,version:'1.2.0',selection:[]},400)
  await call('/api/client/artifact','POST',{},401)
  await call('/api/logout','POST',{});await call('/api/data','GET',undefined,401)
  assert(checked.length>=30)
 }finally{await new Promise(resolve=>server.close(resolve));store.close()}
})
