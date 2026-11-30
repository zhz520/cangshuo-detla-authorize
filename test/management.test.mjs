import test from 'node:test'
import assert from 'node:assert/strict'
import {createPublicKey,generateKeyPairSync,randomUUID,verify,createHash} from 'node:crypto'
import {ensureWechatTemplateLibrary} from '../server/migrations/wechat-template-library.mjs'
import {AuthorityStore} from '../server/store.mjs'
import {Releases,releaseItems} from '../server/releases.mjs'
import {Mailer,renderNotificationHtml} from '../server/mail.mjs'

function setup(){
 const {privateKey}=generateKeyPairSync('ed25519',{privateKeyEncoding:{type:'pkcs8',format:'pem'}})
 const store=new AuthorityStore({database:':memory:',privateKey,ownerUsername:'owner',ownerPassword:'Only-a-test-password-2026'})
 store.createCustomer({id:'a',name:'客户A'},'owner');store.createCustomer({id:'b',name:'客户B'},'owner')
 const project=store.management.saveProject(null,{customerId:'a',productId:'detla',name:'项目A',maintenanceUntil:'2028-12-01T00:00:00Z',notificationEmail:'customer@example.com'},'owner').id
 const instance=randomUUID();store.createInstance({id:instance,customerId:'a',projectId:project,name:'实例A',domains:['a.example.com']},'owner')
 return {store,project,instance,close:()=>store.close()}
}
test('instance template overrides are signed only for the selected instance and never change the product defaults',()=>{
 const {store,project,instance,close}=setup()
 try{
  const m=store.management, scoped=m.wechatInstanceTemplates, sibling=randomUUID(), other=randomUUID()
  store.createInstance({id:sibling,customerId:'a',projectId:project,name:'同项目实例',domains:['sibling.example.com']},'owner')
  const second=m.saveProject(null,{customerId:'b',productId:'detla',name:'项目B',maintenanceUntil:'2028-12-01T00:00:00Z'},'owner').id
  store.createInstance({id:other,customerId:'b',projectId:second,name:'其他客户',domains:['other.example.com']},'owner')
  const identities=new Map([instance,sibling,other].map(id=>[id,m.identity(id,'owner')]))
  const read=id=>{
   const envelope=store.reportVersion(identities.get(id),'1.23.11').project
   assert(verify(null,Buffer.from(envelope.format+'.'+envelope.payload),store.publicKey,Buffer.from(envelope.signature,'base64url')))
   return JSON.parse(Buffer.from(envelope.payload,'base64url')).wechatTemplates
  }
  const before=read(instance), global=m.wechatTemplateSchemes('detla')
  const item={role:'ADMIN',scenario:'new_order',name:'实例新订单',templateHint:'订单通知',templateIdShort:'12345',
    keywordNames:['商品名称'],fieldSuggestions:[{label:'商品名称',type:'thing',source:'productName'}]}
  const payload={expectedRevision:0,confirmDomain:'a.example.com',schemes:[item]}
  assert.throws(()=>scoped.replace(sibling,payload,'owner'),/域名或状态不匹配/)
  assert.throws(()=>scoped.replace(instance,{...payload,schemes:[item,item]},'owner'),/重复/)
  assert.throws(()=>scoped.replace(instance,{...payload,schemes:[{...item,templateIdShort:''}]},'owner'),/短编号/)
  assert.equal(scoped.get(instance).revision,0)
  const saved=scoped.replace(instance,payload,'owner')
  const select=claim=>claim.schemes.find(s=>s.role===item.role&&s.scenario===item.scenario)
  assert.equal(saved.revision,1)
  assert.equal(select(read(instance)).templateIdShort,'12345')
  assert.deepEqual(read(sibling),before)
  assert.deepEqual(read(other),before)
  assert.deepEqual(m.wechatTemplateSchemes('detla'),global)
  assert.throws(()=>scoped.replace(instance,payload,'owner'),/版本已变化/)
  assert.deepEqual(scoped.replace(instance,{...payload,expectedRevision:1},'owner'),saved)
  const edited=scoped.replace(instance,{...payload,expectedRevision:1,schemes:[{...item,name:'修订'}]},'owner')
  assert.equal(edited.schemes[0].id,saved.schemes[0].id)
  assert.equal(edited.schemes[0].version,2)
  scoped.replace(instance,{...payload,expectedRevision:2,schemes:[]},'owner')
  assert.deepEqual(read(instance),before)
 }finally{close()}
})
test('approval through 52838 is enrolled only in instance-scoped staff approval, never in generic review',()=>{
 const {store,instance,close}=setup()
 try{
  const m=store.management, scoped=m.wechatInstanceTemplates
  const item={role:'ADMIN',scenario:'staff_approved',name:'人员录入审批通过提醒',templateHint:'人员录入审批通过提醒',templateIdShort:'52838',
    keywordNames:['审批人','审批时间'],fieldSuggestions:[
      {label:'审批人',type:'thing',source:'approvalOperator'},{label:'审批时间',type:'time',source:'approvalTime'}]}
  const write=(...schemes)=>scoped.replace(instance,{expectedRevision:0,confirmDomain:'a.example.com',schemes},'owner')
  assert.throws(()=>write({...item,scenario:'staff_review'}),/不能用于其他事件/)
  assert.throws(()=>write({...item,role:'USER'}),/管理员、客服或打手/)
  assert.throws(()=>write({...item,fieldSuggestions:[item.fieldSuggestions[0],{label:'审批时间',type:'time',source:'time'}]}),/审批/)
  assert.throws(()=>m.createWechatTemplateScheme({...item,scenario:'staff_review',mappingMode:'SEMANTIC',status:'ACTIVE'},'owner'),/不能用于其他事件/)
  const result=write(item,{...item,role:'CS'},{...item,role:'PLAYER'})
  const signed=m.clientWechatTemplates('detla',instance).schemes.filter(s=>s.scenario==='staff_approved')
  assert.deepEqual(signed.map(s=>s.role),['ADMIN','CS','PLAYER'])
  assert.equal(result.revision,1)
  assert.equal(m.clientWechatTemplates('detla').schemes.filter(s=>s.scenario==='staff_approved').length,0)

  // Product-level staff_approved inherits across any new/existing instance without per-instance overrides
  assert.throws(()=>m.createWechatTemplateScheme({...item,role:'USER',mappingMode:'SEMANTIC',status:'ACTIVE'},'owner'),/管理员、客服或打手/)
  for(const role of ['ADMIN','CS','PLAYER']){
    m.createWechatTemplateScheme({...item,role,name:`产品级审批_${role}`,mappingMode:'SEMANTIC',status:'ACTIVE'},'owner')
  }
  const otherInstance=randomUUID()
  const otherProj=m.saveProject(null,{customerId:'b',productId:'detla',name:'项目C',maintenanceUntil:'2028-12-01T00:00:00Z'},'owner').id
  store.createInstance({id:otherInstance,customerId:'b',projectId:otherProj,name:'未覆盖实例',domains:['c.example.com']},'owner')
  const inherited=m.clientWechatTemplates('detla',otherInstance).schemes.filter(s=>s.scenario==='staff_approved')
  assert.deepEqual(inherited.map(s=>s.role),['ADMIN','CS','PLAYER'])
 }finally{close()}
})
test('Delta review is staff-only: reject new USER schemes and omit persisted invalid overrides from signed claims',()=>{
 const {store,instance,close}=setup()
 try {
  const m=store.management, scoped=m.wechatInstanceTemplates
  const scheme={role:'USER',scenario:'staff_review',name:'审核进度',templateHint:'审核进度',
    templateIdShort:'TEST_REVIEW',keywordNames:['审核状态'],fieldSuggestions:[{label:'审核状态',type:'thing',source:'status'}]}
  const put=schemes=>scoped.replace(instance,{expectedRevision:0,confirmDomain:'a.example.com',schemes},'owner')
  assert.throws(()=>put([scheme]),/管理员、客服或打手/)
  assert.throws(()=>m.createWechatTemplateScheme({...scheme,mappingMode:'SEMANTIC',status:'ACTIVE'},'owner'),/管理员、客服或打手/)
  const saved=put([{...scheme,role:'ADMIN'}])
  // Simulate an earlier center accepting an invalid customer override. Keep the row available for operator cleanup.
  store.db.prepare('UPDATE wechat_instance_template_sets SET schemes_json=? WHERE instance_id=?')
    .run(JSON.stringify([...saved.schemes,{...saved.schemes[0],role:'USER',id:randomUUID()}]),instance)
  const envelope=store.reportVersion(m.identity(instance,'owner'),'1.26.6').project
  assert(verify(null,Buffer.from(envelope.format+'.'+envelope.payload),store.publicKey,Buffer.from(envelope.signature,'base64url')))
  const rows=JSON.parse(Buffer.from(envelope.payload,'base64url')).wechatTemplates.schemes
  assert.deepEqual(rows.filter(x=>x.scenario==='staff_review').map(x=>x.role).sort(),['ADMIN','CS','PLAYER'])
  assert.equal(rows.find(x=>x.role==='ADMIN'&&x.scenario==='staff_review').templateIdShort,'TEST_REVIEW')
  assert.equal(rows.filter(x=>x.scenario==='staff_review'&&!x.templateIdShort).length,2)
  assert(scoped.get(instance).schemes.some(x=>x.role==='USER'))
 }finally{close()}
})
test('payment amount and complaint creation time remain distinct data sources in effective semantic schemes',()=>{
 const {store,instance,close}=setup()
 try {
  for(const [scenario,label,type,source] of [['new_order','实付金额','amount','paidAmount'],['complaint_status','投诉时间','time','complaintCreatedAt']]){
   const row=store.management.createWechatTemplateScheme({role:'USER',scenario,mappingMode:'SEMANTIC',status:'ACTIVE',
    name:'测试方案',templateHint:'测试通知',templateIdShort:'TEST_ONLY',keywordNames:[label],fieldSuggestions:[{label,type,source}]},'owner')
   assert.equal(store.management.clientWechatTemplates('detla',instance).schemes.find(s=>s.id===row.id).fieldSuggestions[0].source,source)
  }
 }finally{close()}
})
test('projects isolate products, repositories and customer instances',()=>{
 const f=setup(),{store}=f;try{
  store.management.saveProduct(null,{id:'shop',name:'商城',kind:'MINIAPP',repository:'owner/shop'},'owner')
  const project=store.management.saveProject(null,{customerId:'b',productId:'shop',name:'商城项目',maintenanceUntil:'2029-01-01T00:00:00Z'},'owner').id
  assert.throws(()=>store.createInstance({id:randomUUID(),customerId:'a',projectId:project,name:'越权',domains:['a.example.com']},'owner'),/不匹配/)
  assert.throws(()=>store.releaseService.create({productId:'shop',version:'1.0.0',channel:'stable',notes:'说明',sourceUrl:'https://github.com/zhz520/cangshuo-detla/releases/tag/v1.0.0'},'owner'),/客户端仓库/)
  assert.equal(store.lists().plugins,undefined)
  const identity=store.management.identity(f.instance,'owner');assert.equal(store.reportVersion(identity,'1.0.0').instanceId,f.instance)
 }finally{f.close()}
})
test('maintenance renewal synchronizes all project instances and reissues matching licenses',()=>{
 const f=setup(),{store,project,instance}=f;try{
  store.updateModule('advanced_income_reports',{priceCents:100,termDays:365,status:'ACTIVE'},'owner')
  const order=store.createOrder({instanceId:instance,moduleId:'advanced_income_reports'},'owner');store.grantMaintenance(order.id,{note:'test'},'owner');const first=store.issue(order.id,'owner').envelope
  store.management.saveProject(project,{name:'项目A',maintenanceUntil:'2029-01-01T00:00:00Z',pausePolicy:'STOP_ALL'},'owner')
  const report=store.reportVersion(first,'1.1.0'), claims=JSON.parse(Buffer.from(report.license.payload,'base64url')), projectClaims=JSON.parse(Buffer.from(report.project.payload,'base64url'))
  assert.equal(claims.expiresAt,'2029-01-01T00:00:00.000Z');assert.equal(claims.expiresAt,projectClaims.maintenanceUntil)
  assert(verify(null,Buffer.from(report.license.format+'.'+report.license.payload),store.publicKey,Buffer.from(report.license.signature,'base64url')))
  assert.equal(store.reportVersion(first,'1.1.0').license.payload,report.license.payload)
  store.management.saveProject(project,{name:'项目A',maintenanceUntil:'2020-01-01T00:00:00Z',pausePolicy:'STOP_ALL'},'owner')
  assert.equal(store.lists().projects[0].effective_status,'EXPIRED')
  assert.equal(JSON.parse(Buffer.from(store.reportVersion(first,'1.1.0').project.payload,'base64url')).maintenanceUntil,'2020-01-01T00:00:00.000Z')
 }finally{f.close()}
})
test('GitHub sync excludes previews and compares every higher semantic version for the correct product',async()=>{
 const f=setup(),{store}=f;try{
  const release=(version,prerelease=false)=>({tag_name:'v'+version,body:'test',html_url:'https://github.com/zhz520/cangshuo-detla/releases/tag/v'+version,published_at:'2026-10-31T00:00:00Z',prerelease,assets:[]})
  const service=new Releases(store,{fetcher:async()=>new Response(JSON.stringify([release('1.1.0'),release('1.10.0'),release('1.2.0'),release('2.0.0-preview.1',true)]))})
  await service.sync('detla',true);const result=store.management.clientUpdates('detla','1.1.0')
  assert.deepEqual(result.releases.map(row=>row.version),['1.2.0','1.10.0']);assert.equal(result.latestVersion,'1.10.0');assert.equal(result.updateAvailable,true)
  const unavailable=new Releases(store,{fetcher:async()=>new Response('{}',{status:503})});await assert.rejects(unavailable.sync('detla',true));assert.equal(store.management.clientUpdates('detla','1.1.0').latestVersion,'1.10.0')
 }finally{f.close()}
})
test('SMTP credentials are masked and failed notification delivery is retried without leaking secrets',async()=>{
 const f=setup(),{store}=f;try{
  store.management.saveMailSettings({enabled:true,host:'smtp.example.com',port:465,security:'TLS',username:'sender@example.com',password:'fake-secret',from:'sender@example.com',operatorEmail:'ops@example.com'},'owner')
  assert(!JSON.stringify(store.lists()).includes('fake-secret'))
  const mailer=new Mailer(store,{transportFactory:()=>({sendMail:async()=>{throw Object.assign(new Error('sensitive fake-secret'),{code:'EAUTH'})}})})
  mailer.test({recipient:'recipient@example.com'},'owner');await mailer.process();let row=store.lists().mailQueue[0];assert.equal(row.status,'RETRY');assert.equal(row.attempts,1);assert.equal(row.last_error,'EAUTH')
  mailer.retry(row.id,'owner');mailer.factory=()=>({sendMail:async()=>({accepted:['recipient@example.com'],rejected:[]})});await mailer.process();row=store.lists().mailQueue[0];assert.equal(row.status,'SENT')
  store.management.saveMailSettings({...store.management.mailSettings(),password:''},'owner');assert.equal(store.management.mailSettings(true).password,'fake-secret')
 }finally{f.close()}
})
test('expiry reminders are deduplicated and do not send to other customers',()=>{
 const f=setup(),{store,project,instance}=f;try{
  const at=Date.parse('2028-11-24T12:00:00Z');store.management.scheduleNotifications(at);store.management.scheduleNotifications(at)
  const rows=store.lists().mailQueue;assert.equal(rows.length,1);assert.equal(rows[0].recipient,'customer@example.com');assert.equal(rows[0].project_id,project)
 }finally{f.close()}
})
test('multiple operator recipients are normalized, unique and receive each project event once',()=>{
 const f=setup(),{store,project}=f;try{
  const settings=store.management.saveMailSettings({enabled:true,host:'smtp.example.com',port:465,security:'TLS',username:'sender@example.com',password:'fake-secret',from:'sender@example.com',operatorEmails:['Ops1@Example.com','ops1@example.com','ops2@example.com']},'owner')
  assert.deepEqual(settings.operatorEmails,['Ops1@Example.com','ops2@example.com'])
  assert.deepEqual(store.management.mailSettings(true).operatorEmails,['Ops1@Example.com','ops2@example.com'])
  store.management.queueProjectMail(project,'TEST','project-event','项目通知','测试')
  store.management.queueProjectMail(project,'TEST','project-event','项目通知','测试')
  const rows=store.lists().mailQueue.filter(row=>row.event==='TEST')
  assert.deepEqual(rows.map(row=>row.recipient).sort(),['Ops1@Example.com','customer@example.com','ops2@example.com'])
  assert.equal(rows.filter(row=>row.recipient.toLowerCase()==='ops1@example.com').length,1)
 }finally{f.close()}
})
test('one release notification sends one copy per operator address across every project',()=>{
 const f=setup(),{store,project}=f;try{
  store.management.saveMailSettings({enabled:true,host:'smtp.example.com',port:465,security:'TLS',username:'sender@example.com',password:'fake-secret',from:'sender@example.com',operatorEmail:'ops@example.com'},'owner')
  const second=store.management.saveProject(null,{customerId:'b',productId:'detla',name:'项目B',maintenanceUntil:'2029-01-01T00:00:00Z',notificationEmail:'customer-b@example.com'},'owner').id
  store.releaseService.notify('detla','1.4.1');store.releaseService.notify('detla','1.4.1')
  const rows=store.lists().mailQueue.filter(row=>row.event==='RELEASE')
  assert.equal(rows.length,3)
  assert.equal(rows.filter(row=>row.recipient==='ops@example.com').length,1)
  assert.deepEqual(new Set(rows.filter(row=>row.project_id).map(row=>row.project_id)),new Set([project,second]))
 }finally{f.close()}
})
test('公众号默认方案只建议业务字段，不包含真实公众号字段名、模板 ID 或跳转地址',()=>{
 const f=setup(),{store,instance}=f;try{
  const rows=store.management.wechatTemplateSchemes('detla')
  assert.equal(rows.length,19)
  assert.equal(new Set(rows.map(row=>row.role+':'+row.scenario)).size,rows.length)
  assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM wechat_template_schemes').get().count,0)
  assert.deepEqual(store.management.wechatTemplateSchemes('nonexistent'),[])
  store.management.saveProduct(null,{id:'other',name:'其他平台',kind:'WEB'},'owner')
  assert.deepEqual(store.management.clientWechatTemplates('other'),{version:1,schemes:[]})
  const report=store.reportVersion(store.management.identity(instance,'owner'),'1.0.0')
  const {format,payload,signature}=report.project
  assert.equal(format,'cangshuo-project-v1')
  assert(verify(null,Buffer.from(format+'.'+payload),createPublicKey(store.key),Buffer.from(signature,'base64url')))
  const project=JSON.parse(Buffer.from(payload,'base64url'))
  assert.equal(project.wechatTemplates.version,1)
  assert.equal(project.wechatTemplates.schemes.length,rows.length)
  for(const row of project.wechatTemplates.schemes){
    assert.equal(row.source,'DEFAULT')
    assert.equal(row.version,1)
    assert.match(row.templateHint,/搜索关键词/)
    assert.match(row.example,/。$/u)
    assert.equal(row.templateId,undefined)
    assert.equal(row.templateIdShort,'')
    assert.deepEqual(row.keywordNames,[])
    assert.deepEqual(row.fields,{})
    assert.equal(row.url,'')
    assert.deepEqual(row.miniprogram,{})
    for(const field of row.fieldSuggestions){
      assert.match(field.type,/^(character_string|thing|time|amount)$/)
      assert.match(field.source,/^(orderNo|productName|orderAmount|time|status|refundNo|refundAmount|complaintType)$/)
      assert(field.label && field.example)
      assert.equal(field.key,undefined)
    }
  }
  const find=(role,scenario)=>project.wechatTemplates.schemes.find(row=>row.role===role&&row.scenario===scenario)
  assert.equal(find('USER','staff_review'),undefined)
  assert(find('USER','refund_status').fieldSuggestions.some(field=>field.source==='refundAmount'))
  for(const role of ['PLAYER','ADMIN','CS'])
    assert.deepEqual(find(role,'refund_status').fieldSuggestions.map(field=>field.source),['status','time'])
 }finally{f.close()}
})
test('标准库配置校验不覆盖有效方案；字段省略保留、显式空值清除',()=>{
 const f=setup(),m=f.store.management
 try{
  const plan={role:'ADMIN',scenario:'new_order',name:'测试',status:'ACTIVE',fields:{thing1:'message'}}
  const original=m.saveWechatTemplateScheme({...plan,templateIdShort:'TEST001',keywordNames:['订单状态']},'owner')
  for(const invalid of [
    {templateIdShort:null},{templateIdShort:123},{templateIdShort:'https://example.com'},{templateIdShort:'a'.repeat(129)},
    {templateIdShort:'',keywordNames:['订单编号']},{keywordNames:'订单编号'},{keywordNames:null},{keywordNames:{}},
    {keywordNames:[0]},{keywordNames:[' ']},{keywordNames:['a'.repeat(65)]},{keywordNames:['甲',' 甲']},
    {keywordNames:['甲\n乙']},{keywordNames:Array.from({length:21},(_,i)=>String(i))}
  ]) assert.throws(()=>m.saveWechatTemplateScheme({...plan,...invalid},'owner',original.id),/标准库/,JSON.stringify(invalid))
  assert.deepEqual(m.wechatTemplateScheme(original.id),original)
  const preserved=m.saveWechatTemplateScheme(plan,'owner',original.id)
  assert.equal(preserved.templateIdShort,'TEST001')
  assert.deepEqual(preserved.keywordNames,['订单状态'])
  const cleared=m.saveWechatTemplateScheme({...plan,templateIdShort:'',keywordNames:[]},'owner',original.id)
  assert.equal(cleared.templateIdShort,'');assert.deepEqual(cleared.keywordNames,[])
 }finally{f.close()}
})
test('旧方案表重复升级保留既有映射和发布状态，不补造库编号',()=>{
 const f=setup(),{db,management:m}=f.store
 try{
  const row=m.saveWechatTemplateScheme({role:'ADMIN',scenario:'new_order',name:'旧方案',status:'ACTIVE',fields:{thing1:'message'}},'owner')
  db.exec('ALTER TABLE wechat_template_schemes DROP COLUMN template_id_short; ALTER TABLE wechat_template_schemes DROP COLUMN keyword_names')
  ensureWechatTemplateLibrary(db);ensureWechatTemplateLibrary(db)
  assert.deepEqual(m.wechatTemplateScheme(row.id),row)
  assert.equal(row.templateIdShort,'');assert.deepEqual(row.keywordNames,[])
 }finally{f.close()}
})
test('公众号自定义方案按软件、角色和场景覆盖默认，草稿与停用均不下发',()=>{
 const f=setup(),{store,instance}=f;try{
  const body={
    productId:'detla',role:'ADMIN',scenario:'new_order',name:'管理员 · 新订单',templateHint:'新订单待处理',
    templateIdShort:' TEST001 ',keywordNames:[' 服务名称 ','订单编号'],
    fields:{thing1:'message',character_string2:'orderNo'},url:'https://client.example.com/order',status:'DRAFT'
  }
  const pick=rows=>rows.find(row=>row.role==='ADMIN'&&row.scenario==='new_order')
  const claims=()=>{
    const {format,payload,signature}=store.reportVersion(store.management.identity(instance,'owner'),'1.0.0').project
    assert(verify(null,Buffer.from(format+'.'+payload),createPublicKey(store.key),Buffer.from(signature,'base64url')))
    return JSON.parse(Buffer.from(payload,'base64url')).wechatTemplates
  }
  const created=store.management.saveWechatTemplateScheme(body,'owner')
  assert.equal(created.version,1);assert.equal(created.status,'DRAFT')
  assert.equal(pick(store.management.wechatTemplateSchemes('detla')).id,created.id)
  assert.equal(pick(claims().schemes),undefined)
  assert.equal(claims().schemes.length,18)
  assert.throws(()=>store.management.saveWechatTemplateScheme({...body,scenario:'order_status'},'owner',created.id),/不能更改/)
  const active=store.management.saveWechatTemplateScheme({...body,fields:{thing1:'message'},status:'ACTIVE'},'owner',created.id)
  assert.equal(active.version,2)
  const published=pick(claims().schemes)
  assert.equal(published.id,active.id)
  assert.equal(published.source,'CUSTOM')
  assert.deepEqual(published.fields,{thing1:'message'})
  assert.equal(published.url,body.url)
  assert.equal(published.templateId,undefined)
  assert.equal(published.templateIdShort,'TEST001')
  assert.deepEqual(published.keywordNames,['服务名称','订单编号'])
  assert.equal(published.fieldSuggestions,undefined)
  assert.throws(()=>store.management.saveWechatTemplateScheme({productId:'detla',role:'ADMIN',scenario:'new_order',name:'重复',fields:{thing1:'message'}},'owner'),/已经有模板方案/)
  assert.throws(()=>store.management.saveWechatTemplateScheme({productId:'detla',role:'ADMIN',scenario:'order_status',name:'非法字段',fields:{bad_field:'message'}},'owner'),/不是微信官方支持的类型/)
  assert.throws(()=>store.management.saveWechatTemplateScheme({...body,fields:{thing1:'unknownSource'}},'owner',created.id),/系统数据源不在电竞系统目录中/)
  const disabled=store.management.saveWechatTemplateScheme({...body,fields:undefined,status:'DISABLED'},'owner',created.id)
  assert.equal(disabled.version,3)
  assert.equal(pick(store.management.wechatTemplateSchemes('detla')).status,'DISABLED')
  assert.equal(pick(claims().schemes),undefined)
  assert.throws(()=>store.management.saveWechatTemplateScheme({...body,fields:{},status:'ACTIVE'},'owner',created.id),/模板字段映射须为/)
  store.management.deleteWechatTemplateScheme(created.id,'owner')
  assert.equal(pick(claims().schemes).source,'DEFAULT')
  store.management.saveProduct(null,{id:'other',name:'其他平台',kind:'WEB'},'owner')
  store.management.saveWechatTemplateScheme({...body,productId:'other',status:'ACTIVE'},'owner')
  assert.equal(pick(claims().schemes).source,'DEFAULT')
  assert.equal(store.management.clientWechatTemplates('other').schemes.length,1)
 }finally{f.close()}
})
test('a test message accepts comma or semicolon recipient lists and removes duplicate addresses',()=>{
 const f=setup(),{store}=f;try{
  store.management.saveMailSettings({enabled:true,host:'smtp.example.com',port:465,security:'TLS',username:'sender@example.com',password:'fake-secret',from:'sender@example.com',operatorEmails:['ops@example.com']},'owner')
  const mailer=new Mailer(store,{transportFactory:()=>({sendMail:async()=>({accepted:[]})})})
  const result=mailer.test({recipient:'One@Example.com, one@example.com; two@example.com'},'owner')
  assert.deepEqual(result.recipients,['One@Example.com','two@example.com'])
  assert.equal(store.lists().mailQueue.filter(row=>row.event==='TEST').length,2)
 }finally{f.close()}
})
test('notification email HTML is branded, readable and escapes project-controlled text',()=>{
 const html=renderNotificationHtml({event:'RELEASE',subject:'软件 <正式> 版本发布',body:'项目 <A> 已更新\n请登录后台查看。',brand:'见高山电竞'})
 assert.match(html,/见高山电竞/)
 assert.match(html,/正式版本发布/)
 assert.match(html,/项目 &lt;A&gt; 已更新/)
 assert.match(html,/请登录后台查看/)
 assert.match(html,/软件 &lt;正式&gt; 版本发布/)
 assert.doesNotMatch(html,/项目 <A> 已更新/)
 assert.doesNotMatch(html,/<img|<script/i)
})
test('update plans lock required dependencies, validate packages and reject unpaid modules',()=>{
 const f=setup(),{store,instance}=f;try{
  const identity=store.management.identity(instance,'owner')
  store.releaseService.create({version:'1.2.0',channel:'stable',notes:'test',sourceUrl:'https://github.com/zhz520/cangshuo-detla/releases/tag/v1.2.0',items:[{id:'security',name:'安全修复',component:'backend',required:true},{id:'admin_ui',name:'后台更新',component:'admin',requires:['security']},{id:'reports',name:'可选报表',component:'admin'}]},'owner')
  store.releaseService.publish('detla','1.2.0','owner')
  assert.throws(()=>store.releaseService.plan({license:identity,version:'1.1.0',selection:['1.2.0:admin_ui']}),/校验值/)
  const assets=['backend','admin'].map(component=>({name:`cangshuo-${component}.zip`,url:`https://github.com/zhz520/cangshuo-detla/releases/download/v1.2.0/cangshuo-${component}.zip`,size:100,digest:'sha256:'+'a'.repeat(64)}))
  store.db.prepare('UPDATE release_catalog SET assets=?').run(JSON.stringify(assets))
  let plan=store.releaseService.plan({license:identity,version:'1.1.0',selection:['1.2.0:admin_ui']});let claims=JSON.parse(Buffer.from(plan.payload,'base64url'));assert.equal(claims.packages.length,2);assert.deepEqual(claims.items.map(item=>item.id),['security','admin_ui']);assert(!claims.items.some(item=>item.id==='reports'))
  store.releaseService.configureItems('detla','1.2.0',{items:[{id:'paid',name:'付费模块',component:'admin',featureId:'advanced_income_reports'}]},'owner')
  assert.throws(()=>store.releaseService.plan({license:identity,version:'1.1.0',selection:['1.2.0:paid']}),/购买/)
  assert.throws(()=>releaseItems([{id:'a',name:'A',component:'backend',requires:['b']},{id:'b',name:'B',component:'backend',requires:['a']}]),/循环/)
 }finally{f.close()}
})
test('private repository token stays in the authority and artifact access requires a valid active plan',async()=>{
 const f=setup(),{store,instance,project}=f;try{
  const token='github_pat_'+ 'test'.repeat(15),bytes=Buffer.from('test-zip-content'),digest='sha256:'+createHash('sha256').update(bytes).digest('hex')
  store.management.saveProduct('detla',{name:'电竞业务系统',kind:'WEB',repository:'zhz520/cangshuo-detla',githubToken:token},'owner')
  assert(!JSON.stringify(store.lists()).includes(token));assert.equal(store.lists().products[0].token_configured,1)
  let downloads=0
  const service=new Releases(store,{fetcher:async(url,options)=>{
    assert.equal(options.headers.Authorization,'Bearer '+token)
    if(url.includes('/releases/assets/')){downloads++;return new Response(bytes,{headers:{'Content-Type':'application/octet-stream'}})}
    return new Response(JSON.stringify([{tag_name:'v1.2.0',html_url:'https://github.com/zhz520/cangshuo-detla/releases/tag/v1.2.0',body:'test',published_at:'2026-11-01T00:00:00Z',assets:[{id:17,name:'cangshuo-admin.zip',browser_download_url:'https://github.com/zhz520/cangshuo-detla/releases/download/v1.2.0/cangshuo-admin.zip',size:bytes.length,digest}]}]))
  }})
  await service.sync('detla',true);service.configureItems('detla','1.2.0',{items:[{id:'admin',name:'后台',component:'admin'}]},'owner')
  const plan=service.plan({license:store.management.identity(instance,'owner'),version:'1.1.0',selection:['1.2.0:admin']})
  assert(!JSON.stringify(plan).includes(token));const response=await service.artifact({plan,component:'admin'});assert.deepEqual(Buffer.from(await response.result.arrayBuffer()),bytes);assert.equal(downloads,1)
  store.management.saveProject(project,{name:'项目A',maintenanceUntil:'2020-01-01T00:00:00Z',pausePolicy:'STOP_ALL'},'owner')
  await assert.rejects(service.artifact({plan,component:'admin'}),/过期或项目暂停/)
 }finally{f.close()}
})
test('payment credentials live in system settings while projects select enabled providers and methods',()=>{
 const f=setup(),{store,project,instance}=f;try{
  let provider=store.management.paymentProviders().find(row=>row.id==='wechat_pay')
  assert.equal(provider.enabled,false);assert.equal(provider.config.apiV3Key,undefined);assert.equal(provider.secretsSet,false)
  assert(provider.config_schema.some(field=>field.key==='officialAppId'));assert(provider.config_schema.some(field=>field.key==='officialAppSecret'))
  assert.equal(provider.config_schema.find(field=>field.key==='appId').required,false)
  assert.throws(()=>store.management.saveProject(project,{name:'项目A',maintenanceUntil:'2029-01-01T00:00:00Z',paymentProvider:'wechat_pay',paymentMethods:['H5']},'owner'),/先到支付设置启用/)
  const apiV3Key='12345678901234567890123456789012'
  const config={appId:'wx-test',officialAppId:'wx-official',officialAppSecret:'official-secret',officialReturnOrigin:'https://pay.example.com',merchantId:'1900000109',apiV3Key,merchantSerialNo:'serial',privateKeyPath:'/app/cert/private.pem',publicKeyId:'PUB_KEY_TEST',publicKeyPath:'/app/cert/public.pem',notifyUrl:'https://pay.example.com/api/pay/wx/notify',h5AppName:'Example'}
  store.management.savePaymentProvider('wechat_pay',{enabled:true,methods:['H5','JSAPI','OFFICIAL'],config},'owner')
  provider=store.management.paymentProviders()[0];assert.equal(provider.enabled,true);assert.equal(provider.config.apiV3Key,'');assert.equal(provider.config.officialAppSecret,'');assert.equal(provider.secretsSet,true);assert(!JSON.stringify(store.lists()).includes('system-secret'));assert(!JSON.stringify(store.lists()).includes('official-secret'))
  store.management.saveProject(project,{name:'项目A',maintenanceUntil:'2029-01-01T00:00:00Z',paymentProvider:'wechat_pay',paymentMethods:['H5','JSAPI']},'owner')
  const row=store.lists().projects[0];assert.equal(row.payment_provider,'wechat_pay');assert.deepEqual(row.payment_methods,['H5','JSAPI']);assert.equal(row.payment_provider_name,'微信支付')
  const signedProject=JSON.parse(Buffer.from(store.management.clientResponse(instance,'1.2.0').project.payload,'base64url'));assert.deepEqual(signedProject.payment,{provider:'wechat_pay',methods:['H5','JSAPI']})
  store.management.savePaymentProvider('wechat_pay',{enabled:true,methods:['H5','JSAPI'],config:{...provider.config,apiV3Key:''}},'owner');assert.equal(store.management.paymentProviders()[0].config.apiV3Key,'');assert.equal(store.management.paymentProviders()[0].secretsSet,true)
  assert.throws(()=>store.management.saveProject(project,{name:'项目A',maintenanceUntil:'2029-01-01T00:00:00Z',paymentProvider:'wechat_pay',paymentMethods:['APP']},'owner'),/默认支付方式/)
  store.management.saveProject(project,{name:'项目A',maintenanceUntil:'2029-01-01T00:00:00Z',paymentProvider:'',paymentMethods:[]},'owner');assert.equal(store.lists().projects[0].payment_provider,'');assert.deepEqual(store.lists().projects[0].payment_methods,[])
  assert.throws(()=>store.management.savePaymentProvider('wechat_pay',{enabled:true,methods:['OFFICIAL'],config:{...config,officialReturnOrigin:'http://pay.example.com/path'}},'owner'),/Origin/)
  let officialOnly={...config,appId:''}
  store.management.savePaymentProvider('wechat_pay',{enabled:true,methods:['OFFICIAL'],config:officialOnly},'owner')
  assert.deepEqual(store.management.paymentProviders()[0].methods,['OFFICIAL'])
  let h5WithoutAppId={...config,appId:''}
  assert.throws(()=>store.management.savePaymentProvider('wechat_pay',{enabled:true,methods:['H5'],config:h5WithoutAppId},'owner'),/微信应用 AppID/)
  assert.throws(()=>store.management.savePaymentProvider('wechat_pay',{enabled:true,methods:['H5'],config:{...config,apiV3Key:'short'}},'owner'),/32 字节/)
  assert.throws(()=>store.management.savePaymentProvider('wechat_pay',{enabled:true,methods:['H5'],config:{...config,h5Type:'DESKTOP'}},'owner'),/WAP、IOS 或 ANDROID/)
  assert.throws(()=>store.management.savePaymentProvider('wechat_pay',{enabled:true,methods:['H5'],config:{...config,notifyUrl:'http://pay.example.com/api/pay/wx/notify'}},'owner'),/HTTPS/)
  assert.throws(()=>store.management.savePaymentProvider('wechat_pay',{enabled:true,methods:['H5'],config:{...config,notifyUrl:'https://pay.example.com/wrong-path'}},'owner'),/\/api\/pay\/wx\/notify/)
  assert.throws(()=>store.management.savePaymentProvider('wechat_pay',{enabled:true,methods:['H5'],config:{...config,notifyUrl:'https://127.0.0.1/api/pay/wx/notify'}},'owner'),/内网或本机 IP/)
  assert.throws(()=>store.management.savePaymentProvider('wechat_pay',{enabled:true,methods:['H5'],config:{...config,refundNotifyUrl:'https://pay.example.com/api/pay/wx/notify'}},'owner'),/refund-notify/)
  store.management.savePaymentProvider('wechat_pay',{enabled:false,methods:['H5'],config:{...config,appId:'cleared-app-id',h5AppName:''}},'owner')
  assert.equal(store.management.paymentProviders()[0].config.appId,'cleared-app-id')
  assert.equal(store.management.paymentProviders()[0].config.h5AppName,undefined)
 }finally{f.close()}
})
test('project deposit, balance and collection notes are administrator-only commercial records',()=>{
 const f=setup(),{store,project}=f;try{
  store.management.saveProject(project,{name:'项目A',maintenanceUntil:'2029-01-01T00:00:00Z',depositAmountCents:150000,balanceAmountCents:350000,contractNote:'定金已收，尾款验收后支付'},'owner')
  let row=store.lists().projects[0];assert.equal(row.deposit_amount_cents,150000);assert.equal(row.balance_amount_cents,350000);assert.equal(row.contract_total_cents,500000);assert.equal(row.contract_note,'定金已收，尾款验收后支付')
  store.management.saveProject(project,{name:'项目A',maintenanceUntil:'2029-01-01T00:00:00Z'},'owner');row=store.lists().projects[0];assert.equal(row.deposit_amount_cents,150000);assert.equal(row.balance_amount_cents,350000)
  assert.throws(()=>store.management.saveProject(project,{name:'项目A',maintenanceUntil:'2029-01-01T00:00:00Z',depositAmountCents:-1},'owner'),/项目定金/)
  assert.throws(()=>store.management.saveProject(project,{name:'项目A',maintenanceUntil:'2029-01-01T00:00:00Z',balanceAmountCents:1.5},'owner'),/项目尾款/)
  store.management.saveProject(project,{name:'项目A',maintenanceUntil:'2029-01-01T00:00:00Z',depositAmountCents:null,balanceAmountCents:null,contractNote:''},'owner');row=store.lists().projects[0];assert.equal(row.deposit_amount_cents,null);assert.equal(row.contract_total_cents,null)
 }finally{f.close()}
})
test('official WeChat notifications are a priced catalog module and module CRUD is guarded by commercial history',()=>{
 const f=setup(),{store,instance}=f;try{
  const item=store.lists().modules.find(row=>row.id==='official_wechat_notifications')
  assert.equal(item.price_cents,10000);assert.equal(item.status,'ACTIVE');assert.equal(item.product_id,'detla')
  const identity=store.lists().modules.find(row=>row.id==='identity_verification')
  assert.equal(identity.price_cents,2000);assert.equal(identity.status,'ACTIVE');assert.equal(identity.min_version,'1.4.0');assert.equal(identity.product_id,'detla')
  const email=store.lists().modules.find(row=>row.id==='email_notifications')
  assert.equal(email.price_cents,5000);assert.equal(email.status,'ACTIVE');assert.equal(email.min_version,'1.4.2');assert.equal(email.product_id,'detla')
  const layouts=store.lists().modules.find(row=>row.id==='player_directory_layouts')
  assert.equal(layouts.price_cents,500);assert.equal(layouts.status,'ACTIVE');assert.equal(layouts.min_version,'1.5.0');assert.equal(layouts.product_id,'detla')
  store.management.saveModule({id:'temporary_feature',productId:'detla',name:'临时功能',description:'增删改查',minVersion:'1.3.5',priceCents:5000,termDays:365,status:'ACTIVE'},'owner')
  store.updateModule('temporary_feature',{name:'临时功能修改',priceCents:6000,status:'DRAFT'},'owner')
  let row=store.lists().modules.find(item=>item.id==='temporary_feature');assert.equal(row.price_cents,6000);assert.equal(row.name,'临时功能修改')
  store.deleteModule('temporary_feature','owner');assert(!store.lists().modules.some(item=>item.id==='temporary_feature'))
  store.db.prepare("UPDATE instances SET client_version='1.3.5' WHERE id=?").run(instance)
  const order=store.createOrder({instanceId:instance,moduleId:'official_wechat_notifications'},'owner');store.markPaid(order.id,{reference:'official-wechat-test'},'owner');store.issue(order.id,'owner')
  assert.throws(()=>store.deleteModule('official_wechat_notifications','owner'),/订单或授权/)
 }finally{f.close()}
})
test('neumorphism theme is registered as a draft module until an operator sets its price',()=>{
 const f=setup(),{store}=f;try{
  let theme=store.lists().modules.find(row=>row.id==='theme_neumorphism')
  assert.equal(theme.status,'DRAFT');assert.equal(theme.price_cents,null);assert.equal(theme.term_days,365)
  assert.equal(theme.min_version,'1.15.0');assert.equal(theme.product_id,'detla')
  assert(!store.management.clientModules('detla').some(row=>row.id==='theme_neumorphism'))
  assert.throws(()=>store.updateModule('theme_neumorphism',{status:'ACTIVE'},'owner'),/必须配置价格/)
  store.updateModule('theme_neumorphism',{priceCents:9900,status:'ACTIVE'},'owner')
  theme=store.management.clientModules('detla').find(row=>row.id==='theme_neumorphism')
  assert.equal(theme.priceCents,9900);assert.equal(theme.termDays,365);assert.equal(theme.minVersion,'1.15.0')
 }finally{f.close()}
})
test('software registration does not require GitHub while version checks remain optional',async()=>{
 const f=setup(),{store}=f;try{
  store.management.saveProduct(null,{id:'local-tool',name:'本地业务系统',kind:'WEB',repository:''},'owner')
  const product=store.lists().products.find(row=>row.id==='local-tool');assert.equal(product.repository,'');assert.equal(product.check_error,null)
  await assert.rejects(store.releaseService.sync('local-tool',true),/未关联 GitHub/)
  assert.throws(()=>store.management.saveProduct(null,{id:'bad-token',name:'错误配置',kind:'WEB',repository:'',githubToken:'github_pat_'+'a'.repeat(30)},'owner'),/先填写 GitHub 仓库/)
 }finally{f.close()}
})

