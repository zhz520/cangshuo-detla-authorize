import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium, expect } from 'playwright/test'
import { AuthorityStore } from '../server/store.mjs'
import { createAuthorityServer } from '../server/http.mjs'

const root=process.env.E2E_TEMP || (process.platform==='win32'?'D:/CodexData/temp/authority0917-ui':tmpdir())
await mkdir(root,{recursive:true})
const dir=await mkdtemp(path.join(root,'payment-ui-'))
const ownerPassword='Local-payment-config-fixture'
const { privateKey }=generateKeyPairSync('ed25519',{privateKeyEncoding:{format:'pem',type:'pkcs8'}})
const store=new AuthorityStore({database:':memory:',privateKey,ownerPassword,ownerUsername:'operator'})
store.dataDirectory=dir
const server=createAuthorityServer(store,{staticDirectory:path.resolve(process.env.E2E_DIST || 'dist')})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
let browser
try {
  browser=await chromium.launch({headless:true,executablePath:process.env.E2E_CHROMIUM_EXECUTABLE})
  const page=await browser.newPage()
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  await page.goto('http://127.0.0.1:'+server.address().port)
  await page.getByLabel('运营账号').fill('operator')
  await page.locator('input[type=password]').fill(ownerPassword)
  await page.getByRole('button',{name:'登录运营后台'}).click()
  await page.getByRole('navigation').getByRole('button',{name:'支付设置'}).click()
  const field=page.locator('.config-field').filter({has:page.locator('label',{hasText:'微信支付公钥文件'})})
  const upload=field.locator('button').filter({hasText:'上传文件'})
  const input=field.getByRole('textbox')
  // Click the actual Element Plus trigger; don't bypass it by calling the API.
  const choose=async buffer=>{
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'), upload.click()])
    await chooser.setFiles({name:'fixture.pem',mimeType:'text/plain',buffer})
  }
  await expect(field).toHaveCount(1)
  await expect(field.locator('.el-upload__input')).toBeHidden()
  await choose(Buffer.from('not a public key'))
  await expect(page.locator('.el-message--error')).toContainText('公钥')
  await expect(input).toHaveValue('')
  const {publicKey}=generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'pem'}})
  await choose(Buffer.from(publicKey))
  const stored=path.join(dir,'payment-keys','wechat','wechat-pay-public-key.pem')
  await expect(input).toHaveValue(stored)
  assert.equal(await readFile(stored,'utf8'),publicKey)
  await page.getByRole('button',{name:'保存支付通道'}).click()
  await expect(page.getByText('支付通道已保存',{exact:true})).toBeVisible()
  await page.reload()
  await expect(input).toHaveValue(stored)
  assert.equal(store.management.paymentProviders()[0].enabled,false)
  assert.deepEqual(errors,[])
  console.log('PASS: lazy payment settings, native file chooser, invalid PEM rejected, generated public key uploaded, disabled channel saved and reloaded')
} finally {
  await browser?.close()
  server.closeAllConnections()
  await new Promise(resolve=>server.close(resolve))
  store.close()
  if(path.dirname(path.resolve(dir))===path.resolve(root))await rm(dir,{recursive:true,force:true})
}
