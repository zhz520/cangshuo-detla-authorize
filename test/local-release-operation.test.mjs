import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID, generateKeyPairSync, verify} from 'node:crypto'
import {AuthorityStore} from '../server/store.mjs'
import {localReleaseOperation as run} from '../server/local-release-operation.mjs'

test('frozen release is atomic, audited and replay-safe across Web and CLI', async t=>{
 const {privateKey}=generateKeyPairSync('ed25519',{privateKeyEncoding:{type:'pkcs8',format:'pem'}})
 const store=new AuthorityStore({database:':memory:',privateKey,ownerUsername:'owner',ownerPassword:'test-only-password-777'}); t.after(()=>store.close())
 const repo='zhz520/cangshuo-detla', base='https://github.com/'+repo+'/releases/',group='delta-shared-prod'
 store.db.prepare("update products set repository=? where id='detla'").run(repo)
 store.createCustomer({id:'fixture',name:'fixture'},'fixture')
 const project=store.management.saveProject(null,{customerId:'fixture',productId:'detla',name:'fixture',maintenanceUntil:'2035-01-01T00:00:00Z'},'fixture')
 const ids=['jax','742','747','751'].map(tenant=>{const id=randomUUID();store.createInstance({id,customerId:'fixture',projectId:project.id,name:tenant,runtimeTenantId:tenant,domains:[tenant+'.example.com'],maintenanceUntil:'2035-01-01T00:00:00Z'},'fixture');return id})
 store.serviceGroupService.save({id:group,name:'group',productId:'detla',instanceIds:ids},'fixture')
 const assets=['cangshuo-backend.zip','cangshuo-admin.zip','cangshuo-h5.zip','release-manifest.json'].map((name,i)=>({name,size:123+i,sha256:String(i+1).repeat(64)}))
 const req={product:'detla',group,fromVersion:'1.43.0',targetVersion:'1.44.0',commit:'f'.repeat(40),assets,confirmedAt:new Date().toISOString(),mode:'issue'}
 const tag='v'+req.targetVersion
 store.releaseService.fetcher=async url=>({ok:true,json:async()=>url.includes('/git/ref/')?{ref:'refs/tags/'+tag,object:{type:'commit',sha:req.commit}}:{
   draft:false,prerelease:false,tag_name:tag,html_url:base+'tag/'+tag,published_at:new Date().toISOString(),assets:assets.map((a,i)=>({id:i+1,state:'uploaded',size:a.size,name:a.name,digest:'sha256:'+a.sha256,browser_download_url:base+'download/'+tag+'/'+a.name}))}})
 const count=t=>store.db.prepare('select count(*) AS n from '+t).get().n
 const initial=['release_catalog','shared_release_plans','audit'].map(count)
 assert.equal((await run(store,{...req,mode:'check'})).priorSignatureVerified,false)
 for(const patch of [{assets:assets.slice(1)},{assets:assets.map(a=>({...a,sha256:'b'.repeat(64)}))},{commit:'a'.repeat(40)},{group:'other'},{confirmedAt:'2000-01-01T00:00:00Z'},{fromVersion:req.targetVersion}])await assert.rejects(run(store,{...req,...patch}))
 assert.deepEqual(['release_catalog','shared_release_plans','audit'].map(count),initial)
 const env=await run(store,req), plan=JSON.parse(Buffer.from(env.payload,'base64url'))
 assert.ok(verify(null,Buffer.from(env.format+'.'+env.payload),store.publicKey,Buffer.from(env.signature,'base64url')))
 assert.equal((await run(store,{...req,mode:'check'})).priorSignatureVerified,true)
 const [a,b]=await Promise.all([run(store,req),run(store,req)]);assert.deepEqual(a,env);assert.deepEqual(b,env)
 await assert.rejects(run(store,{...req,endAt:new Date(Date.now()+180000).toISOString()}))
 assert.throws(()=>store.serviceGroupService.createPlan(group,{...req,startAt:plan.maintenanceWindow.startAt,endAt:plan.maintenanceWindow.endAt},'owner'))
 assert.equal(count('shared_release_plans'),1)
 const actions=store.db.prepare("select action from audit where actor='ops:local-release'").all().map(r=>r.action)
 for(const act of ['SYNC_GITHUB_RELEASE','UPDATE_RELEASE_ITEMS','PUBLISH_RELEASE_METADATA','CREATE_SHARED_RELEASE_PLAN','LOCAL_RELEASE_RECEIPT'])assert.equal(actions.filter(x=>x===act).length,1)
})
