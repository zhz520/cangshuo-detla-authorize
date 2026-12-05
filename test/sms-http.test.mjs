import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createHmac, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { AuthorityStore } from '../server/store.mjs'
import { SmsService } from '../server/sms.mjs'
import { createAuthorityServer } from '../server/http.mjs'

const masterKey = randomBytes(32).toString('base64')
const receiptKey = randomBytes(32)
const sha256 = value => createHash('sha256').update(String(value)).digest('hex')

function setup() {
  const { privateKey } = generateKeyPairSync('ed25519', { privateKeyEncoding: { type: 'pkcs8', format: 'pem' } })
  const store = new AuthorityStore({ database: ':memory:', privateKey, ownerUsername: 'owner', ownerPassword: 'Only-a-test-password-2026' })
  store.createCustomer({ id: 'sms-http-customer', name: '短信接口客户' }, 'owner')
  const project = store.management.saveProject(null, { customerId: 'sms-http-customer', productId: 'detla', name: '短信接口项目', maintenanceUntil: '2028-12-01T00:00:00Z' }, 'owner').id
  const instance = randomUUID()
  store.createInstance({ id: instance, customerId: 'sms-http-customer', projectId: project, name: '短信接口实例', domains: ['sms-http.example.com'] }, 'owner')
  const provider = {
    calls: 0,
    send: async () => { provider.calls++; return { accepted: true, bizId: 'biz-http', requestId: 'req-http' } },
    queryDelivery: async () => 'DELIVERED'
  }
  const sms = new SmsService(store, { provider, masterKey, receiptKey: receiptKey.toString('base64'), phoneHashKey: 'sms-http-phone-key', defaultMode: 'METERED', defaultPriceCents: 5 })
  sms.saveSettings({ enabled: true, accessKeyId: 'test', accessKeySecret: 'test-secret', defaultSignName: '测试签名' }, 'owner')
  sms.saveTemplate({ templateKey: 'otp_login', name: '登录验证码', scene: 'LOGIN', providerTemplateCode: 'SMS_HTTP', variables: [{ key: 'code', required: true, maxLength: 6 }], status: 'ACTIVE' }, 'owner')
  sms.saveAccount(project, { billingMode: 'METERED', unitPriceCents: 5, dailyLimit: 0, monthlyLimit: 0, lowBalanceCents: 0, enabled: true }, 'owner')
  sms.credit(project, 100, 'http-test-credit', 'owner')
  const credential = sms.rotateCredential(instance, 'owner')
  return { store, project, instance, sms, credential, provider }
}

async function login(base) {
  const response = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'owner', password: 'Only-a-test-password-2026' })
  })
  assert.equal(response.status, 200)
  const value = await response.json()
  return { cookie: response.headers.get('set-cookie').split(';')[0], csrf: value.csrf }
}

function signedHeaders(instance, secret, method, path, raw, nonce = 'nonce-http-test-1', key = '') {
  const timestamp = String(Date.now())
  const message = [method, path, timestamp, nonce, key, sha256(raw)].join(String.fromCharCode(10))
  return {
    'content-type': 'application/json',
    'x-sms-instance': instance,
    'x-sms-timestamp': timestamp,
    'x-sms-nonce': nonce,
    'x-sms-signature': createHmac('sha256', secret).update(message).digest('hex')
  }
}

