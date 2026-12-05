import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import path from 'node:path'
import { chromium, expect } from 'playwright/test'
import { AuthorityStore } from '../server/store.mjs'
import { createAuthorityServer } from '../server/http.mjs'

const {privateKey}=generateKeyPairSync('ed25519',{privateKeyEncoding:{type:'pkcs8',format:'pem'}})
const ownerPassword='Touch-gesture-fixture-2026'
const store=new AuthorityStore({database:':memory:',privateKey,ownerUsername:'operator',ownerPassword})
store.createCustomer({ id: 'demo', name: '模版测试客户', note: 'CRUD 回归' }, 'test')
const projectId = store.management.saveProject(null, {
  customerId: 'demo',
  productId: 'detla',
  name: '模版测试电竞项目',
  maintenanceUntil: new Date(Date.now() + 365 * 86400000).toISOString()
}, 'test').id
const instanceId = randomUUID()
store.createInstance({
  id: instanceId,
  customerId: 'demo',
  projectId,
  name: '模版测试实例',
  runtimeTenantId: 'demo-520',
  domains: ['e2e.example.com'],
  maintenanceUntil: new Date(Date.now() + 365 * 86400000).toISOString()
}, 'test')

store.management.saveWechatTemplateScheme({role:'CS',scenario:'new_order',name:'手势回归',status:'ACTIVE',fields:{thing7:'productName',time3:'time'}},'qa')
const server=createAuthorityServer(store,{staticDirectory:path.resolve(process.env.E2E_DIST || 'dist')})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
let browser
try{
  browser=await chromium.launch({headless:true,executablePath:process.env.E2E_CHROMIUM_EXECUTABLE})
  const context=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true})
  const page=await context.newPage(),errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  const cdp=await context.newCDPSession(page)
  await page.goto('http://127.0.0.1:'+server.address().port+'/#wechatTemplates')
  await page.getByLabel('运营账号').fill('operator')
  await page.locator('input[type=password]').fill(ownerPassword)
  await page.getByRole('button',{name:'登录运营后台'}).tap()
  async function check(name,opener){
    await opener.tap()
    const sheet=page.locator('.el-drawer.open:visible'),grip=sheet.getByRole('slider',{name:'抽屉高度'})
    const ratio=()=>sheet.evaluate(el=>el.getBoundingClientRect().height/el.closest('.el-overlay').getBoundingClientRect().height)
    const at=percent=>expect.poll(async()=>Math.round(await ratio()*100)).toBe(percent)
    const touch=(type,points)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:points})
    await at(66)
    await grip.waitFor({state:'visible'})
    await expect.poll(()=>sheet.evaluate(el=>getComputedStyle(el).transform)).toBe('none')
    async function drag(delta,cancel=false){
      const box=await grip.boundingBox(),x=box.x+box.width/2,y=box.y+box.height/2
      await expect.poll(()=>page.evaluate(([x,y])=>!!document.elementFromPoint(x,y)?.closest('.sheet-grip'),[x,y])).toBe(true)
      await touch('touchStart',[{x,y}])
      const from=await ratio()
      for(let i=1;i<=6;i++){
        await touch('touchMove',[{x,y:y+delta*i/6}])
        if(i===2)await expect.poll(async()=>Math.abs(await ratio()-from),{message:'tracks finger before release'}).toBeGreaterThan(.025)
      }
      await touch(cancel?'touchCancel':'touchEnd',[])
    }
    await drag(-168);await at(94)
    await drag(170,true);await at(94)
    await drag(398);await at(38)
    await page.emulateMedia({reducedMotion:'reduce'})
    await grip.focus();await page.keyboard.press('ArrowUp');await at(66)
    await page.emulateMedia({reducedMotion:'no-preference'})
    await sheet.locator('.el-drawer__close-btn').tap()
    await expect(sheet).toHaveCount(0)
    console.log('PASS trusted touch follow, 66→94, cancel→94, 94→38, keyboard reduce→66, close:',name)
  }
  await check('方案详情',page.getByRole('button',{name:'详情',exact:true}).first())
  await page.getByRole('tab',{name:'实例专属方案',exact:true}).tap()
  await check('实例专属方案',page.getByRole('button',{name:'管理专属方案',exact:true}).first())
  await page.getByRole('button',{name:'打开菜单'}).tap()
  await page.getByRole('navigation').getByRole('button',{name:'实名用量账户'}).tap()
  await check('核验流水',page.getByRole('button',{name:'流水',exact:true}).first())
  await page.setViewportSize({width:1280,height:900})
  await page.getByRole('button',{name:'流水',exact:true}).first().click()
  await expect(page.locator('.el-drawer.open')).toHaveClass(/rtl/)
  await expect(page.getByRole('slider',{name:'抽屉高度'})).toHaveCount(0)
  assert.deepEqual(errors,[])
}finally{
  await browser?.close();server.closeAllConnections()
  await new Promise(resolve=>server.close(resolve));store.close()
}
