import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'
import { expect } from 'playwright/test'
import { AuthorityStore } from '../server/store.mjs'
import { createAuthorityServer } from '../server/http.mjs'
import { WechatOpenPlatform } from '../server/wechat-open-platform.mjs'

const output = path.resolve(process.env.E2E_OUTPUT || 'D:/CodexData/temp/wechat-templates-crud')
if (process.platform === 'win32') assert(/^D:[\\/]/i.test(output), 'Artifacts must remain on D:')
mkdirSync(output, { recursive: true })

const { privateKey } = generateKeyPairSync('ed25519', { privateKeyEncoding: { type: 'pkcs8', format: 'pem' } })
const store = new AuthorityStore({
  database: ':memory:',
  privateKey,
  ownerUsername: 'owner',
  ownerPassword: 'Wechat-CRUD-E2E-Password-2026'
})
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

const wechat = new WechatOpenPlatform(store, null, { origin: 'https://authority.example' })
const server = createAuthorityServer(store, { wechat, staticDirectory: path.resolve('dist') })
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = 'http://127.0.0.1:' + server.address().port

let browser
try {
  browser = await chromium.launch({
    headless: true,
    ...(process.env.E2E_CHROMIUM_EXECUTABLE ? { executablePath: process.env.E2E_CHROMIUM_EXECUTABLE } : {})
  })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true })
  const page = await context.newPage()
  const pageErrors = [], consoleErrors = []
  page.on('pageerror', err => pageErrors.push(err.message))
  page.on('console', msg => {
    if (msg.type() !== 'error') return
    const text = msg.text()
    if (/409 \(Conflict\)/.test(text) || (/favicon\.ico/i.test(msg.location()?.url || '') && /404/.test(text))) return
    consoleErrors.push(text)
  })

  await page.goto(base)
  await page.getByRole('textbox').first().fill('owner')
  await page.locator('input[type=password]').fill('Wechat-CRUD-E2E-Password-2026')
  await page.getByRole('button', { name: '登录运营后台' }).click()
  await page.getByRole('heading', { name: '运营概览', exact: true }).waitFor()

  await page.getByRole('navigation', { name: '运营菜单' }).getByRole('button', { name: '公众号模板', exact: true }).click()
  await page.getByRole('heading', { name: '公众号模板', exact: true, level: 1 }).waitFor()
  await expect(page.locator('.wechat-insight-grid .insight-card')).toHaveCount(4)

  // 1. Multi-dimensional filtering & reset
  await page.getByRole('textbox', { name: '搜索模板方案' }).fill('管理员')
  await expect(page.getByText(/显示 \d+ \/ 19/)).toBeVisible()
  await page.getByRole('button', { name: '重置筛选' }).click()
  await expect(page.getByText('显示 19 / 19')).toBeVisible()

  // 2. Create with 填充推荐字段 + field reorder
  await page.getByRole('button', { name: '新增方案', exact: true }).click()
  const editor = page.getByRole('dialog', { name: '新增模板方案' })
  await editor.getByRole('button', { name: '填充推荐字段' }).click()
  await editor.getByLabel('方案名称').fill('CRUD 回归新订单方案')
  await editor.getByLabel('标准模板库短编号（选填）').fill('TM9001')
  await editor.getByRole('button', { name: '下移字段 1' }).click()
  await editor.getByRole('button', { name: '保存方案' }).click()
  await expect(editor).toBeHidden()

  const row = page.getByRole('row').filter({ hasText: 'CRUD 回归新订单方案' })
  await expect(row).toContainText('草稿')
  await expect(row).toContainText('#TM9001')

  // 3. Detail drawer + mock WeChat message preview + quick status switch
  await row.getByRole('button', { name: '详情', exact: true }).click()
  const drawer = page.getByRole('dialog', { name: /方案详情/ })
  await expect(drawer.getByRole('region', { name: '微信消息卡片预览' })).toBeVisible()
  await drawer.getByRole('button', { name: '发布方案' }).click()
  await expect(row).toContainText('已发布')
  await drawer.getByRole('button', { name: '转为草稿' }).click()
  await expect(row).toContainText('草稿')
  await page.keyboard.press('Escape')
  await expect(drawer).toBeHidden()

  // 4. Import JSON (CREATE_ONLY conflict -> UPSERT update + add second scheme)
  await page.getByRole('button', { name: '导入 JSON', exact: true }).click()
  const importDialog = page.getByRole('dialog', { name: '导入公众号模板方案 JSON' })
  const importPayload = {
    schema: 'cangshuo-wechat-template-schemes-v1',
    schemes: [
      {
        productId: 'detla',
        role: 'ADMIN',
        scenario: 'new_order',
        name: 'CRUD 导入更新后方案',
        templateHint: '更新标题',
        templateIdShort: 'TM9002',
        keywordNames: ['订单号'],
        mappingMode: 'SEMANTIC',
        fieldSuggestions: [{ label: '订单号', type: 'character_string', source: 'orderNo' }],
        fields: {},
        status: 'DRAFT'
      },
      {
        productId: 'detla',
        role: 'USER',
        scenario: 'new_order',
        name: 'CRUD 导入客户方案',
        templateHint: '客户新订单',
        templateIdShort: 'TM9003',
        keywordNames: ['订单号'],
        mappingMode: 'SEMANTIC',
        fieldSuggestions: [{ label: '订单号', type: 'character_string', source: 'orderNo' }],
        fields: {},
        status: 'DRAFT'
      }
    ]
  }
  await importDialog.getByRole('textbox', { name: '导入方案 JSON' }).fill(JSON.stringify(importPayload))
  await expect(importDialog.getByText(/已识别 2 条方案/)).toBeVisible()
  await importDialog.getByRole('button', { name: '确认导入' }).click()
  await expect(page.getByText(/已存在相同软件、角色和场景/)).toBeVisible()

  await importDialog.getByText('覆盖更新同场景').click()
  await importDialog.getByRole('button', { name: '确认导入' }).click()
  await expect(importDialog).toBeHidden()
  await expect(page.getByRole('row').filter({ hasText: 'CRUD 导入更新后方案' })).toBeVisible()
  await expect(page.getByRole('row').filter({ hasText: 'CRUD 导入客户方案' })).toBeVisible()

  // 5. Batch publish, disable & reset/delete
  const selectBatchRows = async () => {
    for (const name of ['CRUD 导入更新后方案', 'CRUD 导入客户方案']) {
      await page.getByRole('row').filter({ hasText: name }).locator('.el-checkbox').click()
    }
  }
  await selectBatchRows()
  const batchBar = page.getByRole('region', { name: '批量操作' })
  await expect(batchBar).toContainText('已选 2 项')
  await batchBar.getByRole('button', { name: '批量发布' }).click()
  await expect(page.getByRole('row').filter({ hasText: 'CRUD 导入更新后方案' })).toContainText('已发布')
  await selectBatchRows()
  await batchBar.getByRole('button', { name: '批量停用' }).click()
  await expect(page.getByRole('row').filter({ hasText: 'CRUD 导入客户方案' })).toContainText('已停用')
  await selectBatchRows()
  await batchBar.getByRole('button', { name: '批量重置 / 删除' }).click()
  const batchConfirm = page.getByRole('dialog', { name: '批量重置 / 删除' })
  await expect(batchConfirm).toContainText('恢复系统默认 2 项')
  await batchConfirm.getByRole('button', { name: '确认执行' }).click()
  await expect(page.getByRole('row').filter({ hasText: 'CRUD 导入更新后方案' })).toHaveCount(0)

  // 6. Instance overrides tab: 52838 preset + custom override + confirmDomain + effective preview + clear
  await page.getByRole('tab', { name: '实例专属方案' }).click()
  const instRow = page.getByRole('row').filter({ hasText: '模版测试实例' })
  await expect(instRow).toContainText('demo-520')
  await instRow.getByRole('button', { name: '管理专属方案' }).click()
  const instDrawer = page.getByRole('dialog', { name: /实例专属方案 · 模版测试实例/ })
  await instDrawer.getByRole('button', { name: '一键添加审批通过 (52838)' }).click()
  const presetDialog = page.getByRole('dialog', { name: /一键添加审批通过模板/ })
  await presetDialog.getByRole('button', { name: '添加到草稿' }).click()
  await expect(instDrawer.getByRole('row').filter({ hasText: '入驻审批通过' })).toHaveCount(3)

  await instDrawer.getByRole('button', { name: '保存并签发到该实例' }).click()
  const confirmDialog = page.getByRole('dialog', { name: '确认签发实例专属方案' })
  await expect(confirmDialog).toContainText('新增 3 条')
  await confirmDialog.getByRole('button', { name: '确认保存并签发' }).click()
  await expect(confirmDialog).toBeHidden()
  await instDrawer.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(instRow).toContainText('3 条 · r1')
  assert.equal(store.management.wechatTemplateSchemes('detla').filter(s => s.scenario === 'staff_approved').length, 0)

  await instRow.getByRole('button', { name: '生效预览' }).click()
  const effDialog = page.getByRole('dialog', { name: /最终生效方案/ })
  await expect(effDialog.getByRole('row').filter({ hasText: '入驻审批通过' })).toHaveCount(3)
  await expect(effDialog.getByText('实例专属').first()).toBeVisible()
  await effDialog.getByRole('button', { name: '关闭', exact: true }).click()

  // Clear overrides back to empty
  await instRow.getByRole('button', { name: '管理专属方案' }).click()
  await instDrawer.getByRole('button', { name: '清空全部' }).click()
  await page.getByRole('dialog', { name: '清空专属方案' }).getByRole('button', { name: '确认清空' }).click()
  await instDrawer.getByRole('button', { name: '保存并签发到该实例' }).click()
  await page.getByRole('dialog', { name: '确认签发实例专属方案' }).getByRole('button', { name: '确认保存并签发' }).click()
  await instDrawer.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(instRow).toContainText('继承产品方案')

  // Verify no horizontal overflow on desktop & mobile (375px)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2), false)
  await page.setViewportSize({ width: 375, height: 812 })
  await page.getByRole('tab', { name: '业务模板方案' }).click()
  await expect(page.locator('.mobile-data-card').first()).toBeVisible()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2), false)
  await page.screenshot({ path: path.join(output, 'wechat-templates-mobile.png'), fullPage: false, animations: 'disabled' })

  assert.deepEqual(pageErrors, [])
  assert.deepEqual(consoleErrors, [])
  console.log('wechat-templates CRUD E2E passed (desktop + 375px mobile)')
} finally {
  await browser?.close()
  await new Promise(resolve => server.close(resolve))
  store.close()
}
