import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,generateKeyPairSync} from 'node:crypto'
import {AuthorityStore} from '../server/store.mjs'
import {conversionPlan} from '../server/wechat-semantic-plan.mjs'
import catalog from '../server/wechat-notification-sources.json' with {type:'json'}
const legacy={thing7:'productName',amount3:'orderAmount',time1:'time',thing4:'message',character_string9:'orderNo'}
const preview={schema:'wechat-template-labels-v1',fields:[['time1','通知时间','time'],['thing4','摘要','thing'],['character_string9','单号','character_string'],['thing7','商品名称','thing'],['amount3','金额','amount']].map(([key,label,type])=>({key,label,type}))}
const common={role:'ADMIN',scenario:'new_order',name:'夹具',status:'ACTIVE'}
function fixture(t){const {privateKey}=generateKeyPairSync('ed25519',{privateKeyEncoding:{type:'pkcs8',format:'pem'}})
const s=new AuthorityStore({database:':memory:',privateKey,ownerUsername:'operator',ownerPassword:randomBytes(24).toString('hex')});t.after(()=>s.close());return s.management}
test('five fixed fields and unrelated schemes stay unchanged until a confirmed version-bound exact-key conversion',t=>{
 const m=fixture(t),old=m.saveWechatTemplateScheme({...common,fields:legacy},'qa'),before=m.clientWechatTemplates('detla').schemes
 const body={expectedVersion:1,confirmed:true,preview}
 for(const x of [{...body,confirmed:false},{...body,expectedVersion:2},{...body,accountId:'unexpected'}, {...body,preview:{...preview,content:'not allowed'}},{...body,preview:{...preview,fields:preview.fields.slice(1)}}])
   assert.throws(()=>m.convertWechatTemplateScheme(old.id,x,'qa'))
 assert.deepEqual(m.clientWechatTemplates('detla').schemes,before)
 const plan=conversionPlan(legacy,preview,catalog)
 assert.throws(()=>m.saveWechatTemplateScheme({...common,...plan,mappingMode:'SEMANTIC',fields:{}},'qa',old.id))
 const converted=m.convertWechatTemplateScheme(old.id,body,'qa'),after=m.clientWechatTemplates('detla').schemes
 assert.deepEqual(after.filter(x=>x.id!==old.id),before.filter(x=>x.id!==old.id))
 const signed=after.find(x=>x.id===old.id)
 assert.equal(signed.mappingMode,'SEMANTIC');assert.deepEqual(signed.fields,{});assert.equal(signed.version,2)
 assert.deepEqual(signed.keywordNames,preview.fields.map(x=>x.label))
 assert.deepEqual(signed.fieldSuggestions,preview.fields.map(({key,label,type})=>({label,type,source:legacy[key]})))
 assert.throws(()=>m.convertWechatTemplateScheme(old.id,body,'qa'))
 assert.throws(()=>m.saveWechatTemplateScheme({...common,fields:legacy},'qa',old.id))
 assert.equal(m.wechatTemplateScheme(old.id).version,converted.version)
})
test('semantic one-to-one selection and 78-source whitelist; stale or ambiguous writes fail closed',t=>{
 const m=fixture(t),plan=conversionPlan(legacy,preview,catalog),body={...common,...plan,mappingMode:'SEMANTIC',fields:{}}
 assert.equal(catalog.length,78)
 for(const extra of [{fieldSuggestions:[]},{fields:legacy},{fieldSuggestions:[{...plan.fieldSuggestions[0],source:'unknown'},...plan.fieldSuggestions.slice(1)]},{keywordNames:['a','Ａ']},{fieldSuggestions:plan.fieldSuggestions.map(x=>({...x,extra:1}))}])
   assert.throws(()=>m.saveWechatTemplateScheme({...body,...extra},'qa'))
 const row=m.saveWechatTemplateScheme(body,'qa')
 assert.throws(()=>m.saveWechatTemplateScheme({...body,expectedVersion:0},'qa',row.id))
 assert.equal(m.saveWechatTemplateScheme({...body,expectedVersion:1,fieldSuggestions:[...body.fieldSuggestions].reverse()},'qa',row.id).version,2)
 for(const bad of [{type:'time'},{key:'thing1'},{label:'摘要'},{body:'unexpected'}])
 assert.throws(()=>conversionPlan(legacy,{...preview,fields:preview.fields.map((x,i)=>i===3?{...x,...bad}:x)},catalog))
})

test('disabling an existing exact scheme without a fields property preserves all five keys',t=>{
 const m=fixture(t),row=m.saveWechatTemplateScheme({...common,fields:legacy},'qa')
 assert.deepEqual(m.saveWechatTemplateScheme({...common,status:'DISABLED'},'qa',row.id).fields,legacy)
})
