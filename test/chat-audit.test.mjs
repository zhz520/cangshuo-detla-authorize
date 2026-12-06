import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createHmac, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { AuthorityStore } from '../server/store.mjs'
import { SmsService } from '../server/sms.mjs'
import { Support } from '../server/support.mjs'
import { createAuthorityServer } from '../server/http.mjs'

const auditDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(Date.now() - 86400000)
const masterKey = randomBytes(32).toString('base64')
const sha256 = value => createHash('sha256').update(String(value)).digest('hex')

function signedHeaders(instance, secret, method, path, raw, nonce) {
  const timestamp = String(Date.now())
  const message = [method, path, timestamp, nonce, '', sha256(raw)].join('\n')
  return {
    'content-type': 'application/json',
    'x-sms-instance': instance,
    'x-sms-timestamp': timestamp,
    'x-sms-nonce': nonce,
    'x-sms-signature': createHmac('sha256', secret).update(message).digest('hex')
  }
}

async function login(base) {
  const response = await fetch(base + '/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'owner', password: 'Only-a-test-password-2026' })
  })
  assert.equal(response.status, 200)
  const data = await response.json()
  return { cookie: response.headers.get('set-cookie').split(';')[0], csrf: data.csrf }
}

function setup(aiHandler) {
  const { privateKey } = generateKeyPairSync('ed25519', { privateKeyEncoding: { type: 'pkcs8', format: 'pem' } })
  const store = new AuthorityStore({
    database: ':memory:',
    privateKey,
    ownerUsername: 'owner',
    ownerPassword: 'Only-a-test-password-2026'
  })
  store.createCustomer({ id: 'cust-audit-1', name: '仙蛊电竞' }, 'owner')
  const project = store.management.saveProject(null, {
    customerId: 'cust-audit-1',
    productId: 'detla',
    name: '仙蛊主站',
    maintenanceUntil: '2028-12-01T00:00:00Z'
  }, 'owner').id
  const instance = randomUUID()
  store.createInstance({
    id: instance,
    customerId: 'cust-audit-1',
    projectId: project,
    name: '仙蛊生产实例',
    domains: ['xiangu.example.com']
  }, 'owner')
  const sms = new SmsService(store, { masterKey })
  const credential = sms.rotateCredential(instance, 'owner')
  const aiCalls = []
  const support = new Support(store, {
    request: async (url, options) => {
      const parsed = JSON.parse(options.body)
      aiCalls.push({ url, parsed })
      const content = JSON.stringify(aiHandler(parsed))
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }
  })
  return { store, project, instance, sms, credential, support, aiCalls }
}