test('SMS admin and signed client routes are wired without an authenticated browser session on send', async () => {
  const fixture = setup()
  const server = createAuthorityServer(fixture.store, { sms: fixture.sms })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  try {
    const session = await login(base)
    const settingsResponse = await fetch(base + '/api/sms/settings', { headers: { cookie: session.cookie } })
    assert.equal(settingsResponse.status, 200)
    assert.equal((await settingsResponse.json()).enabled, true)

    const body = { instanceId: fixture.instance, templateKey: 'otp_login', phone: '13800138000', variables: { code: '123456' }, clientVersion: '1.16.5' }
    const raw = JSON.stringify(body)
    const sendResponse = await fetch(base + '/api/sms/v1/send', {
      method: 'POST', headers: { ...signedHeaders(fixture.instance, fixture.credential.secret, 'POST', '/api/sms/v1/send', raw, 'nonce-http-test-1', 'sms-key-http-1'), 'idempotency-key': 'sms-key-http-1' },
      body: raw
    })
    assert.equal(sendResponse.status, 200)
    const result = await sendResponse.json()
    assert.equal(result.status, 'ACCEPTED')
    assert.equal(result.billing.chargedCents, 0)
    const report = JSON.stringify({ reports: [{ out_id: result.requestId, biz_id: 'biz-http', success: true }] })
    const timestamp = String(Date.now())
    const reportPath = base + '/api/sms/receipts/aliyun'
    assert.equal((await fetch(reportPath, { method: 'POST', headers: { 'content-type': 'application/json' }, body: report })).status, 401)
    const reportHeaders = { 'content-type': 'application/json', 'x-sms-receipt-timestamp': timestamp,
      'x-sms-receipt-signature': createHmac('sha256', receiptKey).update(timestamp + '\n' + report).digest('hex') }
    assert.equal((await (await fetch(reportPath, { method: 'POST', headers: reportHeaders, body: report })).json()).processed, 1)
    assert.equal((await (await fetch(reportPath, { method: 'POST', headers: reportHeaders, body: report })).json()).processed, 0)

    const accountPath = '/api/sms/v1/account'
    const accountResponse = await fetch(base + accountPath, { headers: signedHeaders(fixture.instance, fixture.credential.secret, 'GET', accountPath, '', 'nonce-http-test-2') })
    assert.equal(accountResponse.status, 200)
    assert.equal((await accountResponse.json()).balanceCents, 95)

    const replayResponse = await fetch(base + '/api/sms/v1/send', {
      method: 'POST', headers: { ...signedHeaders(fixture.instance, fixture.credential.secret, 'POST', '/api/sms/v1/send', raw, 'nonce-http-test-3', 'sms-key-http-1'), 'idempotency-key': 'sms-key-http-1' },
      body: raw
    })
    assert.equal(replayResponse.status, 200)
    assert.equal(fixture.provider.calls, 1)
  } finally {
    await new Promise(resolve => server.close(resolve))
    fixture.store.close()
  }
})


test('SMS send returns explicit 4xx for missing or low client version before billing or provider call', async () => {
  const fixture = setup()
  fixture.sms.saveTemplate({
    templateKey: 'otp_login', name: '登录验证码', scene: 'LOGIN', providerTemplateCode: 'SMS_HTTP',
    variables: [{ key: 'code', required: true, maxLength: 6 }], status: 'ACTIVE', minClientVersion: '1.17.0'
  }, 'owner')
  const server = createAuthorityServer(fixture.store, { sms: fixture.sms })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  const send = async (body, nonce, key) => {
    const raw = JSON.stringify(body)
    const response = await fetch(base + '/api/sms/v1/send', {
      method: 'POST',
      headers: { ...signedHeaders(fixture.instance, fixture.credential.secret, 'POST', '/api/sms/v1/send', raw, nonce, key), 'idempotency-key': key },
      body: raw
    })
    return { response, value: await response.json() }
  }
  const body = { instanceId: fixture.instance, templateKey: 'otp_login', phone: '13800138000', variables: { code: '123456' } }
  try {
    const low = await send({ ...body, clientVersion: '1.16.5' }, 'nonce-version-low', 'sms-version-http-low')
    assert.equal(low.response.status, 409)
    assert.equal(low.value.errorCode, 'SMS_CLIENT_VERSION_TOO_LOW')
    assert.match(low.value.message, /1\.17\.0/)

    const missing = await send(body, 'nonce-version-missing', 'sms-version-http-missing')
    assert.equal(missing.response.status, 400)
    assert.equal(missing.value.errorCode, 'SMS_CLIENT_VERSION_REQUIRED')

    assert.equal(fixture.provider.calls, 0)
    assert.equal(fixture.sms.accountDetail(fixture.project).reserved_cents, 0)
    assert.equal(fixture.sms.accountDetail(fixture.project).balance_cents, 100)
    assert.equal(fixture.store.db.prepare('SELECT COUNT(*) AS count FROM sms_requests').get().count, 0)

    const accepted = await send({ ...body, clientVersion: '1.17.0' }, 'nonce-version-ok', 'sms-version-http-ok')
    assert.equal(accepted.response.status, 200)
    assert.equal(accepted.value.status, 'ACCEPTED')
    assert.equal(fixture.provider.calls, 1)

    const replay = await send({ ...body, clientVersion: '1.17.0' }, 'nonce-version-replay', 'sms-version-http-ok')
    assert.equal(replay.response.status, 200)
    assert.equal(replay.value.requestId, accepted.value.requestId)
    assert.equal(fixture.provider.calls, 1)
    assert.equal(fixture.store.db.prepare('SELECT COUNT(*) AS count FROM sms_requests').get().count, 1)
  } finally {
    await new Promise(resolve => server.close(resolve))
    fixture.store.close()
  }
})


