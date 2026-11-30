import test from 'node:test'
import assert from 'node:assert/strict'
import { createCipheriv, createDecipheriv, createHash, createHmac, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { AuthorityStore } from '../server/store.mjs'
import { SmsService } from '../server/sms.mjs'
import { createAuthorityServer } from '../server/http.mjs'
import { WechatOpenPlatform } from '../server/wechat-open-platform.mjs'

const origin = 'https://authority.example'
const appId = 'wx0011223344556677', authorizer = 'wx8899aabbccddeeff'
const originalId = 'gh_fixture001', secondAuthorizer = 'wx1111111111111111'
const token = 'fixtureToken76', appSecret = 'sample-component-secret'
const aesKey = randomBytes(32)
const settings = { appId, appSecret, token, aesKey:aesKey.toString('base64').slice(0,-1), enabled:true }
const sha256 = value => createHash('sha256').update(value).digest('hex')

function event(inner, at = Date.now()) {
  return envelope('<xml><AppId>' + appId + '</AppId><CreateTime>' + Math.floor(at / 1000) + '</CreateTime>' + inner + '</xml>')
}

function envelope(xml, receiveId = appId) {
  const plain = Buffer.from(xml)
  const length = Buffer.alloc(4)
  length.writeUInt32BE(plain.length)
  const raw = Buffer.concat([randomBytes(16),length,plain,Buffer.from(receiveId)])
  const pad = 32 - (raw.length % 32)
  const cipher = createCipheriv('aes-256-cbc',aesKey,aesKey.subarray(0,16))
  cipher.setAutoPadding(false)
  const value = Buffer.concat([cipher.update(Buffer.concat([raw,Buffer.alloc(pad,pad)])),cipher.final()]).toString('base64')
  const timestamp = String(Math.floor(Date.now()/1000)), nonce = 'test_nonce'
  const sig = createHash('sha1').update([token,timestamp,nonce,value].sort().join('')).digest('hex')
  return { raw:'<xml><Encrypt><![CDATA[' + value + ']]></Encrypt></xml>',
    query:new URLSearchParams({timestamp,nonce,msg_signature:sig}) }
}

async function decodeReply(response) {
  assert.equal(response.status,200)
  assert.match(response.headers.get('content-type'),/^application\/xml/)
  const xml = await response.text()
  const [, encrypted, signature, timestamp, nonce] = xml.match(/^<xml><Encrypt><!\[CDATA\[([^\]]+)\]\]><\/Encrypt><MsgSignature><!\[CDATA\[([^\]]+)\]\]><\/MsgSignature><TimeStamp>(\d+)<\/TimeStamp><Nonce><!\[CDATA\[([^\]]+)\]\]><\/Nonce><\/xml>$/) || []
  assert.ok(encrypted,'expected an encrypted WeChat response')
  assert.equal(createHash('sha1').update([token,timestamp,nonce,encrypted].sort().join('')).digest('hex'),signature)
  assert.equal(nonce,'test_nonce')
  const cipher = createDecipheriv('aes-256-cbc',aesKey,aesKey.subarray(0,16)).setAutoPadding(false)
  const raw = Buffer.concat([cipher.update(Buffer.from(encrypted,'base64')),cipher.final()])
  const padding = raw.at(-1)
  assert.ok(padding >= 1 && padding <= 32 && raw.length % 32 === 0)
  assert.ok(raw.subarray(-padding).every(byte=>byte===padding))
  const end = 20 + raw.readUInt32BE(16)
  assert.equal(raw.subarray(end,-padding).toString(),appId)
  const clear = raw.subarray(20,end).toString()
  assert.match(clear,/<ToUserName><!\[CDATA\[fixture-openid\]\]><\/ToUserName>/)
  assert.match(clear,new RegExp('<FromUserName><!\\[CDATA\\['+originalId+'\\]\\]></FromUserName>'))
  assert.ok(clear.includes('<CreateTime>'+timestamp+'</CreateTime><MsgType><![CDATA[text]]></MsgType>'))
  return clear.match(/<Content><!\[CDATA\[([^]*?)\]\]><\/Content>/)[1].replaceAll(']]]]><![CDATA[>',']]>')
}

