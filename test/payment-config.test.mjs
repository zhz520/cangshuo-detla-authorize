import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'

const read = path => readFile(new URL(path, import.meta.url), 'utf8')

test('payment configuration explains official checkout without conflating project switches', async () => {
  const ops = await read('../src/Operations.vue')
  const payments = await read('../src/PaymentSettings.vue')
  assert.match(ops, /PaymentSettings/)
  assert.doesNotMatch(ops, /paymentForms|uploadPaymentKey|payment-card/)
  assert.match(payments, /支付方式彼此独立/)
  assert.match(payments, /手机微信直接支付，其他浏览器显示二维码/)
  assert.match(payments, /项目支付接入/)
  assert.match(payments, /uploadPaymentKey/)
  assert.match(payments, /上传文件/)
  assert.doesNotMatch(payments, /公众号支付（OFFICIAL）用于微信内置浏览器/)
})

test('payment fields stay focused on the selected methods', async () => {
  const {visibleConfigFields} = await import('../src/payment-methods.js')
  const provider = {
    config_schema: [
      {key: 'merchantId', required: true},
      {key: 'appId', requiredFor: ['H5', 'JSAPI', 'NATIVE', 'APP']},
      {key: 'officialAppId', requiredFor: ['OFFICIAL']},
      {key: 'h5AppName', requiredFor: ['H5']}
    ]
  }
  assert.deepEqual(visibleConfigFields(provider, ['OFFICIAL']).map(field => field.key), ['merchantId', 'officialAppId'])
  assert.deepEqual(visibleConfigFields(provider, ['H5']).map(field => field.key), ['merchantId', 'appId', 'h5AppName'])
  assert.deepEqual(visibleConfigFields(provider, []).map(field => field.key), ['merchantId'])
})

test('WeChat fields are required only by the methods that use them', async () => {
  const server = await read('../server/management.mjs')
  assert.match(server, /requiredFor:\['H5','JSAPI','NATIVE','APP'\]/)
  assert.match(server, /requiredFor:\['OFFICIAL'\]/)
  assert.match(server, /uploadPaymentKey/)
})

test('payment settings own the upload component and styles outside the startup bundle', async () => {
  const [entry, settings] = await Promise.all([read('../src/authority-ui.js'),read('../src/PaymentSettings.vue')])
  assert.doesNotMatch(entry, /ElUpload|components\/upload\//)
  assert.match(settings, /import ElUpload from 'element-plus\/es\/components\/upload\/index.mjs'/)
  assert.match(settings, /import 'element-plus\/es\/components\/upload\/style\/css.mjs'/)
  assert.match(settings, /<el-upload\b/)
})
