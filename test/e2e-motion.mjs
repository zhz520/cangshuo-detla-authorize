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
store.createCustomer({id:'motion-fixture',name:'动效夹具'},'test')
// Present already-complete synthetic orders; do not create, prepay or notify.
const payments=new PaymentService(store,{fetcher:()=>{throw new Error('unexpected provider request')}})
const server = createAuthorityServer(store,{payments,staticDirectory:path.resolve(process.env.E2E_DIST || 'dist')})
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
  page.setDefaultTimeout(12000)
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
  // Observe actual CSS animations on the production bundle, not transient Vue class names.
  await page.evaluate(() => {
    window.modalEvents = []
    document.addEventListener('animationstart', event => {
      if (event.target.matches('.el-dialog, .el-message-box')) {
        window.modalEvents.push([event.target.classList.contains('el-dialog') ? 'dialog' : 'confirm', event.animationName])
      }
    })
  })
  for (const [width, height, preference] of [[1440,960,'no-preference'],[390,600,'no-preference'],[390,600,'reduce']]) {
    await page.setViewportSize({width,height})
    await page.emulateMedia({reducedMotion:preference})
    for (const [kind, trigger, title] of [['dialog','新增客户','新增客户'],['confirm','删除','删除客户']]) {
      await page.evaluate(() => { window.modalEvents.length = 0 })
      await page.getByRole('button',{name:trigger,exact:true}).first().click()
      const modal = page.getByRole('dialog',{name:title,exact:true})
      await expect(modal).toBeVisible()
      const panel = page.locator(kind === 'dialog' ? '.el-dialog:visible' : '.el-message-box:visible')
      const overlay = panel.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " el-overlay ")]')
      await expect(overlay).toHaveCSS('backdrop-filter',preference === 'reduce' ? 'none' : 'blur(4px)')
      if (preference !== 'reduce') await expect.poll(() => page.evaluate(() => window.modalEvents)).toContainEqual([kind,'authority-modal-in'])
      await panel.evaluate(async el => { await Promise.all(el.getAnimations().map(a => a.finished.catch(()=>{}))) })
      const box = await panel.boundingBox()
      assert.ok(Math.abs(box.x + box.width/2 - width/2) <= 2 && Math.abs(box.y + box.height/2 - height/2) <= 2, JSON.stringify({kind,width,height,box}))
      await modal.getByRole('button',{name:'取消',exact:true}).click()
      await expect(modal).toBeHidden()
      const events = await page.evaluate(() => window.modalEvents)
      assert.deepEqual(events, preference === 'reduce' ? [] : [[kind,'authority-modal-in'],[kind,'authority-modal-out']])
    }
  }
  await page.emulateMedia({reducedMotion:'no-preference'})
  await page.setViewportSize({width:1440,height:960})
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
  // Failed boot chunks retain an actionable document without reloading in a loop.
  for (const [path, chunk, status] of [
    ['/#sms','authority-ui','运营中心加载失败'],
    ['/chat/demo','support-ui','客服页面加载失败']
  ]) {
    await page.goto('about:blank') // A hash-only navigation would reuse the mounted app.
    const blocked = '**/assets/'+chunk+'-*.js'
    let documents=0
    const countDocument=req=>{if(req.resourceType()==='document' && req.frame()===page.mainFrame())documents++}
    page.on('request',countDocument)
    let unblock, attempts=0
    const held = new Promise(resolve=>{ unblock=resolve })
    await page.route(blocked, async route => {
      attempts++
      await held
      await route.abort()
    })
    await page.goto(base+path,{waitUntil:'commit'})
    await expect(page.getByRole('status')).toContainText('正在打开')
    await expect.poll(()=>attempts).toBeGreaterThan(0)
    // The first document can show the manual recovery alert while reload is pending.
    // Wait for the expected reload to commit before asserting on the final document.
    const reload = chunk==='authority-ui'
      ? page.waitForEvent('framenavigated', frame => frame===page.mainFrame() && frame.url()===base+path)
      : null
    unblock()
    if(reload) await reload
    await expect(page.getByRole('alert')).toContainText(status)
    assert.equal(documents,chunk==='authority-ui'?2:1,'only one automatic document reload across entries')
    page.off('request',countDocument)
    await page.unroute(blocked)
    await page.getByRole('link',{name:'重新加载'}).click()
    if(chunk==='authority-ui'){
      await expect(viewport).toHaveAttribute('data-motion-page','sms')
      await expect(page.getByRole('tab',{name:'模板管理',exact:true})).toBeVisible()
    }else{
      await expect(page.locator('.support-app')).toBeVisible()
      await expect(page.locator('.support-boot')).toHaveCount(0)
    }
  }
  await page.setViewportSize({width:390,height:844})
  await page.emulateMedia({reducedMotion:'no-preference'})
  await page.goto(base+'/#sms')
  const tab = name => page.getByRole('tab',{name,exact:true})
  await tab('模板管理').click()
  await expect(page.locator('.motion-tabs')).toHaveAttribute('data-tab-direction','forward')
  await tab('接入配置').click()
  await expect(page.locator('.motion-tabs')).toHaveAttribute('data-tab-direction','back')
  const toggle = page.getByRole('button',{name:'打开菜单'})
  await toggle.click()
  const sidebar=page.locator('#operator-sidebar')
  await expect(sidebar.locator('[aria-current=page]')).toBeFocused()
  await expect(page.locator('.workspace')).toHaveJSProperty('inert',true)
  await expect.poll(()=>sidebar.evaluate(el=>{
    const row=el.querySelector('[aria-current=page]').getBoundingClientRect()
    const marker=el.querySelector('.nav-selection-marker').getBoundingClientRect()
    return Math.abs(row.y-marker.y)+Math.abs(row.width-marker.width)
  })).toBeLessThan(2)
  await expect(sidebar).toHaveCSS('transition-timing-function',/1\.08/)
  await page.keyboard.press('Escape')
  await expect(toggle).toBeFocused()
  await toggle.click()
  await sidebar.getByRole('button',{name:'客户管理',exact:true}).click()
  await expect(viewport).toHaveAttribute('data-motion-page','customers')
  await expect(page.locator('.workspace')).toHaveJSProperty('inert',false)
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false)
  await page.emulateMedia({reducedMotion:'reduce'})
  await toggle.click()
  assert.ok(await sidebar.evaluate(el=>parseFloat(getComputedStyle(el).transitionDuration)<.01))
  await page.keyboard.press('Escape')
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
  console.log('PASS: '+navigationItems.length+' registered hash menus; stable shell, focus, history, deep link, slow first read, failed refresh/retry, reduced motion on reload; two boot failures and operator reload, mobile drawer/marker/tabs and reduced motion; four independent SMS/identity package/balance receipts; local fixture only')
} finally {await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));store.close()}