test('签名项目声明下发自定义 SEMANTIC 模式且不包含账号目录变量',()=>{
 const f=setup();try{
  const {store,instance}=f,fieldSuggestions=[{label:'商品名称',type:'thing',source:'productName'}]
  const row=store.management.saveWechatTemplateScheme({role:'CS',scenario:'new_order',name:'夹具',mappingMode:'SEMANTIC',fields:{},fieldSuggestions,keywordNames:['商品名称'],status:'ACTIVE'},'owner')
  const {format,payload,signature}=store.reportVersion(store.management.identity(instance,'owner'),'1.0.0').project
  assert(verify(null,Buffer.from(format+'.'+payload),createPublicKey(store.key),Buffer.from(signature,'base64url')))
  const entry=JSON.parse(Buffer.from(payload,'base64url')).wechatTemplates.schemes.find(x=>x.id===row.id)
  assert.deepEqual([entry.mappingMode,entry.version,entry.fields,entry.keywordNames,entry.fieldSuggestions],['SEMANTIC',1,{},['商品名称'],fieldSuggestions])
 }finally{f.close()}
})


for (const mode of ['fixed', 'semantic']) {
  test(`priorityDisplaySource: ${mode} validates uniqueness, persists and signs the optional preference`, () => {
    const f = setup()
    try {
      const {store, instance} = f, mgmt = store.management
      const mapping = sources => mode === 'fixed'
        ? {fields: Object.fromEntries(sources.map((source,i) => ['thing'+(i+1),source]))}
        : {mappingMode:'SEMANTIC',keywordNames:sources.map((_,i)=>'关键词'+i),
           fieldSuggestions:sources.map((source,i)=>({label:'关键词'+i,type:'thing',source}))}
      const body = {role:'CS',scenario:'new_order',name:'优先展示测试',status:'ACTIVE',...mapping(['productName','message'])}
      const signed = () => {
        const {format,payload,signature} = store.reportVersion(mgmt.identity(instance,'owner'),'1.0.0').project
        assert(verify(null,Buffer.from(format+'.'+payload),createPublicKey(store.key),Buffer.from(signature,'base64url')))
        return JSON.parse(Buffer.from(payload,'base64url')).wechatTemplates.schemes
      }
      assert(signed().filter(x=>x.source==='DEFAULT').every(x=>x.priorityDisplaySource===''))
      const row = mgmt.saveWechatTemplateScheme({...body,priorityDisplaySource:'message'},'owner')
      const read = () => mgmt.wechatTemplateScheme(row.id)
      const update = patch => mgmt.saveWechatTemplateScheme({...body,expectedVersion:read().version,...patch},'owner',row.id)
      assert.equal(read().priorityDisplaySource,'message')
      assert.equal(mgmt.wechatTemplateSchemes('detla').find(x=>x.id===row.id).priorityDisplaySource,'message')
      assert.equal(signed().find(x=>x.id===row.id).priorityDisplaySource,'message')
      assert.equal(update({}).priorityDisplaySource,'message')
      const version=read().version
      for(const bad of ['status','thing1',null,[],42]) assert.throws(()=>update({priorityDisplaySource:bad}),/优先展示/)
      assert.throws(()=>update(mapping(['message','message'])),/优先展示/)
      assert.throws(()=>update(mapping(['productName'])),/优先展示/)
      assert.equal(read().version,version)
      assert.equal(update({...mapping(['message','message']),priorityDisplaySource:''}).priorityDisplaySource,'')
      assert.equal(signed().find(x=>x.id===row.id).priorityDisplaySource,'')
      assert.equal(mgmt.saveWechatTemplateScheme({...body,scenario:'order_status'},'owner').priorityDisplaySource,'')
    } finally { f.close() }
  })
}

