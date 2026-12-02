import { randomUUID } from 'node:crypto'
import { fail } from './store.mjs'

// Identifiers and SQL predicates are fixed here, never supplied by the checkout request.
function schema(kind) {
  if (kind === 'online') return { table: 'online_payments', orders: 'orders', prefix: 'CS', pending: 'PENDING', writable: "status='PENDING'" }
  if (kind !== 'sms' && kind !== 'identity') throw new Error('Unknown checkout kind')
  return { table: kind + '_package_payments', orders: kind + '_package_orders', prefix: kind === 'sms' ? 'SMSPKG' : 'IDPKG', pending: 'UNPAID', writable: "status IN ('UNPAID','PREPAY')" }
}

export function merchantNumber(kind) {
  const { prefix } = schema(kind)
  return (prefix + randomUUID().replaceAll('-', '')).slice(0, 32)
}

const unpaidOrder = orders => `EXISTS (SELECT 1 FROM ${orders} WHERE id=? AND status='UNPAID' AND granted_at IS NULL)`

// Called under the stable business-order queue. No SQLite transaction spans network I/O.
export async function rotateUnpaidPayment(payments, kind, orderId, current, method, openid, config) {
  const { store } = payments
  const { table, orders, writable, pending } = schema(kind)
  await payments.closeWechatOrder(current, config)
  return store.transaction(() => {
    const next = merchantNumber(kind)
    const row = store.db.prepare(`UPDATE ${table} SET out_trade_no=?, method=?, openid=?, prepay_id=NULL, status=?, created_at=?
      WHERE id=? AND out_trade_no=? AND ${writable} AND ${unpaidOrder(orders)} RETURNING *`)
      .get(next, method, openid, pending, new Date().toISOString(), current.id, current.out_trade_no, orderId)
    if (!row) fail('订单状态已变化，请返回收款页查单', 409)
    const action = current.method !== method ? 'SWITCH_PACKAGE_PAYMENT' : kind === 'online' ? 'SWITCH_ONLINE_PAYER' : 'SWITCH_PACKAGE_PAYER'
    store.audit('system', action, orderId, { outTradeNo: next })
    return row
  })
}

export function savePrepay(store, kind, orderId, payment, prepayId) {
  const { table, orders, writable } = schema(kind)
  const status = kind === 'online' ? 'PENDING' : 'PREPAY'
  const updated = store.db.prepare(`UPDATE ${table} SET prepay_id=?, status=? WHERE id=? AND out_trade_no=? AND ${writable} AND ${unpaidOrder(orders)}`)
    .run(prepayId, status, payment.id, payment.out_trade_no, orderId)
  if (!updated.changes) fail('订单状态已变化，请返回收款页查单', 409)
}

export function validateOfficialNotification(tx, payment, config) {
  if (tx.mchid !== config.merchantId || !config.officialAppId || tx.appid !== config.officialAppId) fail('微信支付通知商户或 AppID 不匹配', 409)
  if (tx.trade_type !== 'JSAPI') fail('微信支付通知交易类型不匹配', 409)
  if (!payment.openid || tx.payer?.openid !== payment.openid) fail('微信支付通知付款人不匹配', 409)
  if (tx.amount?.currency !== 'CNY') fail('微信支付通知金额币种不匹配', 409)
}
