import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { createServer } from 'node:http'
import { chromium } from 'playwright'
import { expect } from 'playwright/test'
import { AuthorityStore, fail } from '../server/store.mjs'
import { createAuthorityServer } from '../server/http.mjs'

const state = 'A'.repeat(43)
const proof = 'B'.repeat(43)
const prefix = '/api/wechat/open-platform/'
let claims = 0, completions = 0
const providerPath = '/fixture/wechat'
const callbackPath = prefix + 'complete/' + state + '?auth_code=browser-fixture'
const observedReferers = []
const checkLaunch = (_, browser) => {
  if (claims && browser !== proof) fail('请用原浏览器继续，或回客户后台重新生成。', 409)
}
const wechat = {
  checkLaunch,
  launch(id, browser) {
    checkLaunch(id, browser)
    claims ||= 1
    return { url:providerOrigin+providerPath, browser:proof, maxAge:60 }
  },
  complete(_, browser, code) {
    assert.equal(browser,proof,'secure cookie must reach callback after provider navigation')
    assert.equal(code,'browser-fixture')
    completions++
  }
}
const { privateKey } = generateKeyPairSync('ed25519',{privateKeyEncoding:{type:'pkcs8',format:'pem'}})
const store = new AuthorityStore({database:':memory:',privateKey,ownerUsername:'owner',ownerPassword:'Local-browser-fixture-only'})
const application = createAuthorityServer(store,{wechat})
const server = createServer((req,res)=>{
  if(req.url !== providerPath) {
    // The only intervention is substituting the allowed provider host in
    // CSP: both sites stay on loopback, and the real Referrer-Policy is used.
    const writeHead=res.writeHead
    res.writeHead=function(status,headers) {
      if(headers?.['Content-Security-Policy'])
        headers['Content-Security-Policy']=headers['Content-Security-Policy'].replace('https://mp.weixin.qq.com',providerOrigin)
      return writeHead.call(this,status,headers)
    }
    return application.emit('request',req,res)
  }
  observedReferers.push(req.headers.referer ?? null)
  res.writeHead(200,{'content-type':'text/html; charset=utf-8'})
  return res.end(`<h1>微信扫码页（隔离测试）</h1><a href="${origin+callbackPath}">模拟返回客户</a>`)
})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
const origin='http://127.0.0.1:'+server.address().port
const providerOrigin='http://localhost:'+server.address().port
const launch=origin+prefix+'launch/'+state
let browser
try {
  browser=await chromium.launch({headless:true,...(process.env.E2E_CHROMIUM_EXECUTABLE?{executablePath:process.env.E2E_CHROMIUM_EXECUTABLE}:{})})
  const context=await browser.newContext()
  const page=await context.newPage()
  await page.goto(launch)
  await expect(page.locator('main')).toHaveCSS('animation-name','authority-enter')
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.reload()
  await expect(page.locator('main')).toHaveCSS('animation-name','none')
  assert.equal(claims,0)
  await page.getByRole('button',{name:'继续前往微信'}).click()
  await expect(page.getByRole('heading',{name:'微信扫码页（隔离测试）'})).toBeVisible()
  assert.deepEqual(observedReferers,[origin+'/'],'provider must receive the authority origin and no authorization path or state')
  const another=await browser.newContext()
  const denied=await another.newPage()
  await denied.goto(launch)
  await expect(denied.getByRole('heading',{name:'暂未完成公众号授权'})).toBeVisible()
  await another.close()
  await page.goto(launch)
  await page.getByRole('button',{name:'继续前往微信'}).click()
  await expect(page.getByRole('heading',{name:'微信扫码页（隔离测试）'})).toBeVisible()
  assert.deepEqual(observedReferers,[origin+'/',origin+'/'])
  // The cross-site callback must still carry our Lax, secure browser cookie.
  await page.getByRole('link',{name:'模拟返回客户'}).click()
  await expect(page.getByRole('heading',{name:'公众号授权成功'})).toBeVisible()
  assert.equal(completions,1)
  console.log('WeChat browser launch: origin-only cross-site Referer, preview, retry and callback passed')
} finally {
  await browser?.close()
  await new Promise(resolve=>server.close(resolve))
  store.close()
}
