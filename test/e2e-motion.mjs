import assert from 'node:assert/strict'
import path from 'node:path'
import { generateKeyPairSync } from 'node:crypto'
import { chromium, expect } from 'playwright/test'
import { AuthorityStore } from '../server/store.mjs'
import { PaymentService } from '../server/payments.mjs'
import { createAuthorityServer } from '../server/http.mjs'
import { navigationItems } from '../src/navigation.js'

const { privateKey } = generateKeyPairSync('ed25519', {privateKeyEncoding:{type:'pkcs8',format:'pem'}})
const store = new AuthorityStore({database:':memory:', privateKey, ownerUsername:'operator', ownerPassword:'Motion-test-only-2026'})
// Present already-complete synthetic orders; do not create, prepay or notify.
const payments=new PaymentService(store,{fetcher:()=>{throw new Error('unexpected provider request')}})
const server = createAuthorityServer(store,{payments,staticDirectory:path.resolve('dist')})
for(const service of [payments.smsPackagePayments,payments.identityPackagePayments]){
  service.context=token=>({payment:null,summary:{status:'GRANTED',creditCents:token[0]==='b'?100:0,amountCents:100,messageCount:1,verificationCount:1,packageName:'测试',customerName:'夹具',projectName:'测试'}})
}
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve))
let browser
try {
  const base = 'http://127.0.0.1:'+server.address().port
  browser = await chromium.launch({headless:true, executablePath:process.env.E2E_CHROMIUM_EXECUTABLE})
  const context = await browser.newContext({viewport:{width:1440,height:960}})
  const page = await context.newPage(), issues = []
  let reads=0, hold=false, reject=false, release
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url())
    if(url.origin!==base){issues.push('external request');return route.abort()}
    if(url.pathname==='/api/data'){
      reads++
      if(hold){hold=false; await new Promise(resolve=>{release=resolve})}
      if(reject){reject=false;return route.fulfill({status:503,contentType:'application/json',body:'{"message":"test unavailable"}'})}
    }
    return route.continue()
  })
  page.on('pageerror',error=>issues.push(error.message))
  await page.addInitScript(()=>{
    const animate=Element.prototype.animate
    window.viewportEntries=[]
    Element.prototype.animate=function(...args){
      if(this.hasAttribute('data-motion-page'))window.viewportEntries.push([this.dataset.motionPage,args[1].duration])
      return animate.apply(this,args)
    }
  })
  await page.goto(base+'/#audit')
  await expect(page.locator('.login-page')).toHaveCSS('animation-name','authority-enter')
  await page.getByLabel('运营账号').fill('operator');await page.locator('input[type=password]').fill('Motion-test-only-2026')
  hold=true
  await page.getByRole('button',{name:'登录运营后台'}).click()
  const viewport=page.locator('[data-motion-page]')
  await expect(viewport).toHaveAttribute('data-motion-page','audit')
  await expect(viewport.locator('.page-loading')).toBeVisible()
  release()
  await expect(viewport).toHaveAttribute('aria-busy','false')
  await page.evaluate(()=>{window.motionSidebar=document.querySelector('aside');window.motionHeader=document.querySelector('.workspace > header');window.motionRoot=document.querySelector('[data-motion-page]')})
  const initialReads=reads
  assert.ok(navigationItems.length >= 19)
  for(const {id,name} of navigationItems){
    await page.getByRole('navigation').getByRole('button',{name,exact:true}).click()
    await expect(viewport).toHaveAttribute('data-motion-page',id)
    await expect(viewport.getByRole('heading',{level:1})).toHaveText(name)
    await expect(viewport.getByRole('heading',{level:1})).toBeFocused()
    assert.equal(await page.evaluate(()=>window.motionRoot===document.querySelector('[data-motion-page]')&&window.motionSidebar===document.querySelector('aside')&&window.motionHeader===document.querySelector('.workspace > header')),true)
  }
  const entries=()=>page.evaluate(()=>window.viewportEntries)
  assert.deepEqual((await entries()).slice(-navigationItems.length),navigationItems.map(({id})=>[id,200]))
  assert.equal(reads,initialReads)
  const visit=async name=>page.getByRole('navigation').getByRole('button',{name,exact:true}).click()
  await visit('客户管理')
  const search=viewport.getByRole('textbox',{name:'搜索当前列表'})
  await search.fill('no-match-motion')
  await page.setViewportSize({width:1440,height:380})
  const savedY=await page.evaluate(()=>{window.scrollTo(0,120);return scrollY})
  assert.ok(savedY>0)
  await visit('运营概览');await page.goBack()
  await expect(search).toBeFocused();await expect(search).toHaveValue('no-match-motion')
  await expect.poll(()=>page.evaluate(()=>scrollY)).toBe(savedY)
  await page.setViewportSize({width:1440,height:960})
  await visit('运营概览')
  const before=(await entries()).length
  hold=true;reject=true
  await page.getByRole('button',{name:'刷新',exact:true}).click()
  await expect(viewport.getByRole('button',{name:'加载中'})).toBeVisible()
  await expect(viewport.locator('.stats')).toBeVisible()
  await expect(viewport.locator('.page-loading')).toHaveCount(0)
  release()
  await expect(viewport.locator('.data-error')).toContainText('上次加载的数据')
  assert.equal((await entries()).length,before)
  await page.getByRole('button',{name:'刷新',exact:true}).click()
  await expect(viewport.locator('.data-error')).toHaveCount(0)
  await page.emulateMedia({reducedMotion:'reduce'})
  await visit('客户管理');await page.goBack()
  await expect(viewport).toHaveAttribute('data-motion-page','overview')
  assert.equal((await entries()).length,before)
  hold=true;await page.reload();await expect(viewport.locator('.page-loading')).toBeVisible()
  assert.equal(await viewport.locator('.page-loading').evaluate(el=>getComputedStyle(el,'::before').animationName),'none')
  release();await expect(viewport.locator('.stats')).toBeVisible()
  assert.deepEqual(await entries(),[])
  for(const kind of ['sms-package','identity-package']){
    for(const balance of [false,true]){
      await page.goto(base+'/pay/'+kind+'/'+(balance?'b':'a').repeat(43))
      await expect(page.locator('main[data-motion-enter] h1')).toHaveText(balance?'支付成功，余额已到账':'支付成功，套餐已发放')
      await expect(page.locator('main')).toHaveCSS('animation-name','none')
      await page.emulateMedia({reducedMotion:'no-preference'})
      await expect(page.locator('main')).toHaveCSS('animation-name','authority-enter')
      await page.emulateMedia({reducedMotion:'reduce'})
      assert.equal(await page.locator('script').count(),0)
    }
  }
  assert.deepEqual(issues,[])
  console.log('PASS: '+navigationItems.length+' registered hash menus; stable shell, focus, history, deep link, slow first read, failed refresh/retry, reduced motion on reload; four independent SMS/identity package/balance receipts; local fixture only')
} finally {await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));store.close()}