test('SMS reconciliation is operator-only, CSRF protected, and settles a verified failure without a new send', async () => {
  const fixture=setup()
  const server=createAuthorityServer(fixture.store,{sms:fixture.sms})
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const base='http://127.0.0.1:'+server.address().port
  try {
    const row=await fixture.sms.send(fixture.instance,{templateKey:'otp_login',phone:'13800138000',variables:{code:'123456'},clientVersion:'1.16.5'},'receipt-http-check')
    fixture.provider.queryDelivery=async ()=> 'FAILED'
    const url=base+'/api/sms/requests/'+row.requestId+'/reconcile'
    const request=headers=>fetch(url,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify({phone:'13800138000'})})
    assert.equal((await request({})).status,401)
    const session=await login(base)
    assert.equal((await request({cookie:session.cookie})).status,403)
    const response=await request({cookie:session.cookie,'x-csrf-token':session.csrf})
    assert.equal(response.status,200)
    const result=await response.json()
    assert.equal(result.status,'FAILED')
    assert.equal(result.billing.status,'RELEASED')
    assert.equal(result.billing.chargedCents,0)
    assert.equal(fixture.provider.calls,1)
    assert.equal(fixture.sms.accountDetail(fixture.project).reserved_cents,0)
    assert.equal(fixture.sms.accountDetail(fixture.project).balance_cents,100)
  } finally {
    await new Promise(resolve=>server.close(resolve))
    fixture.store.close()
  }
})

test('Aliyun HTTP receipt push is token protected, verified against QuerySendDetails, and idempotent', async () => {
  const fixture = setup()
  const server = createAuthorityServer(fixture.store, { sms: fixture.sms })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  try {
    const row = await fixture.sms.send(fixture.instance, { templateKey: 'otp_login', phone: '13800138000', variables: { code: '123456' }, clientVersion: '1.16.5' }, 'receipt-http-push')
    const payload = JSON.stringify([{
      phone_number: '13800138000', send_time: String(Date.now()), biz_id: 'biz-http',
      out_id: row.requestId, success: true, err_code: 'DELIVERED'
    }])
    const url = base + '/api/sms/receipts/aliyun/http?token=' + encodeURIComponent(fixture.sms.httpReceiptToken())
    const post = token => fetch(token ? url : base + '/api/sms/receipts/aliyun/http', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: payload
    })
    assert.equal((await post(false)).status, 401)
    const accepted = await post(true)
    assert.equal(accepted.status, 200)
    assert.deepEqual(await accepted.json(), { code: 0, msg: '成功' })
    for (let i = 0; i < 50; i++) {
      const current = fixture.store.db.prepare('SELECT status FROM sms_requests WHERE id=?').get(row.requestId)
      if (current.status === 'DELIVERED') break
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    assert.equal(fixture.store.db.prepare('SELECT status,billing_status FROM sms_requests WHERE id=?').get(row.requestId).status, 'DELIVERED')
    assert.equal(fixture.sms.accountDetail(fixture.project).balance_cents, 95)
    assert.equal((await post(true)).status, 200)
    await new Promise(resolve => setTimeout(resolve, 30))
    assert.equal(fixture.sms.accountDetail(fixture.project).balance_cents, 95)
    assert.equal(fixture.store.db.prepare("SELECT COUNT(*) AS count FROM sms_ledger WHERE type='CHARGE'").get().count, 1)
  } finally {
    await new Promise(resolve => server.close(resolve))
    fixture.store.close()
  }
})

