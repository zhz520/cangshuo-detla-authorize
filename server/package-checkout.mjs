import { randomUUID } from 'node:crypto'
import { checkoutPath, officialCheckoutScene } from './checkout-scene.mjs'
import { merchantNumber, rotateUnpaidPayment, savePrepay, validateOfficialNotification } from './payment-attempt.mjs'
import { fail } from './store.mjs'

const esc = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')

export function packageMethods(providerMethods, projectMethods, payments) {
  const provider = JSON.parse(providerMethods || '[]')
  const project = JSON.parse(projectMethods || '[]')
  const methods = ['OFFICIAL', 'NATIVE'].filter(method => provider.includes(method) && project.includes(method))
  if (methods.length) payments.ensureMethodsConfigured(payments.wechatConfig(true), methods)
  return methods
}

export function packageOfficialContext(service, token) {
  const context = service.context(token)
  if (context.summary.status !== 'UNPAID') fail('套餐已付款或不可支付，请返回收款页查单', 409)
  if (!context.summary.methods.includes('OFFICIAL')) fail('当前套餐未启用公众号支付', 503)
  return context
}

export function validatePackageNotification(transaction, payment, config) {
  if (payment.method === 'OFFICIAL') validateOfficialNotification(transaction, payment, config)
  else {
    const appId = config.appId || config.officialAppId
    if (transaction.mchid !== config.merchantId || !appId || transaction.appid !== appId) fail('微信支付通知商户或 AppID 不匹配', 409)
    if (transaction.trade_type && transaction.trade_type !== 'NATIVE') fail('微信支付通知交易类型不匹配', 409)
  }
  if (transaction.amount?.total !== payment.order_amount || payment.amount_cents !== payment.order_amount ||
      (transaction.amount?.currency && transaction.amount.currency !== 'CNY')) fail('微信支付通知金额不匹配', 409)
}

export async function prepayPackage(service, token, kind, label, method, openid = null) {
  const { payments, store } = service
  const orderId = service.summary(token).orderId
  return payments.oncePerPrepay(kind + ':' + orderId, async () => {
    const { summary, row, payment: existing } = service.context(token)
    if (summary.status === 'GRANTED' && method === 'NATIVE') return null
    if (summary.status !== 'UNPAID' || (existing && !['UNPAID','PREPAY'].includes(existing.status))) fail('套餐已付款或不可支付，请返回收款页查单', 409)
    if (!summary.methods.includes(method)) fail('当前套餐未启用该支付方式', 503)
    const config = payments.wechatConfig(true)
    const table = kind === 'sms' ? 'sms_package_payments' : 'identity_package_payments'
    let payment = existing
    if (!payment) {
      payment = store.db.prepare(`INSERT INTO ${table}(id,package_order_id,out_trade_no,method,openid,amount_cents,status,created_at)
        VALUES (?,?,?,?,?,?,'UNPAID',?) RETURNING *`).get(randomUUID(), orderId, merchantNumber(kind), method, openid, row.amount_cents, new Date().toISOString())
    } else if (payment.method !== method || (method === 'OFFICIAL' && payment.openid !== openid)) {
      payment = await rotateUnpaidPayment(payments, kind, orderId, payment, method, openid, config)
    }
    const official = method === 'OFFICIAL'
    const params = id => official ? payments.jsapiParams(config.officialAppId, id, config.privateKey) : { method, codeUrl: id }
    if (payment.prepay_id && (official || Date.now() - Date.parse(payment.created_at) < 2 * 3600000)) return params(payment.prepay_id)
    const data = await payments.wechatRequest('POST', official ? '/v3/pay/transactions/jsapi' : '/v3/pay/transactions/native', {
      appid: official ? config.officialAppId : (config.appId || config.officialAppId),
      mchid: config.merchantId,
      description: (label + ' · ' + summary.packageName).slice(0, 120),
      out_trade_no: payment.out_trade_no,
      notify_url: config.notifyUrl,
      amount: { total: payment.amount_cents, currency: 'CNY' },
      ...(official ? { payer: { openid } } : {})
    })
    const id = official ? data.prepay_id : data.code_url
    if (!id) fail('微信支付未返回预支付凭据', 502)
    savePrepay(store, kind, orderId, payment, id)
    return params(id)
  })
}

