import metadata from '../package.json' with { type: 'json' }
import { motionCss } from './presentation/motion.mjs'
import { isMobileWechat, checkoutPath } from './checkout-scene.mjs'
import { createServer } from 'node:http'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { HttpError, fail } from './store.mjs'
import { DEFAULT_PRODUCT } from './management.mjs'
import { Mailer } from './mail.mjs'
import { PaymentService } from './payments.mjs'
import { Support } from './support.mjs'
import { ChatComplianceAudit } from './chat-audit.mjs'
import { UsageBilling } from './usage.mjs'
import { IdentityVerificationService } from './identity.mjs'
import { IdentityProviderSettings } from './identity-provider-settings.mjs'
import { WechatOpenPlatform, wechatMessagePrefix, bindingCallbackPath } from './wechat-open-platform.mjs'
import { IdentityPackageService } from './identity-packages.mjs'
import { IdentityPackagePaymentService } from './identity-payments.mjs'
import { SmsService } from './sms.mjs'
import { SmsPackagePaymentService } from './sms-payments.mjs'
import { Readable,Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const equal = (a, b) => { const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || '')); return x.length === y.length && timingSafeEqual(x, y) }
const html = value => String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;')
const wechatBrowserPage = (response,status,title,message,{continueLaunch=false}={}) => {
  response.writeHead(status,{'Content-Type':'text/html; charset=utf-8','Referrer-Policy':continueLaunch?'strict-origin':'no-referrer',
    'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://mp.weixin.qq.com; frame-ancestors 'none'; base-uri 'none'"})
  return response.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${html(title)}</title><style>${motionCss}body{margin:0;background:#f6f7f8;color:#17191d;font:16px system-ui,sans-serif}main{margin:clamp(24px,8vh,100px) auto;padding:28px;max-width:510px;border-radius:14px;background:white}p{line-height:1.65;color:#4b5563}button{padding:10px 16px;border:0;border-radius:8px;background:#17191d;color:white;font:inherit;cursor:pointer}@media(max-width:600px){main{margin-inline:16px}}</style></head><body><main data-motion-enter><h1>${html(title)}</h1><p>${html(message)}</p>${continueLaunch?'<form method="post"><button type="submit">继续前往微信</button></form>':''}</main></body></html>`)
}
const requestBaseUrl = request => {
  if (process.env.AUTHORITY_PUBLIC_URL) return new URL(process.env.AUTHORITY_PUBLIC_URL).origin
  const forwardedProto = String(request.headers['x-forwarded-proto'] || '').split(',', 1)[0].trim().toLowerCase()
  const protocol = forwardedProto === 'https' ? 'https' : 'http'
  const host = String(request.headers['x-forwarded-host'] || request.headers.host || '').split(',', 1)[0].trim()
  if (!host || !/^[a-z0-9.:[\]-]+$/i.test(host)) return ''
  return `${protocol}://${host}`
}
const releaseNotesPage = (productId, release) => `<main data-motion-enter><p class="eyebrow">CANGSHUO · RELEASE NOTES</p><h1>软件正式版 ${html(release.version)}</h1><p class="meta">软件 ${html(productId)} · 发布于 ${html(release.published_at)}</p><section><h2>更新说明</h2><pre>${html(release.notes)}</pre></section><section><h2>更新内容</h2>${release.items.length ? `<ul>${release.items.map(item=>`<li><strong>${html(item.name)}</strong>${item.required?' <span class="tag">必要更新</span>':''}${item.description?`<p>${html(item.description)}</p>`:''}</li>`).join('')}</ul>` : '<p>此版本暂未登记可选更新内容。</p>'}</section><p class="foot">此页由授权运营中心提供。</p></main>`
export function createAuthorityServer(store, { secureCookie = false, staticDirectory, allowedOrigins = [], support = new Support(store), payments = null, sms = new SmsService(store), wechat = new WechatOpenPlatform(store, sms.masterKey) } = {}) {
  payments ||= new PaymentService(store, { sms })
  payments.smsPackagePayments ||= new SmsPackagePaymentService(store, { sms, payments })
  const chatAudit = new ChatComplianceAudit(store, support.moderation)
  const mailer = new Mailer(store)
  const usageBilling = new UsageBilling(store)
  const identityPackages = new IdentityPackageService(store, { billing: usageBilling })
  const identityPriceCents = Number(process.env.IDENTITY_PRICE_CENTS || '100')
  const identityProvider = new IdentityProviderSettings(store, sms.masterKey, { url: process.env.IDENTITY_PROVIDER_URL, token: process.env.IDENTITY_PROVIDER_TOKEN })
  const subjectPepper = process.env.IDENTITY_SUBJECT_PEPPER || (sms.masterKey && createHmac('sha256', sms.masterKey).update('identity-subject-v1').digest('hex'))
  const identity = new IdentityVerificationService(
    store,
    usageBilling,
    identityProvider,
    { priceCents: identityPriceCents, subjectPepper, packages: identityPackages }
  )
  payments.identityPackagePayments ||= new IdentityPackagePaymentService(store, { packages: identityPackages, payments })
  identity.packagePayments = payments.identityPackagePayments
  const attempts = new Map()
  const checkoutAttempts = new Map()
  const trustedOrigins = new Set(allowedOrigins.map(value => { try { const url = new URL(value); if (!['http:','https:'].includes(url.protocol) || url.username || url.password) throw new Error(); return url.origin } catch { fail('后台允许来源配置格式错误') } }))
  return createServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff'); response.setHeader('X-Frame-Options', 'DENY'); response.setHeader('Referrer-Policy', 'same-origin')
    response.setHeader('Cache-Control', 'no-store')
    const json = (data, status = 200) => { response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); response.end(JSON.stringify(data)) }
    try {
      const url = new URL(request.url, 'http://localhost'), route = url.pathname, method = request.method
      // Never forward local release commands, even for loopback clients or authenticated operators.
      if (/^\/(?:api\/)?local-release(?:\/|$)/.test(route)) return json({ error: 'NOT_FOUND' }, 404)
      if (route === bindingCallbackPath && method === 'GET') {
        response.setHeader('Referrer-Policy','no-referrer')
        try {
          response.writeHead(302,{Location:wechat.bindingCallback(url.searchParams)})
          return response.end()
        } catch (error) {
          if (!(error instanceof HttpError)) throw error
          return wechatBrowserPage(response,error.status,'未能继续公众号绑定',error.message)
        }
      }
      const wxPlatformEvent = route === '/api/wechat/open-platform/events'
      const wxAccountMessage = route.startsWith(wechatMessagePrefix)
      if ((wxPlatformEvent || wxAccountMessage) && method === 'POST') {
        const accountAppId = route.slice(wechatMessagePrefix.length)
        if (wxAccountMessage && !/^wx[A-Za-z0-9]{16}$/.test(accountAppId)) fail('公众号回调路径无效',404)
        const chunks = []
        let size = 0
        for await (const chunk of request.iterator({ destroyOnReturn:false })) {
          size += chunk.length
          if (size > (wxPlatformEvent ? 65536 : 262144)) fail('微信事件过大',413)
          chunks.push(chunk)
        }
        const xml = Buffer.concat(chunks).toString('utf8')
        const reply = wxPlatformEvent ? wechat.handleEvent(xml,url.searchParams) : wechat.receiveMessage(accountAppId,xml,url.searchParams)
        response.setHeader('Content-Type',reply === 'success' ? 'text/plain; charset=utf-8' : 'application/xml; charset=utf-8')
        return response.end(reply)
      }
      const wxBrowser = /^\/api\/wechat\/open-platform\/(launch|complete)\/([A-Za-z0-9_-]{43})$/.exec(route)
      if (wxBrowser && (method === 'GET' || (method === 'POST' && wxBrowser[1] === 'launch'))) {
        const [,action,state] = wxBrowser
        response.setHeader('Referrer-Policy','no-referrer')
        const name = 'wx_open_' + state
        const cookiePath = '/api/wechat/open-platform/'
        const browser = (request.headers.cookie || '').split(';').map(value=>value.trim()).find(value=>value.startsWith(name+'='))?.slice(name.length+1)
        try {
          if (action === 'launch') {
            // GET may be issued by prefetchers, link scanners or a reload:
            // never bind a browser or expose the provider URL on GET.
            if (method === 'GET') {
              wechat.checkLaunch(state,browser)
              return wechatBrowserPage(response,200,'微信公众号扫码授权','点击下方按钮打开微信官方扫码页。',{continueLaunch:true})
            }
            if (request.headers['sec-fetch-site'] === 'cross-site') fail('请在授权窗口点击继续，不要从其他站点提交。',403)
            const result = wechat.launch(state,browser)
            response.setHeader('Set-Cookie', name + '=' + result.browser + '; Path=' + cookiePath + '; Max-Age=' + result.maxAge + '; HttpOnly; Secure; SameSite=Lax')
            // WeChat checks the authorization entry domain via the actual
            // browser Referer. Disclose the origin only, never the state path.
            response.writeHead(303,{ Location:result.url, 'Referrer-Policy':'strict-origin' })
            return response.end()
          }
          await wechat.complete(state,browser,url.searchParams.get('auth_code'))
          response.setHeader('Set-Cookie', name + '=; Path=' + cookiePath + '; Max-Age=0; HttpOnly; Secure; SameSite=Lax')
          return wechatBrowserPage(response,200,'公众号授权成功','请关闭此页，返回客户后台查看公众号。')
        } catch (error) {
          if (error instanceof HttpError)
            return wechatBrowserPage(response,error.status,'暂未完成公众号授权',error.message)
          console.error('wechat_browser_authorization_failed',error.name)
          return wechatBrowserPage(response,500,'暂未完成公众号授权','请返回客户后台重新生成授权页；若仍失败，联系平台运营。')
        }
      }
      const publicSupport=route.startsWith('/api/support/')
      if(publicSupport){
        response.setHeader('Cross-Origin-Resource-Policy','same-origin')
        const fetchSite=request.headers['sec-fetch-site']
        if((method!=='GET'||url.searchParams.get('prepare')==='1')&&['cross-site','same-site'].includes(fetchSite))fail('请求来源不匹配',403)
      }
      const supportFile = method === 'POST' && /^\/api\/support\/[a-z0-9-]+\/(?:agent\/conversations\/\d+\/)?attachment$/.test(route)
      const receiptArray = route === '/api/sms/receipts/aliyun/http'
      let body = {}, rawBody = ''
      if (['POST', 'PUT', 'PATCH'].includes(method)) {
        if (request.headers.origin) {
          let origin; try { origin = new URL(request.headers.origin) } catch { fail('请求来源不正确', 403) }
          if (!['http:', 'https:'].includes(origin.protocol)) fail('请求来源不匹配', 403)
          if(publicSupport&&origin.host!==request.headers.host)fail('请求来源不匹配',403)
          if (trustedOrigins.size) {
            if (!trustedOrigins.has(origin.origin)) fail('请求来源不匹配', 403)
          } else {
            const forwarded = String(request.headers['x-forwarded-host'] || '').split(',', 1)[0].trim()
            const expectedHost = forwarded || request.headers.host
            if (!expectedHost || origin.host !== expectedHost) fail('请求来源不匹配', 403)
          }
        }
        if (!supportFile) {
          if (String(request.headers['content-type']||'').split(';',1)[0].trim().toLowerCase()!=='application/json') fail('请求必须为 JSON', 415)
          if(Number(request.headers['content-length'])>65536)fail('请求内容过大',413)
          let size = 0, chunks = []
          for await (const chunk of request.iterator({ destroyOnReturn: false })) { size += chunk.length; if (size > 65536) fail('请求内容过大', 413); chunks.push(chunk) }
          rawBody = Buffer.concat(chunks).toString('utf8')
          try { body = JSON.parse(rawBody || '{}') } catch { fail('JSON 格式不正确') }
          if (!body || typeof body !== 'object' || (Array.isArray(body) && !receiptArray)) fail('请求内容须为对象')
        }
      }
      if (route.startsWith('/api/support/')) return await support.handle(request, response, url, body, json, secureCookie)
      if (route === '/health' && method === 'GET') return json({ ok: true, service: 'cangshuo-detla-authorize', version: metadata.version })
      if (route === '/api/client/checkout' && method === 'POST') {
        const ip=String(request.headers['x-forwarded-for']||request.socket.remoteAddress||'').split(',',1)[0].trim()
        const now=Date.now(),entry=checkoutAttempts.get(ip)
        if(entry&&entry.until>now&&entry.count>=30)fail('购买请求过于频繁，请稍后重试',429)
        if(!entry||entry.until<=now)checkoutAttempts.set(ip,{count:1,until:now+60000});else entry.count++
        return json(await payments.createCheckout(body,requestBaseUrl(request)),201)
      }
      let checkoutMatch=route.match(/^\/api\/checkout\/([A-Za-z0-9_-]{43})$/)
      if(checkoutMatch&&method==='GET')return json(payments.summary(checkoutMatch[1]))
      checkoutMatch=route.match(/^\/api\/checkout\/([A-Za-z0-9_-]{43})\/native$/)
      if(checkoutMatch&&method==='GET')return json({svg:await payments.nativeQr(checkoutMatch[1])})
      checkoutMatch=route.match(/^\/api\/checkout\/([A-Za-z0-9_-]{43})\/prepay$/)
      if(checkoutMatch&&method==='POST'){
        if(!body||typeof body.method!=='string')fail('支付方式不正确')
        const ip=String(request.headers['x-forwarded-for']||request.socket.remoteAddress||'').split(',',1)[0].trim()
        return json(await payments.prepay(checkoutMatch[1],body.method,{clientIp:ip}))
      }
      if ((route === '/api/pay/wx/oauth' || route === '/api/pay/wx/oauth-callback') && method === 'GET') {
        response.setHeader('Referrer-Policy', 'no-referrer')
        const token = String(url.searchParams.get('token') || '')
        const kind = String(url.searchParams.get('kind') || '')
        let page, status = 200
        try {
          payments.validateToken(token)
          if (!['', 'sms', 'identity'].includes(kind)) fail('支付类型无效', 400)
          if (!isMobileWechat(request.headers['user-agent'])) {
            response.writeHead(302, { Location: checkoutPath(token, kind) })
            return response.end()
          }
          if (route === '/api/pay/wx/oauth') {
            response.writeHead(302, { Location: payments.oauthUrl(token, { kind }) })
            return response.end()
          }
          if (!equal(token, url.searchParams.get('state'))) fail('微信授权状态已失效，请返回收款页重试', 400)
          page = await payments.oauthCallback(token, String(url.searchParams.get('code') || ''), kind)
        } catch (error) {
          status = error instanceof HttpError ? error.status : 502
          page = payments.renderMessage(error instanceof HttpError ? error.message : '微信支付暂不可用，请返回收款页重试')
        }
        response.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'")
        response.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' })
        return response.end(page)
      }
      if(route==='/api/pay/wx/notify'&&method==='POST'){
        const result=await payments.notification(request.headers,rawBody)
        return json({code:'SUCCESS',message:'成功',ignored:Boolean(result.ignored)})
      }
      const payMatch=route.match(/^\/pay\/([A-Za-z0-9_-]{43})$/)
      if(payMatch&&method==='GET'){
        response.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'")
        const page = await payments.page(payMatch[1],request,requestBaseUrl(request))
        response.writeHead(200,{ 'Content-Type':'text/html; charset=utf-8' })
        return response.end(page)
      }
      let publicMatch = route.match(/^\/public\/release-notes\/([\w-]+)\/([^/]+)$/)
      if (publicMatch && method === 'GET') {
        const productId=publicMatch[1],version=decodeURIComponent(publicMatch[2]),release=store.releaseService.publicNotes(productId,version)
        response.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'")
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        return response.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>正式版 ${html(release.version)} · 发布说明</title><style>${motionCss}:root{color-scheme:light}*{box-sizing:border-box}body{margin:0;background:#f4f6fa;color:#20293a;font:15px/1.75 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}main{width:min(860px,calc(100% - 32px));margin:42px auto;padding:clamp(24px,5vw,48px);background:#fff;border:1px solid #dfe4ec;border-radius:18px;box-shadow:0 16px 50px #26364b12}.eyebrow{color:#66758a;font-size:12px;letter-spacing:.14em}h1{margin:6px 0 8px;font-size:clamp(26px,5vw,38px)}h2{margin:28px 0 12px;font-size:19px}.meta{color:#69778c;margin:0 0 26px}pre{white-space:pre-wrap;overflow-wrap:anywhere;margin:0;padding:20px;background:#f7f8fb;border-left:4px solid #2f65eb;border-radius:8px;font:inherit}ul{list-style:none;padding:0;margin:0;display:grid;gap:10px}li{padding:16px;border:1px solid #e1e6ef;border-radius:10px}li p{margin:5px 0 0;color:#66758a}.tag{display:inline-block;margin-left:8px;padding:1px 8px;border-radius:999px;background:#fff3d6;color:#8b5c00;font-size:12px}.foot{margin-top:32px;color:#8190a4;font-size:13px}@media(max-width:560px){main{margin:16px auto;border-radius:12px}}</style></head><body>${releaseNotesPage(productId,release)}</body></html>`)
      }
      if (route === '/api/client/report' && method === 'POST') {
        const claims=store.reportVersion(body.license, body.version)
        store.management.updateNotification(claims.instanceId,body.updateResult)
        const productId=JSON.parse(Buffer.from(claims.project.payload,'base64url')).productId
        return json({...claims,updates:store.management.clientUpdates(productId,body.version,requestBaseUrl(request) || undefined),modules:store.management.clientModules(productId)})
      }
      if(route==='/api/client/update-plan' && method==='POST')return json(store.releaseService.plan(body))
      if (route.startsWith('/api/client/wechat-open/') && method === 'POST') {
        const caller = sms.verifyClient(request.headers, method, route, rawBody, body)
        wechat.verifyClient(caller,body)
        if (route === '/api/client/wechat-open/status') return json(wechat.status())
        if (route === '/api/client/wechat-open/start') return json(await wechat.start(caller))
        if (route === '/api/client/wechat-open/progress') return json(wechat.progress(caller,body.state))
        if (route === '/api/client/wechat-open/binding-component') return json(await wechat.bindingComponent(caller,body.appId,body.returnUrl,body.clientState))
        if (route === '/api/client/wechat-open/binding-openid') return json(await wechat.bindingOpenid(caller,body.appId,body.code))
        if (route === '/api/client/wechat-open/token') return json(await wechat.accessToken(caller,body.appId))
        if (route === '/api/client/wechat-open/reply-rules') return json(wechat.replyRules(caller,body))
        fail('公众号接入接口不存在',404)
      }
      if (route.startsWith('/api/client/identity/') && method === 'POST') {
        const caller = sms.verifyClient(request.headers, method, route, rawBody, body)
        if (identity.client(body).instance.id !== caller) fail('实名请求实例授权不匹配', 403)
        if (route === '/api/client/identity/verify') return json(await identity.verify(body))
        if (route === '/api/client/identity/account') return json(identity.account(body))
        const checkout = route.match(/^\/api\/client\/identity\/packages\/([a-f\d-]{36})\/checkout$/)
        if (checkout) return json(await identity.createPackageCheckout({ ...body, packageId: checkout[1] }, requestBaseUrl(request)), 201)
        fail('实名核验接口不存在', 404)
      }
      if (route.startsWith('/api/client/chat-audit/')) {
        const caller = sms.verifyClient(request.headers, method, route, rawBody, body)
        if (route === '/api/client/chat-audit/policy' && method === 'GET') return json(chatAudit.clientPolicy(caller))
        if (route === '/api/client/chat-audit/daily' && method === 'POST') return json(await chatAudit.submitDaily(caller, body))
        fail('聊天合规审查接口不存在', 404)
      }
      if (route === '/api/sms/receipts/aliyun' && method === 'POST') {
        sms.verifyReceipt(request.headers, rawBody)
        return json(sms.applyReceipts(body.reports))
      }
      if (route === '/api/sms/receipts/aliyun/http' && method === 'POST') {
        sms.verifyHttpReceiptToken(url.searchParams.get('token') || '')
        const reports = Array.isArray(body) ? body : Array.isArray(body.reports) ? body.reports : [body]
        setImmediate(() => {
          sms.processAliyunHttpReports(reports).catch(error => console.error('SMS_HTTP_RECEIPT_FAILED', error?.message || error))
        })
        return json({ code: 0, msg: '成功' })
      }
      if (route.startsWith('/api/sms/v1/')) {
        const instanceId = sms.verifyClient(request.headers, method, route, rawBody, body)
        if (route === '/api/sms/v1/send' && method === 'POST') return json(await sms.send(instanceId, body, request.headers['idempotency-key']))
        if (route === '/api/sms/v1/records' && method === 'POST') return json(sms.clientRecords(instanceId, body))
        if (route === '/api/sms/v1/account' && method === 'GET') return json(sms.clientAccount(instanceId))
        if (route === '/api/sms/v1/packages' && method === 'GET') return json(sms.availablePackages(instanceId))
        let packageCheckout = route.match(/^\/api\/sms\/v1\/packages\/([a-f\d-]{36})\/checkout$/)
        if (packageCheckout && method === 'POST') return json(await payments.smsPackagePayments.createCheckout(instanceId, packageCheckout[1], requestBaseUrl(request)), 201)
        let smsRequest = route.match(/^\/api\/sms\/v1\/requests\/([a-f\d-]{36})$/)
        if (smsRequest && method === 'GET') return json(sms.requestForInstance(instanceId, smsRequest[1]))
        fail('短信接口不存在', 404)
      }
      let smsPackagePayMatch = route.match(/^\/pay\/sms-package\/([A-Za-z0-9_-]{43})$/)
      if (smsPackagePayMatch && method === 'GET') {
        response.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'")
        const page = await payments.smsPackagePayments.page(smsPackagePayMatch[1], request, requestBaseUrl(request))
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        return response.end(page)
      }
      smsPackagePayMatch = route.match(/^\/api\/checkout\/sms-package\/([A-Za-z0-9_-]{43})$/)
      if (smsPackagePayMatch && method === 'GET') return json(payments.smsPackagePayments.summary(smsPackagePayMatch[1]))
      smsPackagePayMatch = route.match(/^\/api\/checkout\/sms-package\/([A-Za-z0-9_-]{43})\/prepay$/)
      if (smsPackagePayMatch && method === 'POST') return json(await payments.smsPackagePayments.prepay(smsPackagePayMatch[1]), 201)
      let identityPackagePayMatch = route.match(/^\/pay\/identity-package\/([A-Za-z0-9_-]{43})$/)
      if (identityPackagePayMatch && method === 'GET') {
        response.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'")
        const page = await payments.identityPackagePayments.page(identityPackagePayMatch[1], request, requestBaseUrl(request))
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        return response.end(page)
      }
      identityPackagePayMatch = route.match(/^\/api\/checkout\/identity-package\/([A-Za-z0-9_-]{43})$/)
      if (identityPackagePayMatch && method === 'GET') return json(payments.identityPackagePayments.summary(identityPackagePayMatch[1]))
      identityPackagePayMatch = route.match(/^\/api\/checkout\/identity-package\/([A-Za-z0-9_-]{43})\/prepay$/)
      if (identityPackagePayMatch && method === 'POST') return json(await payments.identityPackagePayments.prepay(identityPackagePayMatch[1]), 201)
      if(route==='/api/client/artifact' && method==='POST') {
        const {result,size}=await store.releaseService.artifact(body);let bytes=0
        response.writeHead(200,{'Content-Type':'application/zip','Content-Length':String(size)})
        await pipeline(Readable.fromWeb(result.body),new Transform({transform(chunk,encoding,callback){bytes+=chunk.length;callback(bytes>size?new Error('Artifact too large'):null,chunk)}}),response)
        return
      }
      const token = (request.headers.cookie || '').split(';').map(value => value.trim()).find(value => value.startsWith('authority_session='))?.slice(18)
      if (route === '/api/login' && method === 'POST') {
        const bucket = String(request.socket.remoteAddress), time = Date.now()
        let attempt = attempts.get(bucket)
        if (attempt && attempt.until > time && attempt.count >= 5) fail('尝试过多，请 15 分钟后重试', 429)
        if (!attempt || attempt.until <= time) attempt = { count: 0, until: time + 900000 }
        try {
          if (typeof body.password !== 'string' || body.password.length > 256) fail('账号或密码不正确', 401)
          const session = store.login(body.username, body.password); attempts.delete(bucket)
          response.setHeader('Set-Cookie', `authority_session=${session.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800${secureCookie ? '; Secure' : ''}`)
          return json({ username: session.username, csrf: session.csrf })
        } catch (error) { attempt.count++; if (attempts.size >= 1000) attempts.delete(attempts.keys().next().value); attempts.set(bucket, attempt); throw error }
      }
      const session = store.session(token)
      if (route === '/api/session' && method === 'GET') return json(session ? { authenticated: true, username: session.username, csrf: session.csrf } : { authenticated: false })
      if (route === '/public/releases' && method === 'GET') return json({ releases: store.publishedReleases(), automaticInstall: false })
      if (route.startsWith('/api/')) {
        if (!session) fail('请先登录运营后台', 401)
        if (!['GET', 'HEAD'].includes(method) && !equal(request.headers['x-csrf-token'], session.csrf)) fail('请求校验失败，请刷新页面', 403)
        if (route.startsWith('/api/support-admin/')) return await support.owner(route, method, body, url.searchParams, session.username, json, response)
        if (route === '/api/chat-audit/settings' && method === 'GET') return json(chatAudit.settings())
        if (route === '/api/chat-audit/settings' && method === 'PUT') return json(chatAudit.saveSettings(body, session.username))
        if (route === '/api/chat-audit/runs' && method === 'GET') return json(chatAudit.runs(url.searchParams.get('limit')))
        const chatAuditRun = route.match(/^\/api\/chat-audit\/runs\/([0-9a-f-]{36})$/)
        if (chatAuditRun && method === 'GET') return json(chatAudit.runDetail(chatAuditRun[1]))
        if (route === '/api/logout' && method === 'POST') { store.logout(token); response.setHeader('Set-Cookie', 'authority_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'); return json({ ok: true }) }
        if (route === '/api/data' && method === 'GET') return json(store.lists())
        if (route === '/api/wechat-open-platform' && method === 'GET') return json(wechat.settings())
        if (route === '/api/wechat-open-platform' && method === 'PUT') return json(wechat.save(body,session.username))
        if (route === '/api/wechat-template-schemes' && method === 'GET') return json(store.management.wechatTemplateSchemes(url.searchParams.get('productId') || null))
        if (route === '/api/wechat-template-schemes' && method === 'POST') return json(store.management.createWechatTemplateScheme(body, session.username), 201)
        if (route === '/api/wechat-template-schemes/batch' && method === 'POST') return json(store.management.batchWechatTemplateSchemes(body, session.username))
        if (route === '/api/wechat-template-schemes/import' && method === 'POST') return json(store.management.importWechatTemplateSchemes(body, session.username), 201)
        if (route === '/api/wechat-template-instances' && method === 'GET') return json(store.management.wechatInstanceTemplates.list())
        const instanceEffective = route.match(/^\/api\/wechat-template-instances\/([0-9a-f-]{36})\/effective$/)
        if (instanceEffective && method === 'GET') return json(store.management.instanceEffectiveWechatTemplates(instanceEffective[1]))
        const instanceTemplates = route.match(/^\/api\/wechat-template-instances\/([0-9a-f-]{36})$/)
        if (instanceTemplates && method === 'GET') return json(store.management.wechatInstanceTemplates.get(instanceTemplates[1]))
        if (instanceTemplates && method === 'PUT') return json(store.management.wechatInstanceTemplates.replace(instanceTemplates[1], body, session.username))
        let wechatSchemeMatch
        if ((wechatSchemeMatch = route.match(/^\/api\/wechat-template-schemes\/([0-9a-f-]{36})\/convert$/)) && method === 'POST') return json(store.management.convertWechatTemplateScheme(wechatSchemeMatch[1], body, session.username))
        if ((wechatSchemeMatch = route.match(/^\/api\/wechat-template-schemes\/([0-9a-f-]{36})\/status$/)) && method === 'PATCH') return json(store.management.setWechatTemplateSchemeStatus(wechatSchemeMatch[1], body, session.username))
        if ((wechatSchemeMatch = route.match(/^\/api\/wechat-template-schemes\/([0-9a-f-]{36})$/)) && method === 'PUT') return json(store.management.saveWechatTemplateScheme(body, session.username, wechatSchemeMatch[1]))
        if ((wechatSchemeMatch = route.match(/^\/api\/wechat-template-schemes\/([0-9a-f-]{36})$/)) && method === 'DELETE') return json(store.management.deleteWechatTemplateScheme(wechatSchemeMatch[1], session.username))
        if (route === '/api/sms/settings' && method === 'GET') return json(sms.settings())
        if (route === '/api/sms/settings' && method === 'PUT') return json(sms.saveSettings(body, session.username))
        if (route === '/api/usage/provider' && method === 'GET') return json(identityProvider.settings())
        if (route === '/api/usage/provider' && method === 'PUT') return json(identityProvider.save(body, session.username))
        if (route === '/api/sms/templates' && method === 'GET') return json(sms.templates())
        if (route === '/api/sms/templates' && method === 'POST') return json(sms.saveTemplate(body, session.username), 201)
        if (route === '/api/sms/templates/defaults' && method === 'POST') return json(sms.defaultVerificationTemplates(session.username), 201)
        if (route === '/api/sms/packages' && method === 'GET') return json(sms.packages())
        if (route === '/api/sms/packages' && method === 'POST') return json(sms.savePackage(body, session.username), 201)
        if (route === '/api/sms/accounts' && method === 'GET') return json(sms.accountRows())
        if (route === '/api/sms/credentials' && method === 'GET') return json(sms.credentials())
        if (route === '/api/sms/usage-summary' && method === 'GET') return json(sms.usageSummary(url.searchParams.get('projectId')))
        if (route === '/api/sms/usage' && method === 'GET') return json(sms.usage(url.searchParams.get('projectId'), url.searchParams.get('limit')))
        let smsMatch
        if ((smsMatch = route.match(/^\/api\/sms\/templates\/([a-z0-9_.-]{2,80})$/)) && method === 'PUT') return json(sms.saveTemplate({ ...body, templateKey: smsMatch[1] }, session.username))
        if ((smsMatch = route.match(/^\/api\/sms\/templates\/([a-z0-9_.-]{2,80})$/)) && method === 'DELETE') return json(sms.deleteTemplate(smsMatch[1], session.username))
        if ((smsMatch = route.match(/^\/api\/sms\/packages\/([a-f\d-]{36})$/)) && method === 'PUT') return json(sms.savePackage({ ...body, id: smsMatch[1] }, session.username))
        if ((smsMatch = route.match(/^\/api\/sms\/packages\/([a-f\d-]{36})$/)) && method === 'DELETE') return json(sms.deletePackage(smsMatch[1], session.username))
        if ((smsMatch = route.match(/^\/api\/sms\/accounts\/([a-f\d-]{36})$/)) && method === 'GET') return json(sms.accountDetail(smsMatch[1]))
        if ((smsMatch = route.match(/^\/api\/sms\/accounts\/([a-f\d-]{36})$/)) && method === 'PUT') return json(sms.saveAccount(smsMatch[1], body, session.username))
        if ((smsMatch = route.match(/^\/api\/sms\/accounts\/([a-f\d-]{36})\/credit$/)) && method === 'POST') return json(sms.credit(smsMatch[1], body.amountCents, body.reference, session.username))
        if ((smsMatch = route.match(/^\/api\/sms\/accounts\/([a-f\d-]{36})\/packages$/)) && method === 'POST') return json(sms.grantPackage(smsMatch[1], body.packageId, session.username))
        if ((smsMatch = route.match(/^\/api\/sms\/credentials\/([a-f\d-]{36})\/rotate$/)) && method === 'POST') return json(sms.rotateCredential(smsMatch[1], session.username))
        if ((smsMatch = route.match(/^\/api\/sms\/requests\/([a-f\d-]{36})\/reconcile$/)) && method === 'POST') return json(await sms.reconcileDelivery(smsMatch[1], body, session.username))
        if ((smsMatch = route.match(/^\/api\/sms\/requests\/([a-f\d-]{36})\/release$/)) && method === 'POST') return json(sms.releaseUnknown(smsMatch[1], session.username))
        if (route === '/api/runtime/tenants' && method === 'GET') return json(store.runtimeRegistry())
        if (route === '/api/service-groups' && method === 'GET') return json(store.serviceGroupService.list())
        if (route === '/api/service-groups' && method === 'POST') return json(store.serviceGroupService.save(body, session.username), 201)
        let match
        if ((match = route.match(/^\/api\/service-groups\/([a-z0-9][a-z0-9-]{0,47})$/))) {
          if (method === 'GET') return json(store.serviceGroupService.find(match[1]))
          if (method === 'PUT') return json(store.serviceGroupService.save(body, session.username, match[1]))
        }
        if ((match = route.match(/^\/api\/service-groups\/([a-z0-9][a-z0-9-]{0,47})\/plans$/))) {
          if (method === 'GET') return json(store.serviceGroupService.plans(match[1]))
          if (method === 'POST') return json(store.serviceGroupService.createPlan(match[1], body, session.username), 201)
        }
        if (route === '/api/shared-release-plans' && method === 'GET') return json(store.serviceGroupService.plans(url.searchParams.get('groupId')))
        if ((match = route.match(/^\/api\/shared-release-plans\/([0-9a-f-]{36})$/)) && method === 'GET') return json(store.serviceGroupService.getPlan(match[1]))
        if (route === '/api/public-key' && method === 'GET') return json({ publicKey: store.publicKey, format: 'delta-license-v1', minimumClientVersion: '1.2.0' })
        if (route === '/api/customers' && method === 'POST') return json(store.createCustomer(body, session.username), 201)
        if (route === '/api/instances' && method === 'POST') return json(store.createInstance(body, session.username), 201)
        if (route === '/api/entitlements' && method === 'GET') return json(store.listEntitlements())
        if (route === '/api/entitlements' && method === 'POST') return json(store.createEntitlement(body, session.username), 201)
        if (route === '/api/usage/accounts' && method === 'GET') return json(usageBilling.accounts())
        if (route === '/api/usage/requests' && method === 'GET') return json(usageBilling.requests(url.searchParams.get('instanceId'), url.searchParams.get('limit')))
        if (route === '/api/usage/ledger' && method === 'GET') return json(usageBilling.ledger(url.searchParams.get('instanceId'), url.searchParams.get('limit')))
        let usageMatch
        if ((usageMatch = route.match(/^\/api\/usage\/accounts\/([a-f\d-]+)\/release-stale$/)) && method === 'POST') return json(usageBilling.releaseStale(usageMatch[1], body.olderThanMs, session.username))
        if ((usageMatch = route.match(/^\/api\/usage\/requests\/([a-f\d-]+)\/release$/)) && method === 'POST') return json(usageBilling.releaseRequest(usageMatch[1], session.username))
        if (route === '/api/orders/preview' && method === 'GET') return json(store.orderPreview(url.searchParams.get('instanceId'), url.searchParams.get('moduleId')))
        if (route === '/api/orders' && method === 'POST') return json(store.createOrder(body, session.username), 201)
        if (route === '/api/releases' && method === 'POST') return json(store.releaseService.create(body, session.username), 201)
        if (route === '/api/products' && method === 'POST') return json(store.management.saveProduct(null,body,session.username),201)
        if (route === '/api/modules' && method === 'POST') return json(store.management.saveModule(body,session.username),201)
        if (route === '/api/projects' && method === 'POST') return json(store.management.saveProject(null,body,session.username),201)
        if (route === '/api/mail/settings' && method === 'PUT') return json(store.management.saveMailSettings(body,session.username))
        if ((match = route.match(/^\/api\/entitlements\/([^/]+)\/([^/]+)$/)) && method === 'PUT') return json(store.updateEntitlement(decodeURIComponent(match[1]),decodeURIComponent(match[2]),body,session.username))
        if ((match = route.match(/^\/api\/entitlements\/([^/]+)\/([^/]+)$/)) && method === 'DELETE') return json(store.deleteEntitlement(decodeURIComponent(match[1]),decodeURIComponent(match[2]),session.username))
        if ((match = route.match(/^\/api\/usage\/accounts\/([a-f\d-]+)\/credit$/)) && method === 'POST') return json(usageBilling.credit(match[1], body.amountCents, body.reference, session.username))
        if ((match = route.match(/^\/api\/usage\/accounts\/([a-f\d-]+)\/status$/)) && method === 'PUT') return json(usageBilling.setStatus(match[1], body.status, session.username))
        if ((match = route.match(/^\/api\/usage\/accounts\/([a-f\d-]+)$/)) && method === 'PUT') return json(usageBilling.saveAccount(match[1], body, session.username))
        if (route === '/api/identity/packages' && method === 'GET') return json(identityPackages.packages())
        if (route === '/api/identity/packages' && method === 'POST') return json(identityPackages.savePackage(body, session.username), 201)
        if ((match = route.match(/^\/api\/identity\/packages\/([a-f\d-]{36})$/)) && method === 'PUT') return json(identityPackages.savePackage({ ...body, id: match[1] }, session.username))
        if ((match = route.match(/^\/api\/identity\/packages\/([a-f\d-]{36})$/)) && method === 'DELETE') return json(identityPackages.deletePackage(match[1], session.username))
        if ((match = route.match(/^\/api\/usage\/accounts\/([a-f\d-]+)\/packages$/)) && method === 'POST') return json(identityPackages.grantPackage(match[1], body.packageId, session.username), 201)
        if ((match = route.match(/^\/api\/payments\/([\w-]+)$/)) && method === 'PUT') return json(store.management.savePaymentProvider(match[1],body,session.username))
        if (route === '/api/payment-keys/upload' && method === 'POST') return json(store.management.uploadPaymentKey(body,session.username),201)
        if (route === '/api/mail/test' && method === 'POST') return json(mailer.test(body,session.username))
        if ((match=route.match(/^\/api\/products\/([\w-]+)$/)) && method==='PUT') return json(store.management.saveProduct(match[1],body,session.username))
        if ((match=route.match(/^\/api\/customers\/([\w-]+)$/)) && method==='PUT') return json(store.updateCustomer(match[1],body,session.username))
        if ((match=route.match(/^\/api\/customers\/([\w-]+)$/)) && method==='DELETE') return json(store.deleteCustomer(match[1],session.username))
        if ((match=route.match(/^\/api\/projects\/([a-f\d-]+)$/)) && method==='PUT') return json(store.management.saveProject(match[1],body,session.username))
        if ((match=route.match(/^\/api\/instances\/([a-f\d-]+)\/identity$/)) && method==='GET') return json(store.management.identity(match[1],session.username))
        if ((match=route.match(/^\/api\/products\/([\w-]+)\/sync$/)) && method==='POST') return json(await store.releaseService.sync(match[1],true))
        if ((match=route.match(/^\/api\/mail\/([a-f\d-]+)\/retry$/)) && method==='POST') return json(mailer.retry(match[1],session.username))
        if ((match=route.match(/^\/api\/products\/([\w-]+)\/releases\/([^/]+)\/items$/)) && method==='PUT') return json(store.releaseService.configureItems(match[1],decodeURIComponent(match[2]),body,session.username))
        if ((match = route.match(/^\/api\/instances\/([a-f\d-]+)$/)) && method === 'PUT') return json(store.updateInstance(match[1], body, session.username))
        if ((match = route.match(/^\/api\/modules\/([\w-]+)$/)) && method === 'PUT') return json(store.updateModule(match[1], body, session.username))
        if ((match = route.match(/^\/api\/modules\/([\w-]+)$/)) && method === 'DELETE') return json(store.deleteModule(match[1], session.username))
        if ((match = route.match(/^\/api\/orders\/([a-f\d-]+)\/paid$/)) && method === 'POST') return json(store.markPaid(match[1], body, session.username))
        if ((match = route.match(/^\/api\/orders\/([a-f\d-]+)\/cancel$/)) && method === 'POST') return json(store.cancelOrder(match[1], body, session.username))
        if ((match = route.match(/^\/api\/orders\/([a-f\d-]+)\/maintenance$/)) && method === 'POST') return json(store.grantMaintenance(match[1], body, session.username))
        if ((match = route.match(/^\/api\/orders\/([a-f\d-]+)\/issue$/)) && method === 'POST') return json(store.issue(match[1], session.username))
        if ((match = route.match(/^\/api\/licenses\/([a-f\d-]+)$/)) && method === 'GET') return json(store.license(match[1]))
        if ((match = route.match(/^\/api\/releases\/([^/]+)\/publish$/)) && method === 'POST') return json(store.releaseService.publish(body.productId||DEFAULT_PRODUCT,decodeURIComponent(match[1]), session.username))
        fail('接口不存在', 404)
      }
      if (method !== 'GET' || !staticDirectory) fail('资源不存在', 404)
      const pathname = decodeURIComponent(route)
      if (pathname.split('/').some(segment => segment.startsWith('.'))) fail('资源不存在', 404)
      const root = path.resolve(staticDirectory), candidate = path.resolve(root, '.' + pathname)
      if (!candidate.startsWith(root + path.sep) && candidate !== root) fail('资源不存在', 404)
      let target = candidate
      if (/^\/chat\/[a-z0-9][a-z0-9-]{1,47}(?:\/agent)?\/?$/.test(route)) target=path.join(root,'support.html')
      else try { if (!(await stat(target)).isFile()) target = path.join(root, 'index.html') } catch { if(path.extname(pathname))fail('资源不存在，请刷新页面重试',404);target = path.join(root, 'index.html') }
      const extension = path.extname(target), types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.woff2': 'font/woff2' }
      if (!types[extension]) fail('资源不存在', 404)
      if (/^\/assets\/[^/]+-[A-Za-z0-9_-]{8,}\.(?:js|css|woff2|svg|png|jpg)$/.test(pathname)) response.setHeader('Cache-Control','public, max-age=31536000, immutable')
      response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
      const content = await readFile(target); response.writeHead(200, { 'Content-Type': types[extension] }); response.end(content)
    } catch (error) {
      if (response.headersSent) return response.end()
      if (error instanceof HttpError) return json({ message: error.message, ...(error.publicCode ? {errorCode: error.publicCode} : {}) }, error.status)
      if (/UNIQUE constraint failed: sms_templates\.template_key/.test(String(error.message))) return json({ message: '模板键已存在，请换一个模板键' }, 409)
      if (/UNIQUE constraint failed: sms_package_products\.code/.test(String(error.message))) return json({ message: '套餐编码已存在，请换一个编码' }, 409)
      if (/UNIQUE constraint failed: identity_package_products\.code/.test(String(error.message))) return json({ message: '套餐编码已存在，请换一个编码' }, 409)
      if (String(error.code || '').includes('CONSTRAINT') || /UNIQUE constraint/.test(error.message)) return json({ message: '编号已存在或关联信息不正确' }, 409)
      console.error('authority_request_failed', error.name)
      json({ message: '操作失败，请核对输入或联系维护人员' }, 500)
    }
  })
}
