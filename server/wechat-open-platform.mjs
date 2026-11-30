import { createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { fail } from './store.mjs'
import { open, seal } from './sms.mjs'
import { encryptedTextReply, normalizeReplyRules, selectReply } from './wechat-open-replies.mjs'
import { ensureWechatBindingRelays } from './migrations/wechat-binding-relays.mjs'

const idPattern = /^wx[a-zA-Z0-9]{16}$/
const originalIdPattern = /^gh_[A-Za-z0-9_]{1,64}$/
const statePattern = /^[A-Za-z0-9_-]{43}$/
const hash = value => createHash('sha256').update(value).digest('hex')
const expires = (now, seconds) => now + Math.max(0, Number(seconds) - 120) * 1000
const eventPath = '/api/wechat/open-platform/events'
export const wechatMessagePrefix = '/api/wechat/open-platform/messages/'
const callbackPath = '/api/wechat/open-platform/complete'
export const bindingCallbackPath = '/api/wechat/open-platform/binding-callback'
const bindingRelayTtl = 5 * 60_000
const bindingStatePattern = /^[0-9a-f]{32}$/i
const validBindingCode = code => typeof code === 'string' && /^[!-~]{1,256}$/.test(code)
const launchPath = '/api/wechat/open-platform/launch'
const feature = 'official_wechat_notifications'
const callbackWindow = 600
const xmlEntities = { amp:'&', lt:'<', gt:'>', quot:'"', apos:"'" }

// We only read these scalar provider fields; reject declarations and never
// resolve entities or parse user-authored structures.
function xmlField(xml, name, decode = false) {
  if (typeof xml !== 'string' || /<!\s*(?:DOCTYPE|ENTITY)/i.test(xml)) fail('微信事件格式无效', 400)
  const matches = [...xml.matchAll(new RegExp('<' + name + '>\\s*(?:<!\\[CDATA\\[([^]*?)\\]\\]>|([^<]*?))\\s*</' + name + '>', 'g'))]
  if (matches.length > 1) fail('微信事件字段重复', 400)
  if (!matches.length) return ''
  const [, cdata, plain] = matches[0]
  if (cdata != null || !decode) return (cdata ?? plain).trim()
  return plain.replace(/&(amp|lt|gt|quot|apos|#x[\da-fA-F]{1,6}|#\d{1,7});/g, (raw, entity) => {
    if (Object.hasOwn(xmlEntities,entity)) return xmlEntities[entity]
    const code = entity.startsWith('#x') ? Number.parseInt(entity.slice(2),16) : Number(entity.slice(1))
    return code === 9 || code === 10 || code === 13 || (code >= 32 && code <= 0xd7ff) ||
      (code >= 0xe000 && code <= 0xfffd) || (code >= 0x10000 && code <= 0x10ffff) ? String.fromCodePoint(code) : raw
  }).trim()
}

export function decryptOpenPlatformEvent(xml, query, config, at = Date.now()) {
  const encrypted = xmlField(xml, 'Encrypt')
  const timestamp = query.get('timestamp') || '', nonce = query.get('nonce') || ''
  const signature = query.get('msg_signature') || ''
  if (!/^\d{10}$/.test(timestamp) || Math.abs(at / 1000 - Number(timestamp)) > callbackWindow ||
      !/^[\w-]{1,80}$/.test(nonce) || !/^[a-f0-9]{40}$/.test(signature) || !/^[A-Za-z0-9+/]+={0,2}$/.test(encrypted))
    fail('微信事件签名无效', 403)
  const expected = createHash('sha1').update([config.token, timestamp, nonce, encrypted].sort().join('')).digest()
  if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) fail('微信事件签名无效', 403)
  try {
    const key = Buffer.from(config.aesKey + '=', 'base64')
    const decipher = createDecipheriv('aes-256-cbc', key, key.subarray(0, 16))
    decipher.setAutoPadding(false)
    const raw = Buffer.concat([decipher.update(Buffer.from(encrypted, 'base64')), decipher.final()])
    const pad = raw.at(-1)
    if (!pad || pad > 32 || raw.length < 20 + pad || !raw.subarray(-pad).every(byte => byte === pad)) throw Error()
    const end = 20 + raw.readUInt32BE(16)
    if (end >= raw.length - pad || raw.subarray(end, raw.length - pad).toString() !== config.appId) throw Error()
    return new TextDecoder('utf-8', { fatal:true }).decode(raw.subarray(20, end))
  } catch { fail('微信事件解密失败', 403) }
}