test('Open Platform settings, authenticated instance flow, ownership, revoke and credential isolation', async t => {
  const { privateKey } = generateKeyPairSync('ed25519',{privateKeyEncoding:{type:'pkcs8',format:'pem'}})
  const store = new AuthorityStore({ database:':memory:',privateKey, ownerUsername:'owner',ownerPassword:'Open-Platform-fixture-password' })
  const sms = new SmsService(store,{masterKey:randomBytes(32).toString('base64')})
  const fixture = name => {
    const id = randomUUID()
    store.createCustomer({id:name,name},'test')
    const project = store.management.saveProject(null,{customerId:name,productId:'detla',name,
      maintenanceUntil:new Date(Date.now()+86400000*60).toISOString()},'test')
    store.createInstance({id,customerId:name,projectId:project.id,name,domains:[name+'.example.com']},'test')
    store.createEntitlement({instanceId:id,moduleId:'official_wechat_notifications',enabled:true,
      validFrom:new Date(Date.now()-10000).toISOString(),validUntil:new Date(Date.now()+86400000*10).toISOString()},'test')
    return {id, project:project.id, secret:sms.rotateCredential(id,'test').secret, license:store.management.identity(id,'test')}
  }
  const a=fixture('client-a'), b=fixture('client-b')
  const bindingCode='fixture-code@+&', bindingId='fixture_openid_01'
  let bindingResponse
  const scope = id => ({funcscope_category:{id}})
  const granted = {authorization_appid:authorizer,func_info:[scope(4)]}
  let webGrant = granted
  let timer=Date.now(), calls=[], preauthGate
  const wx=new WechatOpenPlatform(store,sms.masterKey,{origin,clock:()=>timer,fetcher:async (url,req)=>{
    const action=url.pathname.split('/').at(-1)
    if (url.pathname==='/sns/oauth2/component/access_token') {
      calls.push('binding-exchange')
      assert.equal(url.origin,'https://api.weixin.qq.com')
      assert.equal(req.method,'GET');assert.equal(req.redirect,'error');assert.ok(req.signal)
      assert.deepEqual(Object.fromEntries(url.searchParams),{appid:authorizer,code:bindingCode,
        grant_type:'authorization_code',component_appid:appId,component_access_token:'test-component-token'})
      return bindingResponse()
    }
    const body=JSON.parse(req.body)
    calls.push(action)
    assert.equal(url.hostname,'api.weixin.qq.com')
    assert.equal(req.redirect,'error')
    if (action==='api_component_token') {
      assert.equal(body.component_verify_ticket,'fixture-ticket')
      assert.equal(body.component_appsecret,appSecret)
      return Response.json({component_access_token:'test-component-token',expires_in:7200})
    }
    assert.equal(url.searchParams.get('component_access_token'),'test-component-token')
    if (action==='api_create_preauthcode') {
      const gate=preauthGate
      preauthGate=null
      if(gate) { gate.enter(); await gate.release }
      return Response.json({pre_auth_code:'fixture-preauth-code',expires_in:600})
    }
    if (action==='api_query_auth') {
      assert.equal(body.authorization_code,'queryauthcode@@@fixture_01')
      return Response.json({authorization_info:{authorizer_appid:authorizer,authorizer_refresh_token:'test-refresh'}})
    }
    if (action==='api_get_authorizer_info') {
      assert.equal(body.component_appid,appId)
      assert.equal(body.authorizer_appid,authorizer)
      return Response.json({authorizer_info:{nick_name:'测试号',user_name:originalId,service_type_info:{id:2}},authorization_info:webGrant})
    }
    if (action==='api_authorizer_token') {
      assert.equal(body.authorizer_refresh_token,'test-refresh')
      return Response.json({authorizer_access_token:'test-access',authorizer_refresh_token:'rotated-refresh',expires_in:7200})
    }
    throw Error('unexpected WeChat API')
  }})
  const server=createAuthorityServer(store,{sms,wechat:wx})
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(async()=>{ await new Promise(resolve=>server.close(resolve));store.close() })
  const base='http://127.0.0.1:'+server.address().port
  const send = (route,body={},headers={},method='POST') => fetch(base+route,{method,headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)})
  const login=await send('/api/login',{username:'owner',password:'Open-Platform-fixture-password'})
  assert.equal(login.status,200)
  const cookie=login.headers.get('set-cookie').split(';')[0], csrf=(await login.json()).csrf
  const configRoute='/api/wechat-open-platform'
  assert.equal((await fetch(base+configRoute)).status,401)
  assert.equal((await send(configRoute,settings,{cookie},'PUT')).status,403)
  const saved=await send(configRoute,settings,{cookie,'x-csrf-token':csrf},'PUT')
  assert.equal(saved.status,200)
  const safe=await saved.json()
  assert.equal(safe.callbackUrl,origin+'/api/wechat/open-platform/events')
  assert.equal(safe.messageCallbackUrl,origin+'/api/wechat/open-platform/messages/$APPID$')
  assert.equal(safe.messageReceivedAt,null)
  assert.equal(safe.ready,false)
  for (const value of [appSecret,token,settings.aesKey]) assert.ok(!JSON.stringify(safe).includes(value))
  assert.notEqual(wx.row().secret_cipher,appSecret)

  function signed(client, action, data={}, license=client.license, nonce=randomUUID(), headers={}) {
    const path='/api/client/wechat-open/'+action
    const body=JSON.stringify({license,...data}), timestamp=String(Date.now())
    const signature=createHmac('sha256',client.secret).update(['POST',path,timestamp,nonce,'',sha256(body)].join('\n')).digest('hex')
    return fetch(base+path,{method:'POST',headers:{'content-type':'application/json','x-sms-instance':client.id,
      'x-sms-timestamp':timestamp,'x-sms-nonce':nonce,'x-sms-signature':signature,...headers},body})
  }
  assert.equal((await signed(a,'start')).status,503)
  assert.equal((await signed(a,'status',{},b.license)).status,403)
  const payload=event('<InfoType>component_verify_ticket</InfoType><ComponentVerifyTicket>fixture-ticket</ComponentVerifyTicket>')
  const push=(data)=>fetch(base+'/api/wechat/open-platform/events?'+data.query,{method:'POST',headers:{'content-type':'application/xml'},body:data.raw})
  const postMessage=(app, data)=>fetch(base+'/api/wechat/open-platform/messages/'+app+'?'+data.query,
    {method:'POST',headers:{'content-type':'application/xml'},body:data.raw})
  const sample='<xml><ToUserName><![CDATA['+originalId+']]></ToUserName><CreateTime>'+Math.floor(timer/1000)+
    '</CreateTime><MsgType><![CDATA[text]]></MsgType><Content>test-visible-only-in-transport</Content></xml>'
  const message=envelope(sample)
  assert.equal(await (await postMessage(authorizer,message)).text(),'success')
  assert.equal(wx.settings().messageReceivedAt,null)
  const wrong=new URLSearchParams(payload.query);wrong.set('msg_signature','0'.repeat(40))
  assert.equal((await push({...payload,query:wrong})).status,403)
  assert.equal(await (await push(payload)).text(),'success')
  const ready=await signed(a,'status')
  assert.deepEqual(await ready.json(),{ready:true,reason:''})
  assert.equal((await (await fetch(base+configRoute,{headers:{cookie}})).json()).ready,true)

  async function launch(client, pending = signed(client,'start')) {
    const response=await pending
    assert.equal(response.status,200)
    const attempt=await response.json()
    const launchUrl=base+new URL(attempt.authorizationUrl).pathname
    assert.deepEqual(await (await signed(client,'progress',{state:attempt.state})).json(),{status:'PENDING',opened:false})
    for (const headers of [{'sec-purpose':'prefetch'},{}]) {
      const preview=await fetch(launchUrl,{headers,redirect:'manual'})
      assert.equal(preview.status,200)
      assert.equal(preview.headers.get('set-cookie'),null)
      assert.equal(preview.headers.get('location'),null)
      assert.match(preview.headers.get('content-type'),/^text\/html/)
      assert.equal(preview.headers.get('referrer-policy'),'strict-origin')
      assert.match(await preview.text(),/继续前往微信/)
    }
    assert.deepEqual(await (await signed(client,'progress',{state:attempt.state})).json(),{status:'PENDING',opened:false})
    const foreign=await fetch(launchUrl,{method:'POST',headers:{'sec-fetch-site':'cross-site'},redirect:'manual'})
    assert.equal(foreign.status,403)
    assert.equal(foreign.headers.get('set-cookie'),null)
    const opened=await fetch(launchUrl,{method:'POST',redirect:'manual'})
    assert.equal(opened.status,303)
    assert.equal(opened.headers.get('referrer-policy'),'strict-origin')
    const wxPage=new URL(opened.headers.get('location'))
    assert.equal(wxPage.origin,'https://mp.weixin.qq.com')
    assert.equal(wxPage.searchParams.get('auth_type'),'1')
    const setCookie=opened.headers.get('set-cookie')
    assert.match(setCookie,/Path=\/api\/wechat\/open-platform\//)
    assert.match(setCookie,/HttpOnly; Secure; SameSite=Lax/)
    const browserCookie=setCookie.split(';')[0]
    assert.deepEqual(await (await signed(client,'progress',{state:attempt.state})).json(),{status:'PENDING',opened:true})
    const other=await fetch(launchUrl,{method:'POST',redirect:'manual'})
    assert.equal(other.status,409)
    assert.match(other.headers.get('content-type'),/^text\/html/)
    assert.match(await other.text(),/原浏览器继续/)
    const refresh=await fetch(launchUrl,{headers:{cookie:browserCookie},redirect:'manual'})
    assert.equal(refresh.status,200)
    const same=await fetch(launchUrl,{method:'POST',headers:{cookie:browserCookie},redirect:'manual'})
    assert.equal(same.status,303)
    assert.equal(same.headers.get('location'),opened.headers.get('location'))
    const path=new URL(wxPage.searchParams.get('redirect_uri')).pathname+'?'+new URLSearchParams({auth_code:'queryauthcode@@@fixture_01'})
    return { attempt,browserCookie,path,launchUrl }
  }
  let enter, release
  const entered=new Promise(resolve=>{enter=resolve})
  preauthGate={enter,release:new Promise(resolve=>{release=resolve})}
  const pending=signed(a,'start')
  await Promise.race([entered, pending.then(()=>assert.fail('preauth gate was not reached'))])
  try {
    assert.equal((await signed(a,'start')).status,429)
    assert.equal(calls.filter(action=>action==='api_create_preauthcode').length,1)
  } finally { release() }
  const first=await launch(a,pending)
  assert.equal((await signed(b,'progress',{state:first.attempt.state})).status,404)
  assert.equal((await fetch(base+first.path)).status,403)
  const complete=await fetch(base+first.path,{headers:{cookie:first.browserCookie}})
  assert.equal(complete.status,200)
  assert.equal(complete.headers.get('referrer-policy'),'no-referrer')
  const repeated=await fetch(base+first.path,{headers:{cookie:first.browserCookie}})
  assert.equal(repeated.status,403)
  assert.match(repeated.headers.get('content-type'),/^text\/html/)
  assert.equal(calls.filter(action=>action==='api_query_auth').length,1)
  const status=await signed(a,'progress',{state:first.attempt.state})
  assert.deepEqual(await status.json(),{status:'AUTHORIZED',account:{appId:authorizer,name:'测试号'}})
  // The unsigned path can be changed by a caller; bind it to the
  // authenticated WeChat original account ID, not the tenant in that path.
  store.db.prepare("INSERT INTO wechat_open_accounts VALUES(?,?,?,?,'ACTIVE','',?)")
    .run(secondAuthorizer,b.id,appId,'第二测试号',Math.floor(timer/1000))
  store.db.prepare("INSERT INTO wechat_open_message_routes(app_id,original_id) VALUES(?,?)").run(secondAuthorizer,'gh_second_test')
  assert.equal((await postMessage(secondAuthorizer,message)).status,403)
  assert.equal((await postMessage(authorizer,{...message,query:wrong})).status,403)
  assert.equal((await postMessage(authorizer,envelope(sample,secondAuthorizer))).status,403)
  assert.equal((await postMessage('invalid',message)).status,404)
  assert.equal(await (await postMessage(authorizer,message)).text(),'success')
  const received=wx.settings().messageReceivedAt
  assert.ok(received)
  timer += 1000
  assert.equal(await (await postMessage(authorizer,message)).text(),'success')
  assert.equal(wx.settings().messageReceivedAt,received)
  assert.equal(store.db.prepare("SELECT last_received_at FROM wechat_open_message_routes WHERE app_id=?").get(secondAuthorizer).last_received_at,0)
  assert.equal((await (await fetch(base+configRoute,{headers:{cookie}})).text()).includes('test-visible-only-in-transport'),false)

  await t.test('binding gateway checks signature, license, account and code before contacting provider',async()=>{
    const before=calls.length
    for(const action of ['binding-component','binding-openid']){
      const body={appId:authorizer,code:bindingCode}
      assert.equal((await send('/api/client/wechat-open/'+action,body)).status,401)
      assert.equal((await signed(a,action,body,b.license)).status,403)
      assert.equal((await signed(b,action,body)).status,403)
      assert.equal((await signed(a,action,{...body,appId:secondAuthorizer})).status,403)
      assert.equal((await signed(a,action,{...body,appId:[authorizer]})).status,400)
    }
    for(const code of [null,[],{},'', 'a'.repeat(257),'one two'])
      assert.equal((await signed(a,'binding-openid',{appId:authorizer,code})).status,400)
    const component=await signed(a,'binding-component',{appId:authorizer})
    assert.equal(component.status,200)
    assert.deepEqual(await component.json(),{appId:authorizer,componentAppId:appId,webOAuthAuthorized:true})
    assert.deepEqual(calls.slice(before),['api_get_authorizer_info'])
  })
  const relayPath='/api/wechat/open-platform/binding-callback'
  const relayInput={appId:authorizer,returnUrl:'https://client-a.example.com/h5/wechat-binding',clientState:'aB12'.repeat(8)}
  const singleStateInput={appId:authorizer,returnUrl:relayInput.returnUrl}
  const relayGet=params=>fetch(base+relayPath+'?'+new URLSearchParams(params),{redirect:'manual'})
  async function deniedCallback(params,reason) {
    const res=await relayGet(params)
    assert.equal(res.status,400)
    assert.equal(res.headers.has('location'),false)
    assert.match(res.headers.get('content-type'),/text\/html; charset=utf-8/)
    assert.equal(res.headers.get('cache-control'),'no-store')
    assert.equal(res.headers.get('referrer-policy'),'no-referrer')
    const page=await res.text()
    assert.match(page,reason)
    assert.ok(!page.includes(bindingCode))
  }
  await t.test('relay requires the signed instance, exact HTTPS domain, valid state and a current web grant',async()=>{
    const issue=fields=>signed(a,'binding-component',fields)
    const before=calls.length
    const count=()=>store.db.prepare('SELECT count(*) AS n FROM wechat_binding_relays').get().n
    assert.equal(count(),0,'old appId-only requests must not issue relay state')
    assert.equal((await send('/api/client/wechat-open/binding-component',relayInput)).status,401)
    assert.equal((await signed(b,'binding-component',{...relayInput,returnUrl:'https://client-b.example.com/'})).status,403)
    assert.equal((await signed(a,'binding-component',relayInput,b.license)).status,403)
    const domains=JSON.stringify(['client-a.example.com','*.group.example.com'])
    const setDomains=store.db.prepare('UPDATE instances SET domains=? WHERE id=?')
    setDomains.run(domains,a.id)
    try {
      for (const returnUrl of [undefined,null,[], 'http://client-a.example.com/', '//client-a.example.com/',
        'https://client-b.example.com/', 'https://sub.client-a.example.com/', 'https://app.group.example.com/',
        'https://client-a.example.com.evil.example/', 'https://client-a.example.com:8443/',
        'https://other@client-a.example.com/', 'https://client-a.example.com@other.example/',
        'https://client-a.example.com/a?x=1', 'https://client-a.example.com/a#foo',
        'https://client-a.example.com/?', 'https://client-a.example.com/#', 'https://client-a.example.com/\\other.example/'])
        assert.equal((await issue({...relayInput,returnUrl})).status,400)
      for (const clientState of [null,false,0,{},[],['f'.repeat(32)],'', 'f'.repeat(31),'f'.repeat(33),'z'.repeat(32),'f'.repeat(32)+'\n'])
        assert.equal((await issue({...relayInput,clientState})).status,400)
      assert.equal((await issue({...singleStateInput,returnUrl:'https://client-b.example.com/'})).status,400)
      assert.equal((await signed(b,'binding-component',singleStateInput)).status,403)
      assert.equal(calls.length,before)
      webGrant={...granted,func_info:[]}
      assert.equal((await issue(relayInput)).status,403)
      assert.equal((await issue(singleStateInput)).status,403)
      assert.equal(count(),0)
    } finally { webGrant=granted;setDomains.run(JSON.stringify(['client-a.example.com']),a.id) }
  })
  await t.test('returnUrl without clientState uses one random state from issuance through tenant callback',async()=>{
    const start=timer
    try {
      const res=await signed(a,'binding-component',singleStateInput)
      assert.equal(res.status,200)
      const {relayState,...rest}=await res.json()
      assert.match(relayState,/^[0-9a-f]{32}$/)
      assert.deepEqual(rest,{appId:authorizer,componentAppId:appId,webOAuthAuthorized:true,redirectUri:origin+relayPath})
      const next=await signed(a,'binding-component',singleStateInput)
      assert.equal(next.status,200)
      assert.notEqual((await next.json()).relayState,relayState)
      const params={code:bindingCode,state:relayState}
      const expected=singleStateInput.returnUrl+'?'+new URLSearchParams(params)
      for (let i=0;i<2;i++) {
        const callback=await relayGet(params)
        assert.equal(callback.status,302)
        assert.equal(callback.headers.get('location'),expected)
      }
      timer=start+300_000
      await deniedCallback(params,/会话无效或已过期/)
    } finally { timer=start }
  })
  await t.test('relay persists a five-minute mapping; previews, malformed codes and retries do not consume it',async()=>{
    const start=timer, before=calls.length
    const res=await signed(a,'binding-component',relayInput,a.license,randomUUID(),
      {'x-forwarded-host':'not-authority.example','x-forwarded-proto':'http'})
    assert.equal(res.status,200)
    const {relayState,...rest}=await res.json()
    assert.deepEqual(rest,{appId:authorizer,componentAppId:appId,webOAuthAuthorized:true,redirectUri:origin+relayPath})
    assert.match(relayState,/^[a-f0-9]{32}$/)
    assert.notEqual(relayState,relayInput.clientState)
    const lookup=()=>store.db.prepare('SELECT * FROM wechat_binding_relays WHERE state_hash=?').get(sha256(relayState))
    assert.equal(lookup().expires_at,start+300_000)
    assert.notEqual(lookup().client_state_cipher,relayInput.clientState)
    const params={code:bindingCode,state:relayState}
    const expected=relayInput.returnUrl+'?'+new URLSearchParams({code:bindingCode,state:relayInput.clientState})
    const reloaded=new WechatOpenPlatform(store,sms.masterKey,{origin,clock:()=>timer})
    assert.equal(reloaded.bindingCallback(new URLSearchParams(params)),expected)
    assert.equal((await relayGet(params)).headers.get('location'),expected)
    await deniedCallback({code:bindingCode,state:'0'.repeat(32)},/会话无效或已过期/)
    await deniedCallback({code:bindingCode},/会话无效或已过期/)
    for (const code of ['', 'contains space', 'a'.repeat(257), 'x\ny'])
      await deniedCallback({...params,code},/授权码无效/)
    await deniedCallback([['state',relayState],['code',bindingCode],['code','another']],/授权码无效/)
    await deniedCallback([['state',relayState],['state',relayState],['code',bindingCode]],/会话无效或已过期/)
    const setDomains=store.db.prepare('UPDATE instances SET domains=? WHERE id=?')
    try {
      setDomains.run('["changed.example.com"]',a.id)
      await deniedCallback(params,/未在当前实例精确登记/)
      setDomains.run('["client-a.example.com"]',a.id)
      timer=start+299_999
      for (let i=0;i<2;i++) {
        const retry=await relayGet({...params,returnUrl:'https://client-b.example.com/'})
        assert.equal(retry.status,302)
        assert.equal(retry.headers.get('location'),expected)
        assert.equal(retry.headers.get('cache-control'),'no-store')
        assert.equal(retry.headers.get('referrer-policy'),'no-referrer')
      }
      assert.deepEqual(calls.slice(before),['api_get_authorizer_info'],'GET never calls WeChat')
      timer=start+300_000
      await deniedCallback(params,/会话无效或已过期/)
      const next=await signed(a,'binding-component',relayInput)
      assert.equal(next.status,200)
      assert.notEqual((await next.json()).relayState,relayState)
      assert.equal(lookup(),undefined,'issuing the next mapping removes expired rows')
    } finally {timer=start;setDomains.run('["client-a.example.com"]',a.id)}
  })
  await t.test('relay fails closed without a configured bare public HTTPS origin',async()=>{
    for (const bad of ['', 'http://authority.example','https://u:p@authority.example','https://authority.example/path',
      'https://authority.example/path/..','https://authority.example/?','https://authority.example/#',
      'https:///authority.example','https://localhost','https://127.0.0.1','https://[::1]']) {
      const service=new WechatOpenPlatform(store,sms.masterKey,{origin:bad,fetcher:()=>assert.fail('unexpected provider call')})
      await assert.rejects(service.bindingComponent(a.id,authorizer,relayInput.returnUrl,relayInput.clientState),
        e=>e.status===503 && /公网 HTTPS Origin/.test(e.message))
    }
  })
  await t.test('binding alone requires a current web grant for this account, including at code exchange',async()=>{
    try {
      for (const [grant,status] of [
        [undefined,502],[{authorization_appid:authorizer},502],
        [{...granted,func_info:[]},403],[{...granted,func_info:[scope(1),scope(2)]},403],
        [{...granted,func_info:[scope('4')]},502],[{...granted,func_info:[scope(4),null]},502],
        [{...granted,authorization_appid:secondAuthorizer},502],
        [{...granted,authorizer_appid:secondAuthorizer},502],
      ]) {
        webGrant=grant
        const before=calls.length
        for(const action of ['binding-component','binding-openid'])
          assert.equal((await signed(a,action,{appId:authorizer,code:bindingCode})).status,status)
        assert.deepEqual(calls.slice(before),['api_get_authorizer_info','api_get_authorizer_info'])
      }
      // Non-OAuth operations do not require a delegated web grant.
      webGrant={...granted,func_info:[scope(1)]}
      assert.equal((await signed(a,'reply-rules',{appId:authorizer})).status,200)
    } finally { webGrant=granted }
  })
  await t.test('binding code exchange returns only account-bound openid and does not replay a signed request',async()=>{
    bindingResponse=()=>Response.json({openid:bindingId,access_token:'fixture-oauth-token',refresh_token:'fixture-refresh-token',unionid:'fixture-unionid'})
    const exchange={appId:authorizer,code:bindingCode}, nonce=randomUUID()
    const before=calls.length
    const response=await signed(a,'binding-openid',exchange,a.license,nonce)
    assert.equal(response.status,200)
    assert.equal(response.headers.get('cache-control'),'no-store')
    assert.deepEqual(await response.json(),{appId:authorizer,openid:bindingId,webOAuthAuthorized:true})
    assert.equal((await signed(a,'binding-openid',exchange,a.license,nonce)).status,401)
    assert.deepEqual(calls.slice(before),['api_get_authorizer_info','binding-exchange'])
  })
  await t.test('binding errors are redacted and a revoked account cannot receive an in-flight result',async()=>{
    const exchange=()=>signed(a,'binding-openid',{appId:authorizer,code:bindingCode})
    for(const reply of [
      ()=>Response.json({errcode:40029,errmsg:'fixture-oauth-token '+bindingCode}),
      ()=>Response.json({openid:'bad!'}),()=>Response.json({appid:secondAuthorizer,openid:bindingId}),
      ()=>new Response('fixture-oauth-token',{status:503}),()=>{throw Error('fixture-oauth-token '+bindingCode)}
    ]){
      bindingResponse=reply
      const response=await exchange();assert.equal(response.status,502)
      const message=await response.text()
      for(const secret of [bindingCode,bindingId,'test-component-token','fixture-oauth-token']) assert.ok(!message.includes(secret))
    }
    bindingResponse=()=>{
      store.db.prepare("UPDATE wechat_open_accounts SET status='REVOKED' WHERE app_id=?").run(authorizer)
      return Response.json({openid:bindingId})
    }
    try {
      assert.equal((await exchange()).status,403)
      const before=calls.length
      assert.equal((await signed(a,'binding-component',{appId:authorizer})).status,403)
      assert.equal((await exchange()).status,403)
      assert.equal(calls.length,before)
    } finally { store.db.prepare("UPDATE wechat_open_accounts SET status='ACTIVE' WHERE app_id=?").run(authorizer) }
  })

  const rulesApi = (client, fields={}, target=authorizer) => signed(client,'reply-rules',{appId:target,...fields})
  const getRules = async (client=a,target=authorizer) => {
    const response = await rulesApi(client,{},target)
    assert.equal(response.status,200)
    return response.json()
  }
  const defaultRule = {id:1,ruleType:'DEFAULT',keyword:'',matchMode:'EXACT',replyType:'TEXT',content:'通用说明',priority:1000,enabled:true}
  const subscribeRule = {...defaultRule,id:2,ruleType:'SUBSCRIBE',content:'感谢关注 😀'}
  const keywordRule = {...defaultRule,id:3,ruleType:'KEYWORD',keyword:'Help & Go',content:'回复 & < > ]]> / 😀',priority:-1000}
  const containsRule = {...keywordRule,id:4,keyword:'help',matchMode:'CONTAINS',content:'包含关键词'}
  const disabledRule = {...keywordRule,id:5,priority:500,enabled:false,content:'不能出现'}
  assert.deepEqual(await getRules(),{revision:0,rules:[]})
  assert.deepEqual(await getRules(b,secondAuthorizer),{revision:0,rules:[]})
  assert.equal((await rulesApi(b)).status,403)
  assert.equal((await rulesApi(b,{revision:0,rules:[]})).status,403)
  assert.equal((await send('/api/client/wechat-open/reply-rules',{appId:authorizer})).status,401)

  // Simulate an authorized legacy account created before the OriginalID was saved.
  store.db.prepare('DELETE FROM wechat_open_message_routes WHERE app_id=?').run(authorizer)
  assert.deepEqual(await getRules(),{revision:0,rules:[]})
  assert.equal((await rulesApi(b,{revision:0,rules:[defaultRule]})).status,403)
  for (const rules of [[defaultRule],[]]) {
    const blocked=await rulesApi(a,{revision:0,rules})
    assert.equal(blocked.status,409)
    assert.deepEqual(await blocked.json(),{message:'请重新扫码授权以启用消息回调',errorCode:'WECHAT_MESSAGE_ROUTE_MISSING'})
  }
  assert.equal(store.db.prepare('SELECT 1 FROM wechat_open_reply_rules WHERE app_id=?').get(authorizer),undefined)
  const refreshed=await launch(a)
  assert.equal((await fetch(base+refreshed.path,{headers:{cookie:refreshed.browserCookie}})).status,200)
  assert.equal(store.db.prepare('SELECT original_id FROM wechat_open_message_routes WHERE app_id=?').get(authorizer).original_id,originalId)
  assert.deepEqual(await getRules(),{revision:0,rules:[]})

  for (const rules of [null,[null],Array(101).fill(defaultRule),[defaultRule,defaultRule],
    ...[{id:'1'},{id:0},{id:2**53},{priority:-1001},{priority:1001},{priority:2.5},{enabled:1},{replyType:'IMAGE'},
      {ruleType:'FOLLOW'},{matchMode:'REGEX'},{keyword:'x'},{content:'界'.repeat(683)},{content:'bad\u0000'}].map(change=>[{...defaultRule,...change}]),
    [{...keywordRule,keyword:' '}], [{...keywordRule,keyword:'x'.repeat(121)}]]) {
    assert.equal((await rulesApi(a,{revision:0,rules})).status,400)
  }
  assert.equal((await rulesApi(a,{rules:[]})).status,400)
  assert.equal((await rulesApi(a,{revision:'0',rules:[]})).status,400)
  assert.equal((await rulesApi(a,{revision:0,rules:Array.from({length:100},(_,i)=>({...defaultRule,id:i+1,content:'a'.repeat(700)}))})).status,413)
  assert.deepEqual(await getRules(),{revision:0,rules:[]})
  const inputs=[keywordRule,disabledRule,containsRule,defaultRule,subscribeRule]
  const writes=await Promise.all([rulesApi(a,{revision:0,rules:inputs}),rulesApi(a,{revision:0,rules:inputs})])
  assert.deepEqual(writes.map(response=>response.status).sort(),[200,409])
  const savedRules={revision:1,rules:[defaultRule,subscribeRule,disabledRule,keywordRule,containsRule]}
  assert.deepEqual(await writes.find(response=>response.ok).json(),savedRules)
  assert.deepEqual(await getRules(),savedRules)
  const encryptedRow=store.db.prepare('SELECT rules_cipher FROM wechat_open_reply_rules WHERE app_id=?').get(authorizer)
  assert.doesNotMatch(encryptedRow.rules_cipher,/Help|通用说明|感谢关注/)
  assert.deepEqual(await getRules(b,secondAuthorizer),{revision:0,rules:[]})

  function replyEvent(inner, to=originalId, at=Math.floor(timer/1000)) {
    return envelope('<xml><ToUserName>'+to+'</ToUserName><FromUserName>fixture-openid</FromUserName><CreateTime>'+at+'</CreateTime>'+inner+'</xml>')
  }
  const txt = (id,content) => '<MsgType>text</MsgType><MsgId>'+id+'</MsgId><Content>'+content+'</Content>'
  const exact = txt('18446744073709551614','hELP &amp; go')
  const candidates=await Promise.all([postMessage(authorizer,replyEvent(exact)),postMessage(authorizer,replyEvent(exact))])
  assert.equal(await decodeReply(candidates.find(response=>response.headers.get('content-type').startsWith('application/xml'))),keywordRule.content)
  assert.equal(await candidates.find(response=>response.headers.get('content-type').startsWith('text/plain')).text(),'success')
  assert.equal(await (await postMessage(authorizer,replyEvent(exact))).text(),'success')
  assert.equal(await decodeReply(await postMessage(authorizer,replyEvent(txt('7','please help now')))),containsRule.content)
  assert.equal(await decodeReply(await postMessage(authorizer,replyEvent(txt('8','other')))),defaultRule.content)
  const subscribe = '<MsgType>event</MsgType><Event>subscribe</Event>'
  assert.equal(await decodeReply(await postMessage(authorizer,replyEvent(subscribe))),subscribeRule.content)
  assert.equal(await (await postMessage(authorizer,replyEvent(subscribe))).text(),'success')
  for (const inner of ['<MsgType>event</MsgType><Event>SCAN</Event>','<MsgType>event</MsgType><Event>unsubscribe</Event>',
    '<MsgType>image</MsgType>','<MsgType>text</MsgType><Content>no-id</Content>',txt('9',' ')]) {
    assert.equal(await (await postMessage(authorizer,replyEvent(inner))).text(),'success')
  }
  assert.equal(await (await postMessage(authorizer,replyEvent(txt('10','other'),originalId,Math.floor(timer/1000)-601))).text(),'success')
  assert.equal((await postMessage(secondAuthorizer,replyEvent(txt('11','other')))).status,403)
  assert.equal(await (await postMessage(secondAuthorizer,replyEvent(txt('11','other'),'gh_second_test'))).text(),'success')
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM wechat_open_reply_receipts').get().n,4)
  assert.deepEqual(await (await rulesApi(a,{revision:1,rules:[]})).json(),{revision:2,rules:[]})
  assert.equal(await (await postMessage(authorizer,replyEvent(txt('12','other')))).text(),'success')
  assert.deepEqual(await (await rulesApi(a,{revision:2,rules:[defaultRule]})).json(),{revision:3,rules:[defaultRule]})

  assert.equal((await signed(b,'token',{appId:authorizer})).status,403)
  webGrant={...granted,func_info:[scope(1)]}
  assert.deepEqual(await (await signed(a,'token',{appId:authorizer})).json(),{accessToken:'test-access'})
  assert.deepEqual(await (await signed(a,'token',{appId:authorizer})).json(),{accessToken:'test-access'})
  webGrant=granted
  assert.equal(calls.filter(x=>x==='api_authorizer_token').length,1)
  const second=await launch(b)
  assert.equal((await fetch(base+second.path,{headers:{cookie:second.browserCookie}})).status,409)
  store.db.prepare("UPDATE projects SET status='PAUSED' WHERE id=?").run(a.project)
  assert.equal((await signed(a,'token',{appId:authorizer})).status,403)
  const pausedCalls=calls.length
  for(const action of ['binding-component','binding-openid'])
    assert.equal((await signed(a,action,{appId:authorizer,code:bindingCode})).status,403)
  assert.equal(calls.length,pausedCalls)
  assert.equal((await rulesApi(a)).status,403)
  assert.equal((await postMessage(authorizer,replyEvent(txt('13','paused')))).status,403)
  store.db.prepare("UPDATE projects SET status='ACTIVE' WHERE id=?").run(a.project)
  const maintenance=store.db.prepare('SELECT maintenance_until FROM projects WHERE id=?').get(a.project).maintenance_until
  store.db.prepare('UPDATE projects SET maintenance_until=? WHERE id=?').run(new Date(timer-1000).toISOString(),a.project)
  assert.equal((await rulesApi(a)).status,403)
  assert.equal((await postMessage(authorizer,replyEvent(txt('14','expired')))).status,403)
  store.db.prepare('UPDATE projects SET maintenance_until=? WHERE id=?').run(maintenance,a.project)
  const revoked=event('<InfoType>unauthorized</InfoType><AuthorizerAppid>'+authorizer+'</AuthorizerAppid>',timer+2000)
  assert.equal(await (await push(revoked)).text(),'success')
  assert.equal((await signed(a,'token',{appId:authorizer})).status,403)
  assert.equal((await rulesApi(a)).status,403)
  assert.equal(await (await postMessage(authorizer,message)).text(),'success')
  assert.equal(store.db.prepare('SELECT 1 FROM wechat_open_message_routes WHERE app_id=?').get(authorizer),undefined)
  assert.ok(wx.settings().messageReceivedAt,'second account receipt is unaffected by revocation')
  timer += 3000
  const rebound = await launch(a)
  assert.equal((await fetch(base+rebound.path,{headers:{cookie:rebound.browserCookie}})).status,200)
  assert.deepEqual(await getRules(),{revision:4,rules:[]})
  assert.equal((await rulesApi(a,{revision:3,rules:[defaultRule]})).status,409)
  assert.equal(await (await postMessage(authorizer,replyEvent(txt('15','old rules cannot reply')))).text(),'success')
  assert.equal(await (await push(revoked)).text(),'success')
  assert.deepEqual(await getRules(),{revision:4,rules:[]})
  timer += 61*60000
  const expired=await fetch(second.launchUrl,{headers:{cookie:second.browserCookie},redirect:'manual'})
  assert.equal(expired.status,410)
  assert.match(await expired.text(),/从客户后台重新发起/)
  assert.equal(wx.status().ready,false)
  assert.equal((await (await fetch(base+configRoute,{headers:{cookie}})).json()).ready,false)
})