test('existing custom schemes acquire an empty priority preference on repeated migration',()=>{
  const f=setup()
  try {
    const {db,management}=f.store
    const row=management.saveWechatTemplateScheme({role:'CS',scenario:'new_order',name:'固定映射',fields:{thing1:'message'}},'owner')
    db.exec('ALTER TABLE wechat_template_schemes DROP COLUMN priority_display_source')
    ensureWechatTemplateLibrary(db);ensureWechatTemplateLibrary(db)
    assert.equal(management.wechatTemplateScheme(row.id).priorityDisplaySource,'')
    assert.deepEqual(management.wechatTemplateScheme(row.id).fields,{thing1:'message'})
  } finally { f.close() }
})

test('setWechatTemplateSchemeStatus handles transitions, idempotency, version conflicts and empty fields', () => {
  const { store, close } = setup()
  try {
    const m = store.management
    const created = m.createWechatTemplateScheme({
      productId: 'detla',
      role: 'ADMIN',
      scenario: 'new_order',
      name: '状态测试方案',
      mappingMode: 'SEMANTIC',
      templateIdShort: 'TM100',
      keywordNames: ['商品名称'],
      fieldSuggestions: [{ label: '商品名称', type: 'thing', source: 'productName' }],
      fields: {},
      status: 'DRAFT'
    }, 'owner')
    assert.throws(() => m.setWechatTemplateSchemeStatus(created.id, { status: 'ACTIVE', expectedVersion: 99 }, 'owner'), /版本已变化/)
    assert.throws(() => m.setWechatTemplateSchemeStatus(created.id, { status: 'INVALID', expectedVersion: 1 }, 'owner'), /状态不正确/)
    const published = m.setWechatTemplateSchemeStatus(created.id, { status: 'ACTIVE', expectedVersion: 1 }, 'owner')
    assert.equal(published.status, 'ACTIVE')
    assert.equal(published.version, 2)
    const idempotent = m.setWechatTemplateSchemeStatus(created.id, { status: 'ACTIVE', expectedVersion: 2 }, 'owner')
    assert.equal(idempotent.version, 2)
    const disabled = m.setWechatTemplateSchemeStatus(created.id, { status: 'DISABLED', expectedVersion: 2 }, 'owner')
    assert.equal(disabled.status, 'DISABLED')
    assert.equal(disabled.version, 3)

    const fixedEmpty = m.saveWechatTemplateScheme({
      productId: 'detla',
      role: 'CS',
      scenario: 'order_status',
      name: '空固定方案',
      fields: {},
      status: 'DISABLED'
    }, 'owner')
    assert.throws(() => m.setWechatTemplateSchemeStatus(fixedEmpty.id, { status: 'ACTIVE', expectedVersion: 1 }, 'owner'), /至少配置一个字段映射/)
  } finally { close() }
})

