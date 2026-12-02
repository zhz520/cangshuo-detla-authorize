import assert from 'node:assert/strict'
import { createCipheriv, randomBytes } from 'node:crypto'
import { fixture, signedWechatBody } from './payment-fixture.mjs'
import { PaymentService } from '../../server/payments.mjs'
import { SmsService } from '../../server/sms.mjs'
import { createAuthorityServer } from '../../server/http.mjs'

const origin = 'https://auth.example.com'

export async function payerFixture(t, kind) {
  const f = fixture()
  t.after(() => f.cleanup())
  const { store } = f
  const sms = new SmsService(store, { masterKey: Buffer.alloc(32, 4).toString('base64') })
  const events = []
  const hooks = {}
  const signed = (data, status) => {
    const raw = data === null ? '' : JSON.stringify(data)
    return new Response(raw || null, { status, headers: signedWechatBody(raw, f.wechat.privateKey) })
  }
  const payments = new PaymentService(store, { fetcher: async (url, options) => {
    const u = new URL(url)
    if (u.hostname === 'api.weixin.qq.com') return Response.json({ openid: u.searchParams.get('code') })
    assert.equal(u.origin, 'https://api.mch.weixin.qq.com')
    assert.equal(options.method, 'POST')
    const body = JSON.parse(options.body)
    if (u.pathname.endsWith('/close')) {
      const number = u.pathname.split('/').at(-2)
      events.push(['close', number]); assert.equal(body.mchid, '1900000109')
      await hooks.close?.()
      return hooks.error ? signed({ code: hooks.error }, 400) : signed(null, 204)
    }
    assert.equal(u.pathname, '/v3/pay/transactions/jsapi')
    events.push(['prepay', body.out_trade_no, body.payer.openid])
    await hooks.prepay?.(body)
    return signed({ prepay_id: 'wx-' + body.out_trade_no }, 200)
  } })
  const server = createAuthorityServer(store, { payments, sms })
  const online = kind === 'online'
  const service = online ? payments : kind === 'sms' ? payments.smsPackagePayments : payments.identityPackagePayments
  let url, orderId
  if (online) {
    const checkout = await payments.createCheckout({ license: store.management.identity(f.instance, 'owner'), version: '1.5.10', moduleId: 'advanced_income_reports' }, origin)
    url = JSON.parse(Buffer.from(checkout.checkout.payload, 'base64url')).checkoutUrl; orderId = checkout.orderId
  } else {
    const data = { code: 'switch-' + kind, name: '套餐测试', priceCents: 123, validityDays: 30, scopeType: 'GLOBAL', status: 'ACTIVE' }
    const product = kind === 'sms' ? sms.savePackage({ ...data, messageCount: 5 }, 'owner') : service.packages.savePackage({ ...data, verificationCount: 3 }, 'owner')
    const checkout = await service.createCheckout(f.instance, product.id, origin)
    url = checkout.checkoutUrl; orderId = checkout.orderId
  }
  const token = new URL(url).pathname.split('/').at(-1)
  const tables = online ? ['online_payments','order_id','orders','licenses','order_id'] :
    [kind + '_package_payments','package_order_id',kind + '_package_orders',kind + '_package_balances','source_order_id']
  const [table, fk, orders, grants, source] = tables
  const read = () => store.db.prepare(`SELECT * FROM ${table} WHERE ${fk}=?`).get(orderId)
  const count = () => store.db.prepare(`SELECT COUNT(*) AS n FROM ${grants} WHERE ${source}=?`).get(orderId).n
  const audit = () => store.db.prepare("SELECT detail FROM audit WHERE target=? AND action=?").all(orderId, online ? 'SWITCH_ONLINE_PAYER' : 'SWITCH_PACKAGE_PAYER')
  const open = payer => payments.oauthCallback(token, payer, online ? '' : kind)
  const notify = async (row, changes = {}) => {
    const tx = { appid: 'wx-official-test', mchid: '1900000109', trade_type: 'JSAPI', trade_state: 'SUCCESS', transaction_id: 'wx-test-tx',
      payer: { openid: row.openid }, amount: { total: row.amount_cents, currency: 'CNY' }, out_trade_no: row.out_trade_no, ...changes }
    const nonce = randomBytes(6).toString('hex'), cipher = createCipheriv('aes-256-gcm', Buffer.from(payments.wechatConfig(true).apiV3Key), Buffer.from(nonce))
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(tx)), cipher.final(), cipher.getAuthTag()]).toString('base64')
    const body = JSON.stringify({ event_type: 'TRANSACTION.SUCCESS', resource: { algorithm: 'AEAD_AES_256_GCM', nonce, ciphertext } })
    return payments.notification(signedWechatBody(body, f.wechat.privateKey), body)
  }
  return { server, token, url, open, read, events, hooks, audit, notify, count, store, table, orders, orderId }
}