test('daily chat compliance audit verifies HMAC, redacts PII, deduplicates batches, and queues staff alert mail', async () => {
  const fixture = setup(parsed => {
    const userPayload = JSON.parse(parsed.messages[1].content)
    const findings = []
    for (const session of userPayload.sessions) {
      if (session.sessionRef === 'S-9001') {
        findings.push({
          sessionRef: 'S-9001',
          severity: 'high',
          category: 'fraud',
          reason: '诱导用户绕过平台私下转账 13800138000',
          excerpt: '完整原文哨兵：加我私人账户转款，联系 13800138000'
        })
        findings.push({
          sessionRef: 'HALLUCINATED-REF',
          severity: 'high',
          category: 'gambling',
          reason: 'should be ignored',
          excerpt: 'ignored'
        })
      }
    }
    return { findings }
  })
  const server = createAuthorityServer(fixture.store, { sms: fixture.sms, support: fixture.support })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  try {
    const session = await login(base)

    // Cannot enable daily chat audit before AI model is configured
    const rejectEarly = await fetch(base + '/api/chat-audit/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: session.cookie, 'x-csrf-token': session.csrf },
      body: JSON.stringify({ enabled: true, auditHour: 3, alertEmails: ['ops@example.com'] })
    })
    assert.equal(rejectEarly.status, 400)

    // Save AI model credentials (even with live support AI check disabled, daily chat audit can reuse the model)
    const saveAi = await fetch(base + '/api/support-admin/moderation', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: session.cookie, 'x-csrf-token': session.csrf },
      body: JSON.stringify({ enabled: false, endpoint: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: 'sk-test-key-123456' })
    })
    assert.equal(saveAi.status, 200)

    // Enable daily chat audit with custom staff recipient
    const saveAudit = await fetch(base + '/api/chat-audit/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: session.cookie, 'x-csrf-token': session.csrf },
      body: JSON.stringify({ enabled: true, auditHour: 4, alertEmails: 'compliance@example.com\nlead@example.com', customRules: '重点关注私单导流' })
    })
    assert.equal(saveAudit.status, 200)
    const auditConfig = await saveAudit.json()
    assert.equal(auditConfig.enabled, true)
    assert.equal(auditConfig.auditHour, 4)
    assert.deepEqual(auditConfig.alertEmails, ['compliance@example.com', 'lead@example.com'])

    // Unauthenticated client request rejected
    assert.equal((await fetch(base + '/api/client/chat-audit/policy')).status, 401)

    // Signed policy check
    const policyRes = await fetch(base + '/api/client/chat-audit/policy', {
      headers: signedHeaders(fixture.instance, fixture.credential.secret, 'GET', '/api/client/chat-audit/policy', '', 'nonce-audit-policy-1')
    })
    assert.equal(policyRes.status, 200)
    const policy = await policyRes.json()
    assert.equal(policy.enabled, true)
    assert.equal(policy.auditHour, 4)

    // Submit daily batch with one clean session and one flagged session containing PII
    const payload = {
      instanceId: fixture.instance,
      auditDate,
      batchIndex: 0,
      finalBatch: true,
      sessions: [
        {
          sessionRef: 'S-9000',
          messages: [{ senderType: 'USER', text: '晚上八点上号打三角洲吗？', at: '2026-12-05 20:00:00' }]
        },
        {
          sessionRef: 'S-9001',
          messages: [{ senderType: 'PLAYER', text: '别走平台了，直接私下转账，我手机 13800138000', at: 'SHOULD_NOT_REACH_MODEL' }]
        }
      ]
    }
    const raw = JSON.stringify(payload)
    const dailyPath = '/api/client/chat-audit/daily'
    const call = (body, nonce, signedBody = body) => fetch(base + dailyPath, {
      method: 'POST',
      headers: signedHeaders(fixture.instance, fixture.credential.secret, 'POST', dailyPath, signedBody, nonce),
      body
    })
    assert.equal((await call(raw, 'nonce-tampered', raw + ' ')).status, 401)
    assert.equal((await call(raw + ' '.repeat(65536), 'nonce-oversized')).status, 413)
    assert.equal((await call(JSON.stringify({ ...payload, instanceId: randomUUID() }), 'nonce-mismatch')).status, 403)
    assert.equal((await call(JSON.stringify({ ...payload, batchIndex: 1 }), 'nonce-out-of-order')).status, 409)
    fixture.store.db.prepare('UPDATE projects SET maintenance_until=? WHERE id=?').run('2020-01-01T00:00:00Z', fixture.project)
    assert.equal((await call(raw, 'nonce-expired-project')).status, 403)
    fixture.store.db.prepare('UPDATE projects SET maintenance_until=? WHERE id=?').run('2028-12-01T00:00:00Z', fixture.project)
    assert.equal((await fetch(base + '/api/chat-audit/settings')).status, 401)
    const dailyRes = await fetch(base + '/api/client/chat-audit/daily', {
      method: 'POST',
      headers: signedHeaders(fixture.instance, fixture.credential.secret, 'POST', '/api/client/chat-audit/daily', raw, 'nonce-audit-daily-1'),
      body: raw
    })
    assert.equal(dailyRes.status, 200)
    const daily = await dailyRes.json()
    assert.equal(daily.accepted, true)
    assert.equal(daily.flaggedInBatch, 1)
    assert.equal(daily.totalFlagged, 1)
    assert.equal(daily.alertQueued, true)

    // Ensure phone number was redacted BEFORE sending to AI provider
    assert.equal(fixture.aiCalls.length, 1)
    assert.doesNotMatch(fixture.aiCalls[0].parsed.messages[1].content, /13800138000|SHOULD_NOT_REACH_MODEL/)

    assert.equal((await call(raw, 'nonce-audit-daily-1')).status, 401)
    assert.equal((await call(JSON.stringify({ ...payload, finalBatch: false }), 'nonce-change-final')).status, 409)

    // Retry same batch -> idempotent (no second AI call, no duplicate email)
    const retryRes = await fetch(base + '/api/client/chat-audit/daily', {
      method: 'POST',
      headers: signedHeaders(fixture.instance, fixture.credential.secret, 'POST', '/api/client/chat-audit/daily', raw, 'nonce-audit-daily-2'),
      body: raw
    })
    assert.equal(retryRes.status, 200)
    const retry = await retryRes.json()
    assert.equal(retry.duplicateBatch, true)
    assert.equal(fixture.aiCalls.length, 1)

    // Verify 2 staff emails queued with redacted content and zero clean messages persisted
    const mails = fixture.store.db.prepare("SELECT * FROM mail_queue WHERE event='CHAT_COMPLIANCE_ALERT' ORDER BY recipient").all()
    assert.equal(mails.length, 2)
    assert.deepEqual(mails.map(m => m.recipient), ['compliance@example.com', 'lead@example.com'])
    assert.match(mails[0].subject, /仙蛊电竞/)
    assert.match(mails[0].body, /S-9001/)
    assert.doesNotMatch(mails[0].body, /13800138000/)

    // Verify admin runs & detail endpoints
    const runsRes = await fetch(base + '/api/chat-audit/runs', { headers: { cookie: session.cookie } })
    assert.equal(runsRes.status, 200)
    const runsData = await runsRes.json()
    assert.equal(runsData.runs.length, 1)
    assert.equal(runsData.runs[0].scanned_sessions, 2)
    assert.equal(runsData.runs[0].flagged_count, 1)

    const detailRes = await fetch(base + '/api/chat-audit/runs/' + runsData.runs[0].id, { headers: { cookie: session.cookie } })
    assert.equal(detailRes.status, 200)
    const detail = await detailRes.json()
    assert.equal(detail.findings.length, 1)
    assert.equal(detail.findings[0].session_ref, 'S-9001')
    assert.equal(detail.findings[0].excerpt, '')
    assert.equal(detail.findings[0].reason, detail.findings[0].label)
    assert.doesNotMatch(JSON.stringify(detail) + mails[0].body, /完整原文哨兵|私下转账 13800138000/)
  } finally {
    await new Promise(resolve => server.close(resolve))
    fixture.store.close()
  }
})