test('batchWechatTemplateSchemes performs atomic publish, disable, draft and delete operations', () => {
  const { store, close } = setup()
  try {
    const m = store.management
    const make = (role, scenario, name) => m.createWechatTemplateScheme({
      productId: 'detla',
      role,
      scenario,
      name,
      mappingMode: 'SEMANTIC',
      templateIdShort: 'TM200',
      keywordNames: ['订单号'],
      fieldSuggestions: [{ label: '订单号', type: 'character_string', source: 'orderNo' }],
      fields: {},
      status: 'DRAFT'
    }, 'owner')
    const first = make('ADMIN', 'new_order', '批量一')
    const second = make('CS', 'new_order', '批量二')

    assert.throws(() => m.batchWechatTemplateSchemes({
      action: 'PUBLISH',
      items: [{ id: first.id, expectedVersion: 1 }, { id: 'default:USER:new_order' }]
    }, 'owner'), /系统默认方案不能直接批量操作/)
    assert.equal(m.wechatTemplateScheme(first.id).status, 'DRAFT')

    assert.throws(() => m.batchWechatTemplateSchemes({
      action: 'PUBLISH',
      items: [{ id: first.id, expectedVersion: 1 }, { id: second.id, expectedVersion: 99 }]
    }, 'owner'), /版本已变化/)
    assert.equal(m.wechatTemplateScheme(first.id).status, 'DRAFT')

    const published = m.batchWechatTemplateSchemes({
      action: 'PUBLISH',
      items: [{ id: first.id, expectedVersion: 1 }, { id: second.id, expectedVersion: 1 }]
    }, 'owner')
    assert.equal(published.affected, 2)
    assert.equal(m.wechatTemplateScheme(first.id).status, 'ACTIVE')
    assert.equal(m.wechatTemplateScheme(second.id).status, 'ACTIVE')

    m.batchWechatTemplateSchemes({ action: 'DISABLE', items: [first.id, second.id] }, 'owner')
    assert.equal(m.wechatTemplateScheme(first.id).status, 'DISABLED')

    const removed = m.batchWechatTemplateSchemes({ action: 'DELETE', items: [first.id, second.id] }, 'owner')
    assert.equal(removed.affected, 2)
    assert.equal(m.wechatTemplateScheme(first.id), null)
    assert.equal(m.wechatTemplateScheme(second.id), null)
  } finally { close() }
})

