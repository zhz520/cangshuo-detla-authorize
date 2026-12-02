import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { expect } from 'playwright/test'
import { payerFixture } from './helpers/payer-fixture.mjs'

// Only the external OAuth account and native payment sheet are simulated.
const browser = await chromium.launch({ headless: true, executablePath: process.env.E2E_CHROMIUM_EXECUTABLE })
try {
  for (const kind of ['sms','identity','online']) {
    const cleanups = []
    const f = await payerFixture({ after: fn => cleanups.push(fn) }, kind)
    await new Promise(r => f.server.listen(0, '127.0.0.1', r))
    const origin = 'http://127.0.0.1:' + f.server.address().port
    const checkout = origin + new URL(f.url).pathname
    try {
      const pages = []
      for (const account of ['A','B']) {
        const ctx = await browser.newContext({ userAgent: 'Mozilla/5.0 (iPhone) Mobile MicroMessenger/8.0' })
        cleanups.push(() => ctx.close())
        await ctx.addInitScript(() => {
          window.sheet = []
          window.WeixinJSBridge = { invoke(method, params, done) {
            window.sheet.push([method, params.package]); done({ err_msg:'get_brand_wcpay_request:cancel' })
          } }
        })
        await ctx.route('**/api/pay/wx/oauth?*', async route => {
          const response = await route.fetch({ maxRedirects: 0 })
          assert.equal(response.status(), 302)
          const oauth = new URL(response.headers().location)
          assert.equal(oauth.origin, 'https://open.weixin.qq.com')
          const dest = new URL(oauth.searchParams.get('redirect_uri')); dest.searchParams.set('state', oauth.searchParams.get('state')); dest.searchParams.set('code', account)
          await route.fulfill({ contentType:'text/html; charset=utf-8', body:'<a href="' + origin + dest.pathname + dest.search.replaceAll('&','&amp;') + '">确认授权</a>' })
        })
        const page = await ctx.newPage(); pages.push(page)
        await page.goto(checkout); await page.getByText('确认授权').click()
        await expect(page.getByRole('status')).toHaveText('已取消，可重新发起支付')
        const row = f.read(); assert.equal(row.openid,account)
        assert.deepEqual(await page.evaluate(() => window.sheet[0]), ['getBrandWCPayRequest','prepay_id=' + row.prepay_id])
        await page.getByRole('button',{ name:'重新发起支付' }).click()
        await page.goBack(); await page.getByText('确认授权').click()
        await page.reload(); await expect(page.getByRole('status')).toHaveText('已取消，可重新发起支付')
        assert.equal(f.read().out_trade_no,row.out_trade_no)
      }
      assert.deepEqual(f.events.map(e => e[0]), ['prepay','close','prepay'])
      f.store.db.prepare(`UPDATE ${kind === 'online' ? 'checkout_sessions' : kind + '_package_checkout_sessions'} SET expires_at=0`).run()
      const resp = await pages[1].reload(); assert.equal(resp.status(),410)
      await expect(pages[1].getByText(/支付链接已过期/)).toBeVisible()
      assert.equal(f.events.length,3)
      console.log(kind + ': A/B OAuth, bridge parameters, cancel/retry, back, reload, expiry PASS')
    } finally {
      await new Promise(r => f.server.close(r))
      for (const fn of cleanups.reverse()) await fn()
    }
  }
} finally { await browser.close() }
