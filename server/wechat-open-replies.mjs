import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import { fail } from './store.mjs'

const ruleTypes = new Set(['KEYWORD', 'SUBSCRIBE', 'DEFAULT'])
const matchModes = new Set(['EXACT', 'CONTAINS'])
// Reject characters forbidden in XML 1.0, including isolated surrogates.
const invalidXmlChar = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/u

export function normalizeReplyRules(input) {
  if (!Array.isArray(input) || input.length > 100) fail('自动回复规则必须为数组，最多 100 项')
  const ids = new Set()
  const rules = input.map(rule => {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) fail('自动回复规则格式无效')
    const { id, ruleType, matchMode, replyType, content, priority, enabled } = rule
    if (!Number.isSafeInteger(id) || id <= 0 || ids.has(id)) fail('自动回复规则 ID 必须为不重复的正安全整数')
    if (!ruleTypes.has(ruleType) || !matchModes.has(matchMode) || replyType !== 'TEXT') fail('自动回复规则类型、匹配方式或回复类型无效')
    if (!Number.isSafeInteger(priority) || priority < -1000 || priority > 1000 || typeof enabled !== 'boolean') fail('自动回复规则优先级或启用状态无效')
    if (typeof content !== 'string' || !content.trim() || Buffer.byteLength(content) > 2048 || invalidXmlChar.test(content)) fail('回复正文不能为空，且最多 2048 字节')
    if (rule.keyword != null && typeof rule.keyword !== 'string') fail('自动回复关键词无效')
    const keyword = (rule.keyword ?? '').trim()
    if (keyword.length > 120 || invalidXmlChar.test(keyword) || (ruleType === 'KEYWORD' ? !keyword : !!keyword)) fail('仅关键词规则可填写关键词，且最多 120 字符')
    ids.add(id)
    return { id, ruleType, keyword, matchMode, replyType, content, priority, enabled }
  })
  // Stable sort: same priority retains the order in the signed request.
  return rules.sort((a, b) => b.priority - a.priority)
}

export function selectReply(rules, type, text) {
  const candidates = rules.filter(rule => rule.enabled)
  if (type === 'subscribe') return candidates.find(rule => rule.ruleType === 'SUBSCRIBE')
  if (type !== 'text' || !text) return undefined
  const value = text.toLowerCase()
  return candidates.find(rule => {
    if (rule.ruleType !== 'KEYWORD') return false
    const keyword = rule.keyword.toLowerCase()
    return rule.matchMode === 'EXACT' ? value === keyword : value.includes(keyword)
  }) || candidates.find(rule => rule.ruleType === 'DEFAULT')
}

const cdata = value => '<![CDATA[' + value.replaceAll(']]>', ']]]]><![CDATA[>') + ']]>'

export function encryptedTextReply(config, receiver, sender, content, at, nonce) {
  const xml = '<xml><ToUserName>' + cdata(sender) + '</ToUserName><FromUserName>' + cdata(receiver) +
    '</FromUserName><CreateTime>' + at + '</CreateTime><MsgType><![CDATA[text]]></MsgType><Content>' + cdata(content) + '</Content></xml>'
  const message = Buffer.from(xml)
  const length = Buffer.alloc(4)
  length.writeUInt32BE(message.length)
  const payload = Buffer.concat([randomBytes(16), length, message, Buffer.from(config.appId)])
  const padding = 32 - payload.length % 32
  const key = Buffer.from(config.aesKey + '=', 'base64')
  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16))
  cipher.setAutoPadding(false)
  const encrypted = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.alloc(padding, padding)])), cipher.final()]).toString('base64')
  const signature = createHash('sha1').update([config.token, String(at), nonce, encrypted].sort().join('')).digest('hex')
  return '<xml><Encrypt>' + cdata(encrypted) + '</Encrypt><MsgSignature>' + cdata(signature) +
    '</MsgSignature><TimeStamp>' + at + '</TimeStamp><Nonce>' + cdata(nonce) + '</Nonce></xml>'
}