test('importWechatTemplateSchemes supports CREATE_ONLY conflict rollback, UPSERT, and blocks restricted approvals', () => {
  const { store, close } = setup()
  try {
    const m = store.management
    const baseItem = {
      productId: 'detla',
      role: 'USER',
      scenario: 'new_order',
      name: '导入新订单',
      templateHint: '新订单提醒',
      templateIdShort: 'TM300',
      keywordNames: ['订单号'],
      mappingMode: 'SEMANTIC',
      fieldSuggestions: [{ label: '订单号', type: 'character_string', source: 'orderNo' }],
      fields: {},
      status: 'DRAFT'
    }
    assert.throws(() => m.importWechatTemplateSchemes({
      mode: 'CREATE_ONLY',
      schemes: [{ ...baseItem, templateIdShort: '52838' }]
    }, 'owner'), /不能用于其他事件/)

    const created = m.importWechatTemplateSchemes({
      mode: 'CREATE_ONLY',
      schemes: [baseItem]
    }, 'owner')
    assert.equal(created.created, 1)
    assert.equal(created.updated, 0)

    assert.throws(() => m.importWechatTemplateSchemes({
      mode: 'CREATE_ONLY',
      schemes: [baseItem, { ...baseItem, role: 'USER', scenario: 'order_status', name: '导入订单状态' }]
    }, 'owner'), /已存在相同软件、角色和场景/)
    assert.equal(m.wechatTemplateSchemes('detla').find(r => r.role === 'USER' && r.scenario === 'order_status').source, 'DEFAULT')

    const upserted = m.importWechatTemplateSchemes({
      mode: 'UPSERT',
      schemes: [
        { ...baseItem, name: '导入覆盖后新订单', status: 'ACTIVE' },
        { ...baseItem, role: 'USER', scenario: 'order_status', name: '导入订单状态', status: 'DRAFT' }
      ]
    }, 'owner')
    assert.equal(upserted.created, 1)
    assert.equal(upserted.updated, 1)
    assert.equal(m.wechatTemplateSchemes('detla').find(r => r.role === 'USER' && r.scenario === 'new_order').status, 'ACTIVE')
  } finally { close() }
})