export class WechatOpenPlatform {
  constructor(store, key, { fetcher = fetch, clock = Date.now, origin = process.env.AUTHORITY_PUBLIC_URL } = {}) {
    this.store = store
    this.db = store.db
    this.key = key
    this.fetcher = fetcher
    this.now = clock
    try {
      const url = new URL(origin)
      if (url.protocol === 'https:' && url.href === url.origin + '/') {
        this.origin = url.origin
        // The binding relay requires an explicitly configured HTTPS DNS origin, never
        // loopback, an IP literal, userinfo, or a path that URL normalized to '/'.
        if (/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*(?::[0-9]+)?\/?$/i.test(origin) &&
            !/\.(?:localhost|local)$/i.test(url.hostname)) this.bindingOrigin = url.origin
      }
    } catch { /* Never derive credential callbacks from request headers. */ }
    this.inflight = new Map()
    this.startingInstances = new Set()
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS wechat_open_component (
        id INTEGER PRIMARY KEY CHECK(id=1), app_id TEXT NOT NULL,
        secret_cipher TEXT NOT NULL, token_cipher TEXT NOT NULL, aes_cipher TEXT NOT NULL,
        enabled INTEGER NOT NULL, ticket_cipher TEXT, ticket_time INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS wechat_open_attempts (
        id TEXT PRIMARY KEY, instance_id TEXT NOT NULL REFERENCES instances(id), revision INTEGER NOT NULL,
        pre_code_cipher TEXT NOT NULL, browser_hash TEXT, status TEXT NOT NULL, started_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, authorizer_id TEXT
      );
      CREATE INDEX IF NOT EXISTS wechat_open_attempt_expiry ON wechat_open_attempts(expires_at);
      CREATE TABLE IF NOT EXISTS wechat_open_accounts (
        app_id TEXT PRIMARY KEY, instance_id TEXT NOT NULL REFERENCES instances(id), component_id TEXT NOT NULL,
        name TEXT NOT NULL, status TEXT NOT NULL, refresh_cipher TEXT NOT NULL, event_time INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS wechat_open_revocations (app_id TEXT PRIMARY KEY, event_time INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS wechat_open_message_routes (
        app_id TEXT PRIMARY KEY REFERENCES wechat_open_accounts(app_id) ON DELETE CASCADE,
        original_id TEXT NOT NULL UNIQUE, last_event_at INTEGER NOT NULL DEFAULT 0,
        last_received_at INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS wechat_open_reply_rules (
        app_id TEXT PRIMARY KEY REFERENCES wechat_open_accounts(app_id) ON DELETE CASCADE,
        revision INTEGER NOT NULL CHECK(revision>0), rules_cipher TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS wechat_open_reply_receipts (
        app_id TEXT NOT NULL REFERENCES wechat_open_accounts(app_id) ON DELETE CASCADE,
        message_hash TEXT NOT NULL, expires_at INTEGER NOT NULL,
        PRIMARY KEY(app_id,message_hash)
      );
      CREATE INDEX IF NOT EXISTS wechat_open_reply_receipts_expiry ON wechat_open_reply_receipts(expires_at);
    `)
    ensureWechatBindingRelays(this.db)
  }

  row() { return this.db.prepare('SELECT * FROM wechat_open_component WHERE id=1').get() }
  settings() {
    const row = this.row()
    const last = row && this.db.prepare(`SELECT MAX(m.last_received_at) AS ts
      FROM wechat_open_message_routes m JOIN wechat_open_accounts a ON a.app_id=m.app_id
      WHERE a.component_id=? AND a.status='ACTIVE'`).get(row.app_id).ts
    return { enabled: row?.enabled === 1, appId: row?.app_id || '', secretSaved: Boolean(row?.secret_cipher),
      tokenSaved: Boolean(row?.token_cipher), aesKeySaved: Boolean(row?.aes_cipher), ticketReceivedAt: row?.ticket_time ? new Date(row.ticket_time * 1000).toISOString() : null,
      originConfigured: Boolean(this.origin), callbackUrl: this.origin ? this.origin + eventPath : '',
      messageCallbackUrl: this.origin ? this.origin + wechatMessagePrefix + '$APPID$' : '',
      messageReceivedAt: last ? new Date(last * 1000).toISOString() : null,
      authorizationDomain: this.origin ? new URL(this.origin).hostname : '', ...this.status() }
  }
  save(body, actor) {
    if (!this.key) fail('授权中心加密密钥未配置', 503)
    const old = this.row(), appId = String(body.appId || '').trim()
    if (!idPattern.test(appId) || typeof body.enabled !== 'boolean') fail('请填写正确的第三方平台 AppID 和启用状态')
    const same = old?.app_id === appId
    if (old && !same && this.db.prepare('SELECT 1 FROM wechat_open_accounts LIMIT 1').get())
      fail('已有公众号授权，不能直接更换第三方平台 AppID', 409)
    const value = (field, existing, pattern) => {
      const next = body[field]
      if ((next === '' || next == null) && same && existing) return existing
      if (typeof next !== 'string' || !pattern.test(next)) fail('请填写有效的平台 AppSecret、Token 和 EncodingAESKey')
      return seal(next, this.key)
    }
    const secret = value('appSecret', old?.secret_cipher, /^[\w-]{16,128}$/)
    const token = value('token', old?.token_cipher, /^[A-Za-z0-9]{3,32}$/)
    const aes = value('aesKey', old?.aes_cipher, /^[A-Za-z0-9+/]{43}$/)
    if (body.enabled && !this.origin) fail('请先配置授权中心公网 HTTPS Origin', 409)
    const fingerprintChanged = !same || token !== old?.token_cipher || aes !== old?.aes_cipher
    const changed = fingerprintChanged || secret !== old?.secret_cipher || Number(body.enabled) !== old?.enabled
    this.store.transaction(() => {
      this.db.prepare(`INSERT INTO wechat_open_component VALUES(1,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET app_id=excluded.app_id,secret_cipher=excluded.secret_cipher,
        token_cipher=excluded.token_cipher,aes_cipher=excluded.aes_cipher,enabled=excluded.enabled,
        ticket_cipher=excluded.ticket_cipher,ticket_time=excluded.ticket_time,revision=excluded.revision`)
        .run(appId, secret, token, aes, Number(body.enabled), fingerprintChanged ? null : old.ticket_cipher,
          fingerprintChanged ? 0 : old.ticket_time, (old?.revision || 0) + Number(changed))
      this.store.audit(actor, 'SAVE_WECHAT_OPEN_PLATFORM', appId, { enabled: body.enabled })
    })
    if (changed) { this.componentCache = null; this.accountCache?.clear() }
    return this.settings()
  }
  status() {
    const row = this.row()
    const fresh = Boolean(row?.ticket_cipher && row.ticket_time * 1000 > this.now() - 60 * 60 * 1000)
    return { ready: Boolean(row?.enabled && fresh && this.key && this.origin),
      reason: !row?.enabled ? '授权中心尚未启用微信开放平台'
        : !fresh ? '授权中心正在等待微信推送新验证票据'
          : !this.origin || !this.key ? '授权中心开放平台环境未就绪' : '' }
  }
  config() {
    const row = this.row()
    if (!row || !this.key) fail('微信开放平台未配置', 503)
    return { ...row, appId:row.app_id, token:open(row.token_cipher, this.key), aesKey:open(row.aes_cipher, this.key) }
  }
  handleEvent(raw, query) {
    const config = this.config()
    const xml = decryptOpenPlatformEvent(raw, query, config, this.now())
    if (xmlField(xml, 'AppId') !== config.appId) fail('微信事件平台不匹配', 403)
    const at = Number(xmlField(xml, 'CreateTime'))
    if (!Number.isSafeInteger(at) || at <= 0 || at > this.now() / 1000 + 600) fail('微信事件时间无效')
    switch (xmlField(xml, 'InfoType')) {
      case 'component_verify_ticket': {
        const ticket = xmlField(xml, 'ComponentVerifyTicket')
        if (!ticket || ticket.length > 1024) fail('微信票据无效')
        this.db.prepare('UPDATE wechat_open_component SET ticket_cipher=?,ticket_time=? WHERE id=1 AND revision=? AND ticket_time<?')
          .run(seal(ticket, this.key), at, config.revision, at)
        break
      }
      case 'unauthorized': {
        const appId = xmlField(xml, 'AuthorizerAppid')
        if (!idPattern.test(appId)) fail('微信事件公众号无效')
        this.store.transaction(() => {
          this.db.prepare(`INSERT INTO wechat_open_revocations VALUES(?,?) ON CONFLICT(app_id)
            DO UPDATE SET event_time=MAX(event_time,excluded.event_time)`).run(appId, at)
          const revoked = this.db.prepare(`UPDATE wechat_open_accounts SET status='REVOKED',refresh_cipher='',event_time=?
            WHERE component_id=? AND app_id=? AND event_time<=? AND status='ACTIVE'`).run(at, config.appId, appId, at)
          if (revoked.changes) {
            this.db.prepare('DELETE FROM wechat_open_message_routes WHERE app_id=?').run(appId)
            const account = this.db.prepare('SELECT instance_id FROM wechat_open_accounts WHERE app_id=?').get(appId)
            const current = this.db.prepare('SELECT revision FROM wechat_open_reply_rules WHERE app_id=?').get(appId)?.revision ?? 0
            // Keep a revision tombstone to invalidate pre-revocation edits, even
            // for an account that never had any rules. Reauthorization cannot
            // reactivate the cleared rule set.
            this.writeReplyRules(appId,account.instance_id,Math.min(current+1,Number.MAX_SAFE_INTEGER),[])
            this.store.audit('wechat', 'REVOKE_WECHAT_OPEN_ACCOUNT', appId)
          }
        })
        this.accountCache?.delete(appId)
        break
      }
    }
    return 'success'
  }

  receiveMessage(appId, raw, query) {
    if (!idPattern.test(appId)) fail('公众号回调路径无效', 404)
    const config = this.config()
    const xml = decryptOpenPlatformEvent(raw, query, config, this.now())
    const receiver = xmlField(xml, 'ToUserName')
    const type = xmlField(xml, 'MsgType')
    const at = Number(xmlField(xml, 'CreateTime'))
    const now = Math.floor(this.now() / 1000)
    if (!originalIdPattern.test(receiver) || !/^[A-Za-z_]{1,32}$/.test(type) ||
        !Number.isSafeInteger(at) || at <= 0 || at > now + callbackWindow) fail('微信消息字段无效', 400)
    // A provider validation push may precede a tenant's authorization. Ack it
    // without assigning an owner or retaining any personal data.
    const route = config.enabled && this.db.prepare(`SELECT a.instance_id, a.event_time, m.original_id
      FROM wechat_open_accounts a JOIN wechat_open_message_routes m ON a.app_id=m.app_id
      WHERE a.app_id=? AND a.component_id=? AND a.status='ACTIVE'`).get(appId,config.appId)
    if (!route) return 'success'
    // The request path isn't included in WeChat's message signature. Bind it
    // to the recipient inside the encrypted payload before recording receipt.
    if (route.original_id !== receiver) fail('微信消息公众号与接收路径不匹配', 403)
    this.assertEntitled(route.instance_id)
    // A replay or late event must not move the health timestamp forward.
    this.db.prepare(`UPDATE wechat_open_message_routes SET last_event_at=?,last_received_at=?
      WHERE app_id=? AND last_event_at<?`).run(at,now,appId,at)

    // Stale pushes may still acknowledge receipt, but cannot trigger a reply.
    if (at < now - callbackWindow || at < route.event_time) return 'success'
    const isText = type === 'text', isSubscribe = type === 'event' && xmlField(xml,'Event') === 'subscribe'
    if (!isText && !isSubscribe) return 'success'
    const sender = xmlField(xml,'FromUserName')
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(sender)) return 'success'
    const msgId = isText ? xmlField(xml,'MsgId') : ''
    if (isText && !/^[1-9]\d{0,19}$/.test(msgId)) return 'success'
    const text = isText && xmlField(xml,'Content',true)
    if (isText && !text) return 'success'
    const messageHash = hash(isText ? 'text:'+msgId : 'subscribe:'+sender+':'+at)

    return this.store.transaction(() => {
      // Check the binding and the platform revision again inside the same write
      // transaction as deduplication, including when another process revoked it.
      if (this.row()?.revision !== config.revision || !this.db.prepare(`SELECT 1
        FROM wechat_open_accounts a JOIN wechat_open_message_routes m ON m.app_id=a.app_id
        WHERE a.app_id=? AND a.instance_id=? AND a.component_id=? AND a.status='ACTIVE'
          AND m.original_id=? AND a.event_time<=?`).get(appId,route.instance_id,config.appId,receiver,at)) return 'success'
      this.assertEntitled(route.instance_id)
      const { rules } = this.readReplyRules(appId,route.instance_id)
      const reply = selectReply(rules,isText ? 'text' : 'subscribe',text)
      if (!reply) return 'success'
      this.db.prepare('DELETE FROM wechat_open_reply_receipts WHERE expires_at<=?').run(now)
      const receipt = this.db.prepare('INSERT OR IGNORE INTO wechat_open_reply_receipts VALUES(?,?,?)')
        .run(appId,messageHash,at+callbackWindow+1)
      if (!receipt.changes) return 'success'
      // No network send: the one response is the encrypted body of this callback.
      return encryptedTextReply(config,receiver,sender,reply.content,now,query.get('nonce'))
    })
  }

  readReplyRules(appId,instanceId) {
    const row = this.db.prepare('SELECT revision,rules_cipher FROM wechat_open_reply_rules WHERE app_id=?').get(appId)
    if (!row) return { revision:0, rules:[] }
    const value = JSON.parse(open(row.rules_cipher,this.key))
    if (value.appId !== appId || value.instanceId !== instanceId || value.revision !== row.revision)
      fail('自动回复规则存储不匹配',503)
    return { revision:row.revision, rules:value.rules }
  }

  writeReplyRules(appId,instanceId,revision,rules) {
    const json = JSON.stringify({ appId,instanceId,revision,rules })
    if (Buffer.byteLength(json) > 65536) fail('自动回复规则集过大',413)
    this.db.prepare(`INSERT INTO wechat_open_reply_rules VALUES(?,?,?) ON CONFLICT(app_id)
      DO UPDATE SET revision=excluded.revision,rules_cipher=excluded.rules_cipher`).run(appId,revision,seal(json,this.key))
  }

  replyRules(instanceId, body) {
    const appId = body.appId
    if (typeof appId !== 'string' || !idPattern.test(appId)) fail('公众号参数无效')
    const replacing = Object.hasOwn(body,'rules')
    return this.store.transaction(() => {
      const config = this.row()
      if (!config?.enabled || !this.key) fail('微信开放平台未启用',503)
      this.assertEntitled(instanceId)
      if (!this.db.prepare(`SELECT 1 FROM wechat_open_accounts
        WHERE app_id=? AND instance_id=? AND component_id=? AND status='ACTIVE'`).get(appId,instanceId,config.app_id))
        fail('公众号未授权给当前实例或授权已解除',403)
      if (!replacing) return this.readReplyRules(appId,instanceId)
      const route = this.db.prepare('SELECT original_id FROM wechat_open_message_routes WHERE app_id=?').get(appId)
      if (!route || !originalIdPattern.test(route.original_id))
        fail('请重新扫码授权以启用消息回调',409,'WECHAT_MESSAGE_ROUTE_MISSING')
      if (!Number.isSafeInteger(body.revision) || body.revision < 0) fail('请提交有效的自动回复规则版本')
      const current = this.db.prepare('SELECT revision FROM wechat_open_reply_rules WHERE app_id=?').get(appId)?.revision ?? 0
      if (body.revision !== current || current === Number.MAX_SAFE_INTEGER) fail('自动回复规则已变化，请重新读取后再保存',409)
      const rules = normalizeReplyRules(body.rules), revision = current+1
      this.writeReplyRules(appId,instanceId,revision,rules)
      this.store.audit('client','REPLACE_WECHAT_OPEN_REPLY_RULES',appId,{instanceId,revision,count:rules.length})
      return { revision,rules }
    })
  }

  assertEntitled(instanceId) {
    const row = this.db.prepare(`SELECT c.status AS customer_status,p.status AS project_status,p.product_id
      FROM instances i JOIN projects p ON p.id=i.project_id JOIN customers c ON c.id=i.customer_id WHERE i.id=?`).get(instanceId)
    if (row?.customer_status !== 'ACTIVE' || row.project_status !== 'ACTIVE' || row.product_id !== 'detla' ||
        !this.store.activeEntitlements(instanceId,this.now()).some(item => item.module_id === feature))
      fail('当前实例未开通公众号运营权益', 403)
  }
  verifyClient(instanceId, body) {
    if (this.store.verifyClientLicense(body.license).instance.id !== instanceId) fail('公众号请求实例不匹配', 403)
    this.assertEntitled(instanceId)
  }
  async wx(path, body, token = '') {
    const url = new URL('https://api.weixin.qq.com/cgi-bin/component/' + path)
    if (token) url.searchParams.set('component_access_token', token)
    try {
      const response = await this.fetcher(url, { method:'POST', redirect:'error', signal:AbortSignal.timeout(6500),
        headers:{'content-type':'application/json'}, body:JSON.stringify(body) })
      if (!response.ok) throw Error()
      const data = await response.json()
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error()
      if (data.errcode) {
        if ([40001,40014,42001].includes(data.errcode)) this.componentCache = null
        fail('微信接口拒绝请求，请核对平台配置和权限（' + (Number(data.errcode) || '未知') + '）', 502)
      }
      return data
    } catch (error) {
      if (error.status === 502) throw error
      fail('微信开放平台暂时不可用，请稍后重试', 502)
    }
  }
  async once(key, run) {
    if (this.inflight.has(key)) return this.inflight.get(key)
    const promise = run()
    this.inflight.set(key, promise)
    try { return await promise } finally { this.inflight.delete(key) }
  }
  async component(config) {
    if (!config.enabled || !this.origin) fail(this.status().reason || '微信开放平台尚未就绪', 503)
    const cache = this.componentCache
    if (cache?.revision === config.revision && cache.until > this.now()) return cache.token
    if (!this.status().ready) fail(this.status().reason,503)
    return this.once('component:' + config.revision, async () => {
      const result = await this.wx('api_component_token', { component_appid:config.appId,
        component_appsecret:open(config.secret_cipher,this.key), component_verify_ticket:open(config.ticket_cipher,this.key) })
      if (!result.component_access_token) fail('微信未返回平台访问凭据', 502)
      this.componentCache = { revision:config.revision, token:result.component_access_token, until:expires(this.now(),result.expires_in) }
      return result.component_access_token
    })
  }
  async start(instanceId) {
    if (!this.status().ready) fail(this.status().reason, 503)
    if (this.startingInstances.has(instanceId)) fail('正在生成授权页面，请稍后再试', 429)
    this.startingInstances.add(instanceId)
    try { return await this.createAttempt(instanceId) }
    finally { this.startingInstances.delete(instanceId) }
  }
  async createAttempt(instanceId) {
    const config = this.config(), now = this.now()
    this.db.prepare('DELETE FROM wechat_open_attempts WHERE expires_at<=?').run(now)
    if (this.db.prepare('SELECT COUNT(*) AS n FROM wechat_open_attempts WHERE instance_id=?').get(instanceId).n >= 10)
      fail('授权请求过多，请使用之前打开的页面或稍后重试', 429)
    const token = await this.component(config)
    const result = await this.wx('api_create_preauthcode', { component_appid:config.appId }, token)
    const ttl = Number(result.expires_in)
    if (!result.pre_auth_code || !Number.isSafeInteger(ttl) || ttl < 1) fail('微信未返回有效的预授权码', 502)
    if (this.row()?.revision !== config.revision) fail('平台配置已变化，请重新发起授权', 409)
    const state = randomBytes(32).toString('base64url')
    const until = this.now() + Math.min(600, ttl) * 1000
    this.db.prepare("INSERT INTO wechat_open_attempts VALUES(?,?,?,?,NULL,'PENDING',?,?,NULL)")
      .run(state, instanceId, config.revision, seal(result.pre_auth_code,this.key), now, until)
    return { state, authorizationUrl:this.origin + launchPath + '/' + state, expiresAt:new Date(until).toISOString() }
  }
  attempt(state) {
    if (!statePattern.test(state || '')) fail('授权会话无效', 404)
    return this.db.prepare('SELECT * FROM wechat_open_attempts WHERE id=?').get(state)
  }
  checkLaunch(state, browser) {
    const row = this.attempt(state), config = this.config()
    if (!row || row.status !== 'PENDING' || row.expires_at <= this.now() || !config.enabled || config.revision !== row.revision)
      fail('授权会话已失效，请从客户后台重新发起', 410)
    this.assertEntitled(row.instance_id)
    if (row.browser_hash && (!statePattern.test(browser || '') || hash(browser) !== row.browser_hash))
      fail('该授权已在另一浏览器打开。请用原浏览器继续，或回客户后台重新生成。',409)
    return { row, config }
  }
  launch(state, previousBrowser) {
    const { row, config } = this.checkLaunch(state, previousBrowser)
    const browser = row.browser_hash ? previousBrowser : randomBytes(32).toString('base64url')
    if (!row.browser_hash) {
      const claim = this.db.prepare('UPDATE wechat_open_attempts SET browser_hash=? WHERE id=? AND browser_hash IS NULL').run(hash(browser),state)
      if (!claim.changes) fail('该授权已在另一浏览器打开，请回客户后台重新生成。',409)
    }
    const url = new URL('https://mp.weixin.qq.com/cgi-bin/componentloginpage')
    for (const [key,value] of Object.entries({ component_appid:config.appId, pre_auth_code:open(row.pre_code_cipher,this.key),
      redirect_uri:this.origin + callbackPath + '/' + state, auth_type:'1' })) url.searchParams.set(key,value)
    return { url:url.href, browser, maxAge:Math.max(1,Math.ceil((row.expires_at-this.now())/1000)) }
  }
  async complete(state, browser, authCode) {
    const row = this.attempt(state), config = this.config()
    if (!row || row.status !== 'PENDING' || row.expires_at <= this.now() || !config.enabled || config.revision !== row.revision ||
        !statePattern.test(browser || '') || hash(browser) !== row.browser_hash) fail('授权会话与当前浏览器不匹配，请重新发起', 403)
    this.assertEntitled(row.instance_id)
    const updated = this.db.prepare("UPDATE wechat_open_attempts SET status='PROCESSING' WHERE id=? AND status='PENDING'").run(state)
    if (!updated.changes) fail('授权会话已使用，请返回客户后台', 409)
    try {
      // Treat the code as an opaque provider value; WeChat includes separators such as @.
      if (typeof authCode !== 'string' || !/^[!-~]{1,1024}$/.test(authCode)) fail('未完成微信授权，请重新扫码')
      const token = await this.component(config)
      const { authorization_info: info } = await this.wx('api_query_auth', { component_appid:config.appId, authorization_code:authCode }, token)
      const appId = info?.authorizer_appid
      if (!idPattern.test(appId || '') || !info.authorizer_refresh_token) fail('微信未返回公众号授权，请检查授权范围', 502)
      const meta = await this.wx('api_get_authorizer_info', { component_appid:config.appId, authorizer_appid:appId }, token)
      if (!meta.authorizer_info || !Object.hasOwn(meta.authorizer_info, 'service_type_info'))
        fail('仅支持授权微信公众号', 409)
      const name = String(meta.authorizer_info.nick_name || appId).trim().slice(0, 80) || appId
      const originalId = String(meta.authorizer_info.user_name || '')
      this.assertEntitled(row.instance_id)
      this.store.transaction(() => {
        if (this.row()?.revision !== config.revision || row.expires_at <= this.now()) fail('授权会话已失效，请重新发起', 409)
        const eventTime = Math.floor(this.now() / 1000)
        const revoked = this.db.prepare('SELECT event_time FROM wechat_open_revocations WHERE app_id=?').get(appId)
        if (revoked?.event_time >= Math.floor(row.started_at / 1000)) fail('公众号已取消授权，请重新扫码', 409)
        const existing = this.db.prepare('SELECT instance_id FROM wechat_open_accounts WHERE app_id=?').get(appId)
        if (existing && existing.instance_id !== row.instance_id) fail('该公众号已登记在其他客户实例，请联系平台运营', 409)
        this.db.prepare(`INSERT INTO wechat_open_accounts VALUES(?,?,?,?,'ACTIVE',?,?) ON CONFLICT(app_id)
          DO UPDATE SET name=excluded.name,status='ACTIVE',refresh_cipher=excluded.refresh_cipher,event_time=excluded.event_time`)
          .run(appId,row.instance_id,config.appId,name,seal(info.authorizer_refresh_token,this.key),eventTime)
        if (originalIdPattern.test(originalId)) {
          this.db.prepare(`INSERT INTO wechat_open_message_routes(app_id,original_id) VALUES(?,?)
            ON CONFLICT(app_id) DO UPDATE SET original_id=excluded.original_id,
            last_event_at=0,last_received_at=0
            WHERE wechat_open_message_routes.original_id<>excluded.original_id`).run(appId,originalId)
        }
        this.db.prepare("UPDATE wechat_open_attempts SET status='AUTHORIZED',authorizer_id=?,pre_code_cipher='' WHERE id=?").run(appId,state)
        this.store.audit('client', 'BIND_WECHAT_OPEN_ACCOUNT', appId, { instanceId:row.instance_id })
      })
      this.accountCache?.delete(appId)
    } catch (error) {
      this.db.prepare("UPDATE wechat_open_attempts SET status='FAILED',pre_code_cipher='' WHERE id=?").run(state)
      throw error
    }
  }
  progress(instanceId,state) {
    const row = this.attempt(state)
    if (!row || row.instance_id !== instanceId) fail('授权会话不存在',404)
    if (row.expires_at <= this.now() || row.revision !== this.row()?.revision) return { status:'EXPIRED' }
    if (row.status !== 'AUTHORIZED') return { status:row.status, ...(row.status==='PENDING' ? {opened:Boolean(row.browser_hash)} : {}) }
    const account = this.db.prepare("SELECT app_id AS appId,name FROM wechat_open_accounts WHERE app_id=? AND instance_id=? AND status='ACTIVE'")
      .get(row.authorizer_id,instanceId)
    return account ? { status:'AUTHORIZED',account } : { status:'FAILED' }
  }
  bindingAccount(instanceId, appId) {
    if (typeof appId !== 'string' || !idPattern.test(appId)) fail('公众号参数无效')
    this.assertEntitled(instanceId)
    const config = this.row()
    if (!config?.enabled || !this.key) fail('微信开放平台未启用',503)
    const account = this.db.prepare("SELECT event_time FROM wechat_open_accounts WHERE app_id=? AND instance_id=? AND component_id=? AND status='ACTIVE'")
      .get(appId,instanceId,config.app_id)
    if (!account) fail('公众号未授权给当前实例或授权已解除',403)
    return { componentAppId:config.app_id, revision:config.revision, authorizedAt:account.event_time }
  }
  async bindingWebGrant(instanceId, appId, account) {
    const recheck = () => {
      const current = this.bindingAccount(instanceId,appId)
      if (current.componentAppId !== account.componentAppId || current.revision !== account.revision ||
          current.authorizedAt !== account.authorizedAt) fail('公众号授权已变化，请重新绑定',409)
    }
    const token = await this.component(this.config())
    recheck()
    // ACTIVE is account ownership, not a grant for delegated web OAuth. Do not cache across start and callback.
    const meta = await this.wx('api_get_authorizer_info',{component_appid:account.componentAppId,authorizer_appid:appId},token)
    recheck()
    const grant = meta.authorization_info
    const ids = [grant?.authorization_appid,grant?.authorizer_appid].filter(id => id !== undefined)
    if (!ids.length || ids.some(id => id !== appId) || ![0,1,2].includes(meta.authorizer_info?.service_type_info?.id) ||
        Object.hasOwn(meta.authorizer_info,'MiniProgramInfo') || !Array.isArray(grant?.func_info) ||
        !grant.func_info.every(item => Number.isSafeInteger(item?.funcscope_category?.id)))
      fail('无法核实当前公众号的网页授权权限，请联系平台运营',502)
    if (!grant.func_info.some(item => item?.funcscope_category?.id === 4))
      fail('当前公众号未向第三方平台授予网页授权权限，请核对权限并重新授权',403)
    return {token,recheck}
  }
  bindingReturnUrl(instanceId, raw) {
    // Match the literal authority before parsing: URL normalizes backslashes, empty userinfo,
    // and some noncanonical hosts. Empty '?' / '#' are not detectable via search / hash.
    const authority = typeof raw === 'string' && raw.length <= 2048 &&
      !/[\\?#\s\x00-\x1f\x7f]/u.test(raw) && /^https:\/\/([a-z0-9.-]+)(?::443)?(?:\/|$)/i.exec(raw)
    const url = authority && URL.parse(raw)
    if (!url || url.host !== authority[1].toLowerCase()) fail('绑定返回地址须为无参数、无片段的 HTTPS 地址')
    const instance = this.db.prepare('SELECT domains FROM instances WHERE id=?').get(instanceId)
    const domains = instance && JSON.parse(instance.domains)
    if (!Array.isArray(domains) || !domains.includes(url.host)) fail('绑定返回域名未在当前实例精确登记')
    return url
  }
  async bindingComponent(instanceId, appId, returnUrl, clientState) {
    const account = this.bindingAccount(instanceId,appId)
    const relay = returnUrl !== undefined || clientState !== undefined
    if (relay) {
      if (!this.bindingOrigin) fail('请先配置授权中心公网 HTTPS Origin',503)
      if (clientState !== undefined && (typeof clientState !== 'string' || !bindingStatePattern.test(clientState))) fail('绑定状态须为 32 位十六进制')
      this.bindingReturnUrl(instanceId,returnUrl)
    }
    const {recheck} = await this.bindingWebGrant(instanceId,appId,account)
    recheck()
    const result = { appId, componentAppId:account.componentAppId, webOAuthAuthorized:true }
    if (!relay) return result
    const relayState = randomBytes(16).toString('hex'), now = this.now()
    this.store.transaction(() => {
      const destination = this.bindingReturnUrl(instanceId,returnUrl) // domains may change during the provider request
      this.db.prepare('DELETE FROM wechat_binding_relays WHERE expires_at<=?').run(now)
      this.db.prepare(`INSERT INTO wechat_binding_relays(state_hash,instance_id,app_id,return_url,client_state_cipher,expires_at)
        VALUES(?,?,?,?,?,?)`).run(hash(relayState),instanceId,appId,destination.href,seal(clientState ?? relayState,this.key),now+bindingRelayTtl)
    })
    return { ...result, redirectUri:this.bindingOrigin + bindingCallbackPath, relayState }
  }
  bindingCallback(query) {
    const state = query.get('state'), code = query.get('code')
    if (query.getAll('state').length !== 1 || !bindingStatePattern.test(state || '')) fail('绑定会话无效或已过期，请重新发起绑定')
    if (query.getAll('code').length !== 1 || !validBindingCode(code)) fail('微信绑定授权码无效，请重新发起绑定')
    // Preview, refresh and retry must not consume state or exchange the one-shot code.
    const row = this.db.prepare(`SELECT r.instance_id,r.return_url,r.client_state_cipher FROM wechat_binding_relays r
      JOIN wechat_open_accounts a ON a.app_id=r.app_id AND a.instance_id=r.instance_id AND a.status='ACTIVE'
      JOIN wechat_open_component c ON c.app_id=a.component_id AND c.enabled=1
      WHERE r.state_hash=? AND r.expires_at>?`).get(hash(state),this.now())
    if (!row) fail('绑定会话无效或已过期，请重新发起绑定')
    const destination = this.bindingReturnUrl(row.instance_id,row.return_url)
    destination.search = new URLSearchParams({code,state:open(row.client_state_cipher,this.key)})
    return destination.href
  }
  async bindingOpenid(instanceId, appId, code) {
    const account = this.bindingAccount(instanceId,appId)
    if (!validBindingCode(code)) fail('绑定授权码无效')
    const {token,recheck} = await this.bindingWebGrant(instanceId,appId,account)
    recheck()
    const url = new URL('https://api.weixin.qq.com/sns/oauth2/component/access_token')
    url.search = new URLSearchParams({appid:appId,code,grant_type:'authorization_code',component_appid:account.componentAppId,component_access_token:token})
    // One-shot code: no automatic retry, redirect, URL logging or OAuth token persistence.
    let data
    try {
      const response = await this.fetcher(url,{method:'GET',redirect:'error',signal:AbortSignal.timeout(6500)})
      if (!response.ok) throw Error()
      data = await response.json()
    } catch { fail('微信网页授权服务暂时不可用，请重新绑定',502) }
    if (data?.errcode && Number(data.errcode) !== 0) {
      if ([40001,40014,42001].includes(Number(data.errcode)) && this.componentCache?.token === token) this.componentCache = null
      fail('微信未接受本次网页授权，请重新绑定',502)
    }
    if (typeof data?.openid !== 'string' || !/^[A-Za-z0-9_-]{10,128}$/.test(data.openid) ||
        (Object.hasOwn(data,'appid') && data.appid !== appId)) fail('微信未返回有效的公众号用户标识',502)
    recheck()
    return { appId, openid:data.openid, webOAuthAuthorized:true }
  }
  async accessToken(instanceId,appId) {
    if (!idPattern.test(appId || '')) fail('公众号参数无效')
    const config = this.config()
    if (!config.enabled) fail('微信开放平台未启用',503)
    const find = () => this.db.prepare("SELECT * FROM wechat_open_accounts WHERE app_id=? AND instance_id=? AND component_id=? AND status='ACTIVE'")
      .get(appId,instanceId,config.appId)
    const account = find()
    if (!account) fail('公众号未授权给当前实例或授权已解除',403)
    this.accountCache ||= new Map()
    const cached = this.accountCache.get(appId)
    if (cached?.until > this.now() && cached.revision === config.revision && cached.cipher === account.refresh_cipher)
      return { accessToken:cached.token }
    return this.once('authorizer:' + config.revision + ':' + appId, async () => {
      const token = await this.component(config)
      const result = await this.wx('api_authorizer_token', { component_appid:config.appId, authorizer_appid:appId,
        authorizer_refresh_token:open(account.refresh_cipher,this.key) }, token)
      if (!result.authorizer_access_token || !result.authorizer_refresh_token) fail('微信未返回公众号访问凭据，请重新授权',502)
      const cipher = seal(result.authorizer_refresh_token, this.key)
      this.assertEntitled(instanceId)
      if (this.row()?.revision !== config.revision ||
          !this.db.prepare("UPDATE wechat_open_accounts SET refresh_cipher=? WHERE app_id=? AND instance_id=? AND status='ACTIVE' AND refresh_cipher=?")
            .run(cipher,appId,instanceId,account.refresh_cipher).changes) fail('公众号授权已变化，请重试',409)
      if (this.accountCache.size >= 500) this.accountCache.delete(this.accountCache.keys().next().value)
      this.accountCache.set(appId,{ cipher, revision:config.revision, token:result.authorizer_access_token, until:expires(this.now(),result.expires_in) })
      return { accessToken:result.authorizer_access_token }
    })
  }
}