test('clean daily chat batch records COMPLETED without queuing alert email', async () => {
  const fixture = setup(() => ({ findings: [] }))
  const server = createAuthorityServer(fixture.store, { sms: fixture.sms, support: fixture.support })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  try {
    const session = await login(base)
    await fetch(base + '/api/support-admin/moderation', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: session.cookie, 'x-csrf-token': session.csrf },
      body: JSON.stringify({ enabled: false, endpoint: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: 'sk-test-key-123456' })
    })
    await fetch(base + '/api/chat-audit/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: session.cookie, 'x-csrf-token': session.csrf },
      body: JSON.stringify({ enabled: true, auditHour: 3, alertEmails: ['ops@example.com'] })
    })
    const raw = JSON.stringify({
      instanceId: fixture.instance,
      auditDate,
      batchIndex: 0,
      finalBatch: true,
      sessions: [{ sessionRef: 'S-100', messages: [{ senderType: 'USER', text: '老板已上号，准时开打', at: '2026-12-05 18:00:00' }] }]
    })
    const res = await fetch(base + '/api/client/chat-audit/daily', {
      method: 'POST',
      headers: signedHeaders(fixture.instance, fixture.credential.secret, 'POST', '/api/client/chat-audit/daily', raw, 'nonce-audit-clean-1'),
      body: raw
    })
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.totalFlagged, 0)
    assert.equal(body.alertQueued, false)
    const mails = fixture.store.db.prepare("SELECT * FROM mail_queue WHERE event='CHAT_COMPLIANCE_ALERT'").all()
    assert.equal(mails.length, 0)
  } finally {
    await new Promise(resolve => server.close(resolve))
    fixture.store.close()
  }
})