function signedPost(base, path, body, instance, secret, key = '', nonce = randomUUID()) {
  const raw = JSON.stringify(body)
  const headers = signedHeaders(instance, secret, 'POST', path, raw, nonce, key)
  if (key) headers['idempotency-key'] = key
  return fetch(base + path, { method: 'POST', headers, body: raw })
}

test('signed records are read-only, bounded, and private even between sibling instances', async () => {
  const { store, sms, project, instance, credential, provider } = setup()
  const server = createAuthorityServer(store, { sms })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  const path = '/api/sms/v1/records'
  const sibling = randomUUID()
  const records = (body = {}, nonce) => signedPost(base, path, body, instance, credential.secret, '', nonce)
  try {
    store.createInstance({ id: sibling, customerId: 'sms-http-customer', projectId: project, name: 'sibling', domains: ['sibling.example.test'] }, 'owner')
    const other = sms.rotateCredential(sibling)
    assert.deepEqual(await (await records()).json(), { records: [] })
    const input = { templateKey: 'otp_login', phone: '138' + '0000' + '0123', variables: { code: '123456' }, clientVersion: '1.17.0' }
    const sent = await sms.send(instance, input, 'records-first')
    await sms.send(sibling, { ...input, phone: '139' + '0000' + '0456' }, 'records-sibling')
    sms.applyReceipts([{ out_id: sent.requestId, biz_id: 'biz-http', success: true }])
    const original = store.db.prepare('SELECT * FROM sms_requests WHERE id=?').get(sent.requestId)
    const expected = { createdAt: original.created_at, completedAt: original.completed_at, scene: 'LOGIN', phoneMasked: '138****0123',
      status: 'DELIVERED', billingStatus: 'CHARGED', chargedCents: 5 }
    const nonce = randomUUID()
    const response = await records({ instanceId: instance }, nonce)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await response.json(), { records: [expected] })
    assert.equal((await records({ instanceId: instance }, nonce)).status, 401)
    assert.equal((await records({ instanceId: sibling })).status, 403)
    assert.equal((await signedPost(base, path, {}, sibling, credential.secret)).status, 401)
    const own = await (await signedPost(base, path, {}, sibling, other.secret)).json()
    assert.equal(own.records.length, 1)
    assert.equal(own.records[0].phoneMasked, '139****0456')
    assert.equal(own.records[0].status, 'ACCEPTED')
    assert.equal(own.records[0].completedAt, null)
    assert.equal(own.records[0].chargedCents, 0)
    for (const body of [{ limit: 0 }, { limit: 51 }, { limit: null }, { limit: '1' }, { limit: 1.5 }, { page: 1 }, { projectId: project }])
      assert.equal((await records(body)).status, 400)
    assert.equal((await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401)
    assert.equal((await fetch(base + path, { headers: signedHeaders(instance, credential.secret, 'GET', path, '', randomUUID()) })).status, 404)
    // Non-conforming legacy text must never be reflected, even in an allowed column.
    store.db.prepare('UPDATE sms_requests SET phone_masked=?,scene=?,error_code=?,status=?,billing_status=? WHERE id=?')
      .run(input.phone, sent.requestId, sent.providerMessageId, 'internal-state', 'internal-billing', sent.requestId)
    assert.deepEqual((await (await records()).json()).records, [{ ...expected, phoneMasked: '****', scene: 'GENERAL', status: 'UNKNOWN', billingStatus: 'UNKNOWN', chargedCents: 0 }])
    // Create a synthetic history without sending more messages; check exact slice and ordering.
    const add = store.db.prepare('INSERT INTO sms_requests(id,instance_id,project_id,request_key,template_id,scene,phone_hash,phone_masked,variables_digest,billing_mode,billing_status,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    for (let i = 0; i < 55; ++i) {
      const at = new Date(Date.parse(original.created_at) + 1000 * (i + 1)).toISOString()
      add.run(randomUUID(), instance, project, 'history-' + i, original.template_id, 'LOGIN', '', '138****0123', '', 'FREE', 'FREE', 'DELIVERED', at, at)
    }
    const latest = (await (await records({ limit: 50 })).json()).records
    assert.equal(latest.length, 50)
    assert.equal(latest[0].createdAt, new Date(Date.parse(original.created_at) + 55000).toISOString())
    assert.deepEqual((await (await records()).json()).records, latest.slice(0, 20))
    assert.deepEqual((await (await records({ limit: 1 })).json()).records, latest.slice(0, 1))
    assert.equal(provider.calls, 2)
    assert.deepEqual([sms.accountDetail(project).balance_cents, sms.accountDetail(project).reserved_cents], [95, 5])
    store.db.prepare("UPDATE projects SET status='DISABLED' WHERE id=?").run(project)
    assert.equal((await records()).status, 403)
  } finally {
    await new Promise(resolve => server.close(resolve))
    store.close()
  }
})

