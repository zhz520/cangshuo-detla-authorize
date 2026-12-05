import { createHash, verify } from 'node:crypto'
import { compareVersions, fail } from './store.mjs'

const product='detla', group='delta-shared-prod', repo='zhz520/cangshuo-detla', actor='ops:local-release'
const parts=['backend','admin','h5'], members=['742','747','751','jax'], format='cangshuo-shared-release-v1'
const names=[...parts.map(c=>'cangshuo-'+c+'.zip'),'release-manifest.json']
const sha=/^[a-f0-9]{64}$/, semver=/^(?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7})$/
const must=(ok,code)=>{if(!ok)fail('发布冻结输入或状态不一致',409,code)}
function instant(s) {
  must(typeof s==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(s) && Number.isFinite(Date.parse(s)),'WINDOW')
  return Date.parse(s)
}
function bounds(req,max,now) {
  const confirm=instant(req.confirmedAt)
  const day=86400000, beijing=confirm+8*3600000, midnight=Math.floor(beijing/day)*day-8*3600000
  const cutoff=midnight+(beijing%day>22*3600000 ? day+6*3600000 : day-1000)
  // endAt is the absolute deadline from the approved, frozen host request (not a relative TTL).
  const limit=req.endAt===undefined?cutoff:instant(req.endAt)
  must(confirm<=now && limit>now && limit-confirm<=day,'WINDOW')
  return {startAt:new Date(now).toISOString(),endAt:new Date(Math.min(limit,now+max*60000,now+4*3600000)).toISOString(),limit}
}
function identity(req) {
  must(req && Object.keys(req).every(k=>['mode','product','group','fromVersion','targetVersion','commit','confirmedAt','endAt','assets'].includes(k)),'REQUEST')
  must(['check','issue'].includes(req.mode) && req.product===product && req.group===group,'SCOPE')
  must([req.targetVersion,req.fromVersion].every(v=>typeof v==='string' && semver.test(v)) && /^[0-9a-f]{40}$/.test(req.commit),'VERSION')
  const delta=compareVersions(req.targetVersion,req.fromVersion)
  must(delta>=0 && (req.mode==='check'||delta>0),'VERSION')
  must(Array.isArray(req.assets) && req.assets.length===4,'ASSETS')
  return names.map(name=>{
    const a=req.assets.find(item=>item?.name===name)
    must(a && sha.test(a.sha256) && Number.isSafeInteger(a.size) && a.size>0 && a.size<=500000000,'ASSETS')
    return {name,size:a.size,sha256:a.sha256}
  })
}
async function github(store,req,pins) {
  const tag='v'+req.targetVersion, base='https://github.com/'+repo+'/releases/', api='https://api.github.com/repos/'+repo
  const token=store.db.prepare('SELECT token FROM github_tokens WHERE product_id=?').get(product)?.token || store.releaseService.token
  const headers={'Accept':'application/vnd.github+json','User-Agent':'Cangshuo-Authority'}
  if(token)headers.Authorization='Bearer '+token
  const signal=AbortSignal.timeout(25000)
  async function get(relative) {
    const res=await store.releaseService.fetcher(api+relative,{headers,signal,redirect:'error'})
    must(res.ok,'GITHUB')
    return res.json()
  }
  const [release,ref]=await Promise.all([get('/releases/tags/'+tag),get('/git/ref/tags/'+tag)])
  must(ref.ref==='refs/tags/'+tag,'TAG')
  let obj=ref.object
  for(let n=0;obj?.type==='tag' && n<4;n++) {
    must(/^[a-f0-9]{40}$/.test(obj.sha),'TAG');obj=(await get('/git/tags/'+obj.sha)).object
  }
  must(obj?.type==='commit' && obj.sha===req.commit,'COMMIT')
  must(release.draft===false && release.prerelease===false && release.tag_name===tag && release.html_url===base+'tag/'+tag && Number.isFinite(Date.parse(release.published_at)),'GITHUB')
  must(Array.isArray(release.assets) && release.assets.length===4,'ASSETS')
  const assets=pins.map(pin=>{
    const a=release.assets.find(row=>row.name===pin.name)
    must(a && a.state==='uploaded' && a.size===pin.size && a.digest==='sha256:'+pin.sha256 && a.browser_download_url===base+'download/'+tag+'/'+pin.name,'ASSETS')
    return {id:a.id,name:pin.name,size:a.size,digest:a.digest,url:a.browser_download_url}
  })
  return {assets,source:release.html_url,notes:String(release.body||release.name||tag).slice(0,20000)}
}
function history(store,req,assets) {
  const rows=store.db.prepare('SELECT id,envelope,created_by FROM shared_release_plans WHERE group_id=? AND product_id=? AND target_version=?').all(group,product,req.targetVersion)
  must(rows.length<=1,'AMBIGUOUS')
  if(!rows.length)return null
  const r=rows[0],env=JSON.parse(r.envelope)
  must(env.format===format && verify(null,Buffer.from(format+'.'+env.payload),store.publicKey,Buffer.from(env.signature,'base64url')),'SIGNATURE')
  const plan=JSON.parse(Buffer.from(env.payload,'base64url'))
  must(plan.format===format && plan.id===r.id && plan.serviceGroupId===group && plan.targetVersion===req.targetVersion && plan.releaseTag==='v'+req.targetVersion && plan.backupRequired===true && plan.schemaVersion===1 && JSON.stringify([...plan.tenants].sort())===JSON.stringify(members),'PLAN')
  must(plan.packages?.length===3 && parts.every(c=>{const a=assets.find(v=>v.name==='cangshuo-'+c+'.zip'),p=plan.packages.find(v=>v.component===c);return p && p.version===req.targetVersion && p.url===a.url && p.size===a.size && 'sha256:'+p.sha256===a.digest}),'PLAN')
  return {plan,env,actor:r.created_by}
}
export async function localReleaseOperation(store,req) {
  const pins=identity(req), releases=store.releaseService
  must(releases.product(product).repository===repo,'REPOSITORY')
  const gh=await github(store,req,pins)
  const execute=()=>{
    must(releases.product(product).repository===repo,'REPOSITORY')
    const g=store.serviceGroupService.find(group)
    must(g.product_id===product && g.active && JSON.stringify(g.members.map(m=>m.runtime_tenant_id).sort())===JSON.stringify(members),'MEMBERS')
    const now=Date.now(),w=bounds(req,g.maintenance_max_minutes,now), prior=history(store,req,gh.assets)
    const key=createHash('sha256').update(JSON.stringify([group,repo,req.fromVersion,req.targetVersion,req.commit,instant(req.confirmedAt),w.limit,pins])).digest('hex')
    if(req.mode==='check')return {mode:'check',targetVersion:req.targetVersion,commit:req.commit,assetCount:pins.length,githubVerified:true,priorSignatureVerified:!!prior,priorPlanId:prior?.plan.id||null,alreadyIssued:!!prior}
    if(prior){
      const receipt=store.db.prepare("SELECT detail FROM audit WHERE actor=? AND action='LOCAL_RELEASE_RECEIPT' AND target=?").get(actor,prior.plan.id)
      must(prior.actor===actor && receipt && JSON.parse(receipt.detail).key===key && prior.plan.fromVersion===req.fromVersion && Date.parse(prior.plan.expiresAt)>now,'EXISTING_PLAN')
      return prior.env
    }
    const v=req.targetVersion, id=product+':'+v
    const old=store.db.prepare('SELECT channel,source_url,items,status FROM release_catalog WHERE product_id=? AND version=?').get(product,v)
    if(!old)releases.create({productId:product,version:v,channel:'stable',sourceUrl:gh.source,notes:gh.notes},actor)
    else must(old.channel==='stable' && old.source_url===gh.source,'CATALOG')
    store.db.prepare("UPDATE release_catalog SET assets=?,origin='GITHUB',notes=? WHERE product_id=? AND version=?").run(JSON.stringify(gh.assets),gh.notes,product,v)
    store.audit(actor,'SYNC_GITHUB_RELEASE',id,{commit:req.commit,assets:pins})
    if(!old || !JSON.parse(old.items||'[]').length)releases.configureItems(product,v,{items:parts.map((component,i)=>({id:component,name:['服务端','管理端','商城'][i],component,required:true}))},actor)
    releases.publish(product,v,actor)
    const result=store.serviceGroupService.createPlan(group,{targetVersion:v,fromVersion:req.fromVersion,startAt:w.startAt,endAt:w.endAt},actor)
    store.audit(actor,'LOCAL_RELEASE_RECEIPT',result.id,{key,commit:req.commit,confirmedAt:req.confirmedAt,deadline:new Date(w.limit).toISOString()})
    return result.envelope
  }
  // GitHub I/O finishes before this short synchronous SQLite transaction.
  return req.mode==='check'?execute():store.transaction(execute)
}