test('wechatInstanceTemplates.list and instanceEffectiveWechatTemplates annotate instance origins and isolate products', () => {
  const { store, instance, close } = setup()
  try {
    const m = store.management
    m.saveProduct(null, { id: 'otherapp', name: '其他应用', kind: 'WEB', repository: '' }, 'owner')
    const otherProj = m.saveProject(null, { customerId: 'b', productId: 'otherapp', name: '其他项目', maintenanceUntil: '2028-12-01T00:00:00Z' }, 'owner').id
    const otherInst = randomUUID()
    store.createInstance({ id: otherInst, customerId: 'b', projectId: otherProj, name: '非电竞实例', domains: ['otherapp.example.com'] }, 'owner')

    m.wechatInstanceTemplates.replace(instance, {
      expectedRevision: 0,
      confirmDomain: 'a.example.com',
      schemes: [{
        role: 'ADMIN',
        scenario: 'staff_approved',
        name: '审批通过实例专属',
        templateHint: '人员录入审批通过提醒',
        templateIdShort: '52838',
        keywordNames: ['审批人', '审批时间'],
        fieldSuggestions: [
          { label: '审批人', type: 'thing', source: 'approvalOperator' },
          { label: '审批时间', type: 'time', source: 'approvalTime' }
        ]
      }]
    }, 'owner')

    const list = m.wechatInstanceTemplates.list()
    assert.equal(list.length, 1)
    assert.equal(list[0].instanceId, instance)
    assert.equal(list[0].schemeCount, 1)
    assert.equal(list[0].revision, 1)

    const eff = m.instanceEffectiveWechatTemplates(instance)
    assert.equal(eff.effective.find(s => s.role === 'ADMIN' && s.scenario === 'staff_approved').effectiveOrigin, 'INSTANCE')
    assert.equal(eff.effective.find(s => s.role === 'USER' && s.scenario === 'new_order').effectiveOrigin, 'DEFAULT')
  } finally { close() }
})
