import test from 'node:test'
import assert from 'node:assert/strict'
import { createCipheriv, createHash, createHmac, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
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
  let timer=Date.now(), calls=[], preauthGate
  const wx=new WechatOpenPlatform(store,sms.masterKey,{origin,clock:()=>timer,fetcher:async (url,req)=>{
    const action=url.pathname.split('/').at(-1)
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
    if (action==='api_get_authorizer_info') return Response.json({authorizer_info:{nick_name:'测试号',user_name:originalId,service_type_info:{id:2}}})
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

  function signed(client, action, data={}, license=client.license, nonce=randomUUID()) {
    const path='/api/client/wechat-open/'+action
    const body=JSON.stringify({license,...data}), timestamp=String(Date.now())
    const signature=createHmac('sha256',client.secret).update(['POST',path,timestamp,nonce,'',sha256(body)].join('\n')).digest('hex')
    return fetch(base+path,{method:'POST',headers:{'content-type':'application/json','x-sms-instance':client.id,
      'x-sms-timestamp':timestamp,'x-sms-nonce':nonce,'x-sms-signature':signature},body})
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
  assert.equal((await signed(b,'token',{appId:authorizer})).status,403)
  assert.deepEqual(await (await signed(a,'token',{appId:authorizer})).json(),{accessToken:'test-access'})
  assert.deepEqual(await (await signed(a,'token',{appId:authorizer})).json(),{accessToken:'test-access'})
  assert.equal(calls.filter(x=>x==='api_authorizer_token').length,1)
  const second=await launch(b)
  assert.equal((await fetch(base+second.path,{headers:{cookie:second.browserCookie}})).status,409)
  store.db.prepare("UPDATE projects SET status='PAUSED' WHERE id=?").run(a.project)
  assert.equal((await signed(a,'token',{appId:authorizer})).status,403)
  store.db.prepare("UPDATE projects SET status='ACTIVE' WHERE id=?").run(a.project)
  const revoked=event('<InfoType>unauthorized</InfoType><AuthorizerAppid>'+authorizer+'</AuthorizerAppid>',timer+2000)
  assert.equal(await (await push(revoked)).text(),'success')
  assert.equal((await signed(a,'token',{appId:authorizer})).status,403)
  assert.equal(await (await postMessage(authorizer,message)).text(),'success')
  assert.equal(wx.settings().messageReceivedAt,null)
  timer += 61*60000
  const expired=await fetch(second.launchUrl,{headers:{cookie:second.browserCookie},redirect:'manual'})
  assert.equal(expired.status,410)
  assert.match(await expired.text(),/从客户后台重新发起/)
  assert.equal(wx.status().ready,false)
  assert.equal((await (await fetch(base+configRoute,{headers:{cookie}})).json()).ready,false)
})