test('only fresh pre-send refusals have explicit codes, not conflicting or invalidated replays', async () => {
  const { store, sms, project, instance, credential, provider } = setup()
  const server = createAuthorityServer(store, { sms })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  const input = { templateKey: 'otp_login', phone: '138' + '0000' + '0123', variables: { code: '123456' }, clientVersion: '1.17.0' }
  const send = (body = {}, key = randomUUID()) => signedPost(base, '/api/sms/v1/send', { ...input, ...body }, instance, credential.secret, key)
  const check = async (body, status, code, key) => {
    const response = await send(body, key)
    assert.equal(response.status, status)
    assert.equal((await response.json()).errorCode, code)
  }
  const set = (name, value) => store.db.prepare('UPDATE sms_accounts SET ' + name + '=? WHERE project_id=?').run(value, project)
  try {
    const key = randomUUID()
    assert.equal((await send({}, key)).status, 200)
    await check({ templateKey: 'nonexistent' }, 409, 'SMS_TEMPLATE_NOT_CONFIGURED')
    await check({ variables: {} }, 400, 'SMS_TEMPLATE_INVALID')
    await check({ phone: null }, 400, 'SMS_PHONE_INVALID')
    await check({ clientVersion: 'invalid' }, 400, 'SMS_CLIENT_VERSION_INVALID')
    await check({ phone: null }, 409, undefined, key)
    await check({ variables: { code: '654321' } }, 409, undefined, key)
    // This one named 500 is the local template-version gate, not a transport/provider error.
    store.db.prepare("UPDATE sms_templates SET min_client_version='invalid' WHERE template_key=?").run('otp_login')
    await check({}, 500, 'SMS_TEMPLATE_VERSION_INVALID')
    const replay = await send({}, key)
    assert.equal(replay.status, 200)
    assert.equal((await replay.json()).status, 'ACCEPTED')
    store.db.prepare("UPDATE sms_templates SET min_client_version='1.16.5' WHERE template_key=?").run('otp_login')
    set('enabled', 0)
    await check({}, 403, 'SMS_ACCOUNT_DISABLED')
    await check({}, 409, undefined, key)
    set('enabled', 1)
    set('unit_price_cents', 200)
    await check({}, 409, 'SMS_INSUFFICIENT_BALANCE')
    set('unit_price_cents', 5)
    set('billing_mode', 'PACKAGE')
    await check({}, 409, 'SMS_INSUFFICIENT_PACKAGE')
    set('billing_mode', 'METERED')
    set('daily_limit', 1)
    await check({}, 429, 'SMS_DAILY_LIMIT')
    set('daily_limit', 0)
    set('monthly_limit', 1)
    await check({}, 429, 'SMS_MONTHLY_LIMIT')
    store.db.prepare("UPDATE sms_templates SET status='RETIRED' WHERE template_key=?").run('otp_login')
    await check({}, 409, undefined, key)
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM sms_requests').get().n, 1)
    assert.equal(provider.calls, 1)
    assert.deepEqual([sms.accountDetail(project).balance_cents, sms.accountDetail(project).reserved_cents], [100, 5])
  } finally {
    await new Promise(resolve => server.close(resolve))
    store.close()
  }
})