export async function renderPackageCheckout(service, token, request, baseUrl, kind) {
  const payments = service.payments
  let context
  try { context = service.context(token) } catch (error) { return payments.renderMessage(error.message || '套餐支付链接无效') }
  const { summary, payment } = context
  const isBalance = Number(summary.creditCents) > 0
  const title = isBalance ? (kind === 'sms' ? '短信余额充值' : '实名余额充值') : (kind === 'sms' ? '短信套餐收款' : '实名核验套餐收款')
  const granted = summary.status === 'GRANTED'
  const scene = officialCheckoutScene(token, kind, request, summary.status)
  const scanQr = value => payments.qr.toString(value, { type: 'svg', margin: 4, width: 280, color: { dark: '#111827', light: '#ffffff' } })
  let paymentBox = '', autoPay = ''
  if (!granted) {
    if (summary.status === 'PAID' || scene.awaitingConfirmation) {
      paymentBox = '<p>正在确认支付结果，请勿重复付款。</p>'
    } else {
      if (!summary.paymentReady) return payments.renderMessage('授权中心尚未启用可用于套餐购买的微信支付方式')
      if (payment && !summary.methods.includes(payment.method) && !summary.methods.length) {
        return payments.renderMessage('该套餐暂未启用可用的微信支付方式')
      }
      try {
        if (summary.methods.includes('OFFICIAL')) {
          paymentBox = scene.mobileWechat ? scene.payMarkup : `<div class="scan">${await scanQr(new URL(checkoutPath(token, kind), payments.wechatConfig(true).origin || baseUrl).href)}${scene.payMarkup}</div>`
          autoPay = scene.autoPayScript
        } else {
          const native = await service.prepay(token)
          if (!native?.codeUrl) return payments.renderMessage('正在确认套餐支付状态，请刷新收款页')
          paymentBox = `<div class="scan">${await scanQr(native.codeUrl)}<p>使用手机微信扫一扫完成支付</p></div>`
        }
      } catch (error) { return payments.renderMessage(error.message || '微信支付暂不可用') }
    }
  }
  const count = isBalance ? '¥' + (summary.creditCents / 100).toFixed(2) : (kind === 'sms' ? summary.messageCount + ' 条' : summary.verificationCount + ' 次')
  const statusUrl = '/api/checkout/' + kind + '-package/' + encodeURIComponent(token)
  const script = granted ? '' : `<script>${autoPay}const poll=async()=>{try{const r=await fetch(${JSON.stringify(statusUrl)},{cache:'no-store'});if(r.status===404||r.status===410){document.querySelector('.message').textContent='支付链接已失效，请返回后台查询套餐状态。';return}if(r.ok&&(await r.json()).status==='GRANTED'){location.replace(${JSON.stringify(checkoutPath(token, kind) + '?paid=1')});return}}catch{}setTimeout(poll,3000)};setTimeout(poll,3000);</script>`
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>${payments.css()}</style></head><body><main data-motion-enter><h1>${granted ? (isBalance ? '支付成功，余额已到账' : '支付成功，套餐已发放') : title}</h1><section class="order"><div><span>${isBalance ? '充值项' : '套餐'}</span><strong>${esc(summary.packageName)}</strong></div><div><span>客户</span><strong>${esc(summary.customerName)} · ${esc(summary.projectName)}</strong></div><div><span>支付金额</span><strong class="price">¥${(summary.amountCents / 100).toFixed(2)}</strong></div><div><span>${isBalance ? '到账金额' : '套餐额度'}</span><strong>${esc(count)}</strong></div></section><section class="pay-box">${paymentBox}</section><p class="message">${granted ? '请返回客户后台刷新服务页面。' : (isBalance ? '支付确认后，余额自动入账。' : '支付确认后，套餐自动发放。')}</p></main>${script}</body></html>`
}
