import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:https'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { AuthorityStore } from '../server/store.mjs'
import { SmsService } from '../server/sms.mjs'
import { createAuthorityServer } from '../server/http.mjs'
import { WechatOpenPlatform } from '../server/wechat-open-platform.mjs'

// Two HTTPS origins, one loopback listener. Keys, DB and browser profile are disposable.
const root=process.platform==='win32'?'D:/CodexData/temp':tmpdir()
mkdirSync(root,{recursive:true})
const dir=mkdtempSync(path.join(root,'authority-binding-browser-'))
for (const name of ['TEMP','TMP','TMPDIR']) process.env[name]=dir
const authority='https://authority.fixture.test', tenant='https://tenant.fixture.test'
const appId='wx'+'2'.repeat(16), component='wx'+'1'.repeat(16), key=randomBytes(32)
const code='fixture@+&'
let now=Date.now(), store, server, browser, step='TLS fixture'
try {
  const {chromium}=await import('playwright')
  execFileSync(process.env.E2E_OPENSSL_EXECUTABLE||'openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=fixture.test','-addext','subjectAltName=DNS:authority.fixture.test,DNS:tenant.fixture.test',
    '-keyout','browser.key','-out','browser.crt'],{cwd:dir,stdio:'ignore',windowsHide:true})
  step='issue relay'
  const options={database:path.join(dir,'db.sqlite'),ownerUsername:'fixture',ownerPassword:randomBytes(16).toString('hex'),
    privateKey:generateKeyPairSync('ed25519',{privateKeyEncoding:{format:'pem',type:'pkcs8'}}).privateKey}
  store=new AuthorityStore(options)
  const id=randomUUID(), until=new Date(now+86400000).toISOString()
  store.createCustomer({id:'fixture',name:'fixture'},'test')
  const project=store.management.saveProject(null,{customerId:'fixture',productId:'detla',name:'fixture',maintenanceUntil:until},'test')
  store.createInstance({id,customerId:'fixture',projectId:project.id,name:'fixture',domains:[new URL(tenant).host]},'test')
  store.createEntitlement({instanceId:id,moduleId:'official_wechat_notifications',enabled:true,
    validFrom:new Date(now-1000).toISOString(),validUntil:until},'test')
  const config={origin:authority,clock:()=>now,fetcher:async url=>{
    assert.equal(url.pathname,'/cgi-bin/component/api_get_authorizer_info')
    return Response.json({authorizer_info:{service_type_info:{id:2}},
      authorization_info:{authorization_appid:appId,func_info:[{funcscope_category:{id:4}}]}})
  }}
  const issuer=new WechatOpenPlatform(store,key,config)
  issuer.save({enabled:true,appId:component,appSecret:randomBytes(20).toString('hex'),token:randomBytes(8).toString('hex'),
    aesKey:randomBytes(32).toString('base64').slice(0,-1)},'test')
  issuer.componentCache={token:'fixture',revision:issuer.row().revision,until:now+86400000}
  store.db.prepare('INSERT INTO wechat_open_accounts VALUES(?,?,?,?,?,?,?)').run(appId,id,component,'fixture','ACTIVE','fixture',Math.floor(now/1000))
  const {redirectUri,relayState}=await issuer.bindingComponent(id,appId,tenant+'/binding')
  assert.match(relayState,/^[a-f0-9]{32}$/)
  const authorize=new URL('/authorize',authority)
  authorize.search=new URLSearchParams({redirect_uri:redirectUri,state:relayState})
  const callback=new URL(redirectUri)
  assert.equal(callback.origin,authority)
  callback.search=new URLSearchParams({code,state:relayState})
  store.close(); store=new AuthorityStore(options)
  const app=createAuthorityServer(store,{sms:new SmsService(store,{masterKey:key.toString('base64')}),
    wechat:new WechatOpenPlatform(store,key,{...config,fetcher:()=>assert.fail('GET must not call provider')})})
  const visits=[]
  server=createServer({key:readFileSync(path.join(dir,'browser.key')),cert:readFileSync(path.join(dir,'browser.crt'))},(req,res)=>{
    const url=new URL(req.url,'https://'+req.headers.host)
    if (url.origin===authority && url.pathname===callback.pathname) return app.emit('request',req,res)
    res.setHeader('cache-control','no-store'); res.setHeader('content-type','text/html; charset=utf-8')
    if (url.origin===tenant && url.pathname==='/start')
      return res.end('<a href="'+authorize.href.replaceAll('&','&amp;')+'">authorize</a>')
    if (url.href===authorize.href)
      return res.end('<a href="'+callback.href.replaceAll('&','&amp;')+'">continue</a>')
    if (url.origin===tenant && url.pathname==='/binding') {
      visits.push({paramsOK:url.searchParams.size===2 && url.searchParams.get('state')===relayState && url.searchParams.get('code')===code,
        noReferer:!req.headers.referer})
      return res.end('<h1>Tenant binding fixture</h1>')
    }
    res.writeHead(404);res.end()
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  step='launch Chromium'
  const port=server.address().port
  browser=await chromium.launch({executablePath:process.env.E2E_CHROMIUM_EXECUTABLE,headless:true,args:[
    '--no-proxy-server','--disable-background-networking',
    '--host-resolver-rules=MAP authority.fixture.test 127.0.0.1:'+port+',MAP tenant.fixture.test 127.0.0.1:'+port+',MAP * ~NOTFOUND']})
  const page=await browser.newPage({ignoreHTTPSErrors:true})
  const click=async status=>{
    const [response]=await Promise.all([page.waitForResponse(r=>r.url()===callback.href),page.getByText('continue').click()])
    assert.equal(response.status(),status)
    assert.equal(await response.headerValue('cache-control'),'no-store')
    assert.equal(await response.headerValue('referrer-policy'),'no-referrer')
  }
  const landed=async()=>{
    await page.getByRole('heading',{name:'Tenant binding fixture'}).waitFor()
    assert.equal(new URL(page.url()).origin,tenant)
    assert.ok(await page.evaluate(()=>sessionStorage.getItem('attempt.state')===new URL(location.href).searchParams.get('state')))
    assert.ok(visits.at(-1)?.paramsOK)
  }
  step='remember outgoing state on tenant'
  await page.goto(tenant+'/start')
  const link=page.getByRole('link',{name:'authorize'})
  await link.evaluate(a=>sessionStorage.setItem('attempt.state',new URL(a.href).searchParams.get('state')))
  await link.click()
  step='302 to tenant'
  await click(302);await landed();assert.ok(visits.at(-1).noReferer)
  step='refresh and back/retry'
  await page.reload();await landed();await page.goBack();await click(302);await landed()
  assert.ok(visits.at(-1).noReferer);assert.equal(visits.length,3)
  step='expired Chinese 400'
  now+=300_000
  await page.goBack();await click(400)
  await page.getByRole('heading',{name:'未能继续公众号绑定'}).waitFor()
  assert.match(await page.locator('p').innerText(),/会话无效或已过期/)
  assert.equal(new URL(page.url()).origin,authority);assert.equal(visits.length,3)
  console.log('PASS: Chromium / persisted relay / authorize state = tenant sessionStorage = 302 callback state / no Referer / refresh / back + retry 302 / TTL 400 zh-CN')
} catch {
  // Browser errors can include full navigation URLs; print only the failed assertion group.
  console.error('FAIL: isolated binding relay browser check: '+step);process.exitCode=1
} finally {
  await browser?.close()
  if (server?.listening) await new Promise(resolve=>server.close(resolve))
  store?.close()
  rmSync(dir,{recursive:true,force:true})
}
