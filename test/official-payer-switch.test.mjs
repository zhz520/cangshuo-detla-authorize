import test from 'node:test'
import assert from 'node:assert/strict'
import { payerFixture as setup } from './helpers/payer-fixture.mjs'

for (const kind of ['sms','identity','online']) {
  test(kind + ': A/D — serialize different payers; grant only for current signed notification', async t => {
    const x = await setup(t, kind)
    const [a,b,bAgain] = await Promise.all([x.open('A'), x.open('B'), x.open('B')])
    const row = x.read(), [[,oldNo]] = x.events
    assert.notEqual(oldNo, row.out_trade_no)
    assert.deepEqual(x.events, [['prepay',oldNo,'A'],['close',oldNo],['prepay',row.out_trade_no,'B']])
    assert.ok(a.includes('prepay_id=wx-' + oldNo))
    for (const page of [b,bAgain]) { assert.match(page, /getBrandWCPayRequest/); assert.ok(page.includes('prepay_id=' + row.prepay_id)) }
    assert.equal(row.openid, 'B'); assert.ok(row.out_trade_no.length <= 32)
    assert.deepEqual(x.audit().map(r => JSON.parse(r.detail)), [{ outTradeNo: row.out_trade_no }])
    await assert.rejects(x.notify(row, { out_trade_no: oldNo, payer: { openid: 'A' } }), /不存在/)
    for (const invalid of [{ payer: { openid:'A' } }, { appid:'wrong' }, { mchid:'wrong' }, { trade_type:'NATIVE' },
      { amount:{ total: row.amount_cents + 1, currency:'CNY' } }, { amount:{ total: row.amount_cents, currency:'USD' } }, { amount:{ total: row.amount_cents } }]) {
      await assert.rejects(x.notify(row, invalid), /不匹配/)
    }
    assert.equal(x.count(), 0)
    assert.equal((await x.notify(row)).paid, true)
    assert.equal((await x.notify(row)).idempotent, true)
    await assert.rejects(x.notify(row, { payer:{ openid:'A' } }), /付款人/)
    assert.equal(x.count(), 1)
  })

  test(kind + ': B — local PAID on either side excludes rotation', async t => {
    const x = await setup(t, kind)
    await x.open('A'); const before = x.read()
    x.store.db.prepare(`UPDATE ${x.table} SET status='PAID' WHERE id=?`).run(before.id)
    const paid = x.read()
    await assert.rejects(x.open('B'), /已付款/)
    assert.deepEqual(x.read(), paid)
    x.store.db.prepare(`UPDATE ${x.table} SET status=? WHERE id=?`).run(before.status, before.id)
    x.store.db.prepare(`UPDATE ${x.orders} SET status='PAID' WHERE id=?`).run(x.orderId)
    await assert.rejects(x.open('B'), /已付款/)
    assert.deepEqual(x.read(), before)
    assert.equal(x.events.length, 1); assert.equal(x.audit().length, 0)
  })

  test(kind + ': C — remote paid or uncertain close leaves original attempt untouched', async t => {
    const x = await setup(t, kind)
    await x.open('A'); const before = x.read()
    for (const code of ['ORDERPAID','ORDER_PAID','SYSTEM_ERROR']) {
      x.hooks.error = code
      await assert.rejects(x.open('B'), /已付款|未确认关闭/)
      assert.deepEqual(x.read(), before)
    }
    assert.equal(x.events.filter(e => e[0] === 'prepay').length, 1); assert.equal(x.audit().length, 0)
    x.hooks.error = null
    x.hooks.close = () => x.notify(before)
    await assert.rejects(x.open('B'), /状态已变化/)
    assert.equal(x.read().out_trade_no, before.out_trade_no)
    assert.equal(x.count(), 1); assert.equal(x.audit().length, 0)
  })

  test(kind + ': lost prepay response still requires closing old number; retry reuses new number', async t => {
    const x = await setup(t, kind)
    x.hooks.prepay = () => { throw new Error('response timeout') }
    await assert.rejects(x.open('A'), /timeout/)
    const a = x.read(); assert.equal(a.prepay_id, null)
    await assert.rejects(x.open('B'), /timeout/)
    const b = x.read(); assert.equal(b.prepay_id, null); assert.equal(b.openid,'B')
    assert.notEqual(a.out_trade_no, b.out_trade_no)
    delete x.hooks.prepay
    await x.open('B')
    assert.deepEqual(x.events, [['prepay',a.out_trade_no,'A'],['close',a.out_trade_no],['prepay',b.out_trade_no,'B'],['prepay',b.out_trade_no,'B']])
  })
}
