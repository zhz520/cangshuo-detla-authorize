import sourceCatalog from '../server/wechat-notification-sources.json'
import { defaultWechatTemplateRows } from '../server/wechat-template-defaults.mjs'

export const ROLE_LABELS = { USER: '客户', PLAYER: '打手', ADMIN: '管理员', CS: '客服' }
export const SCENARIO_LABELS = {
  new_order: '新订单',
  order_status: '订单状态',
  refund_status: '退款/提现',
  complaint_status: '投诉状态',
  staff_review: '员工审核',
  staff_approved: '入驻审批通过'
}
export const INSTANCE_SCENARIO_LABELS = {
  ...SCENARIO_LABELS,
  staff_approved: '入驻审批通过'
}
export const STATUS_LABELS = { ACTIVE: '已发布', DRAFT: '草稿', DISABLED: '已停用' }
export const STATUS_TAG_TYPES = { ACTIVE: 'success', DRAFT: 'warning', DISABLED: 'info' }
export const ORIGIN_LABELS = { INSTANCE: '实例专属', PRODUCT: '产品自定义', DEFAULT: '系统默认' }
export const ORIGIN_TAG_TYPES = { INSTANCE: 'warning', PRODUCT: 'success', DEFAULT: 'info' }
export const EXPORT_SCHEMA = 'cangshuo-wechat-template-schemes-v1'

export const SOURCE_LABELS = new Map(sourceCatalog.map(item => [item.source, item.label]))

export const defaultScopes = new Set(
  defaultWechatTemplateRows({ id: 'detla' }).map(r => `${r.product_id}:${r.role}:${r.scenario}`)
)

export function hasDefaultScope(row) {
  return defaultScopes.has(`${row.product_id}:${row.role}:${row.scenario}`)
}

const SAMPLE_BY_SOURCE = {
  message: '双人语音护航订单已有最新处理进度',
  status: '已接单 / 处理中',
  time: '2026-11-28 14:30:00',
  eventType: 'ORDER_STATUS',
  approvalOperator: '审核专员',
  approvalTime: '2026-11-28 14:30:00',
  customerId: 'cust_10086',
  customerName: '林星',
  customerPhone: '138****8000',
  customerType: 'VIP客户',
  customerStatus: '正常',
  orderId: 'ORD202611280001',
  orderNo: 'DEMO20261128001',
  amount: '¥99.00',
  orderAmount: '¥99.00',
  paidAmount: '¥89.00',
  baseAmount: '¥89.00',
  priceIncreaseAmount: '¥10.00',
  productId: 'prod_duo',
  productName: '双人语音护航',
  productSpec: '1小时 · 黄金以上',
  orderStatus: '服务中',
  gameAccount: 'Delta#8821',
  orderContact: 'VX: demo_user',
  orderRemark: '语音开黑，准时发车',
  extraFields: '区服: 微信一区',
  requiredPlayerCount: '2人',
  requestedPlayerLevel: '金牌打手',
  orderCreatedAt: '2026-11-28 14:00:00',
  payDeadline: '2026-11-28 14:15:00',
  assignTime: '2026-11-28 14:05:00',
  grabTime: '2026-11-28 14:06:00',
  startTime: '2026-11-28 14:10:00',
  completeTime: '2026-11-28 15:10:00',
  confirmTime: '2026-11-28 15:15:00',
  settleAmount: '¥79.20',
  settleTime: '2026-11-28 15:20:00',
  orderUpdatedAt: '2026-11-28 14:30:00',
  playerId: 'ply_204',
  playerName: '阿泽',
  playerPhone: '139****9000',
  playerLevel: '金牌打手',
  playerStatus: '接单中',
  playerOnline: '在线',
  playerCompletedOrders: '328单',
  refundNo: 'REF20261128001',
  refundAmount: '¥99.00',
  refundReason: '协商一致退款',
  refundStatus: '退款完成',
  refundPaymentMethod: '微信支付',
  refundSubmittedAt: '2026-11-28 14:20:00',
  refundCsReviewedAt: '2026-11-28 14:25:00',
  refundAdminDecidedAt: '2026-11-28 14:28:00',
  refundProcessingAt: '2026-11-28 14:29:00',
  refundCompletedAt: '2026-11-28 14:30:00',
  complaintType: '服务质量',
  complaintContent: '订单响应超时反馈',
  complaintCreatedAt: '2026-11-28 14:30:00',
  complaintExpectedResult: '核实并部分退款',
  complaintStatus: '已裁定',
  complaintResult: '支持部分退款',
  complaintRefundAmount: '¥30.00',
  complaintResultReason: '按服务时长差额退回',
  complaintPlayerPenalty: '扣2分',
  complaintResolvedAt: '2026-11-28 14:40:00',
  complaintAppealReason: '已补充沟通截图',
  complaintAppealResult: '维持原裁定',
  withdrawId: 'WD20261128001',
  withdrawAmount: '¥200.00',
  withdrawStatus: '已打款',
  withdrawAccountType: '微信零钱',
  withdrawAccountName: '阿泽',
  withdrawAccountNo: '****8821',
  withdrawMethod: '人工转账',
  withdrawRejectReason: '—',
  withdrawAppliedAt: '2026-11-28 10:00:00',
  withdrawProcessedAt: '2026-11-28 11:00:00',
  withdrawProofUrl: 'https://example.com/proof',
  recipientId: 'usr_01',
  recipientType: '接收人',
  recipientName: '接收人示例',
  recipientPhone: '138****0000'
}

export function sampleValueForSource(source, fallbackExample = '') {
  if (fallbackExample) return fallbackExample
  if (!source) return '—'
  return SAMPLE_BY_SOURCE[source] || `示例(${SOURCE_LABELS.get(source) || source})`
}

export function formatTime(value) {
  if (!value) return '—'
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleString('zh-CN', { hour12: false })
}

export function formatSchemeFieldsSummary(row) {
  if (Array.isArray(row?.fieldSuggestions) && row.fieldSuggestions.length) {
    return row.fieldSuggestions.map(field => field.label).join(' · ')
  }
  const keys = Object.keys(row?.fields || {})
  return keys.length ? keys.join(' · ') : '未配置'
}

export function buildMessagePreviewRows(row) {
  if (!row) return []
  const priority = row.priorityDisplaySource || ''
  if (Array.isArray(row.fieldSuggestions) && row.fieldSuggestions.length) {
    return row.fieldSuggestions.map((item, idx) => ({
      index: idx + 1,
      keyOrLabel: item.label,
      type: item.type,
      source: item.source,
      sourceLabel: SOURCE_LABELS.get(item.source) || item.source,
      exampleValue: sampleValueForSource(item.source, item.example),
      isPriority: Boolean(priority && item.source === priority)
    }))
  }
  return Object.entries(row.fields || {}).map(([key, source], idx) => ({
    index: idx + 1,
    keyOrLabel: key,
    type: String(key).replace(/\d+$/, '') || 'custom',
    source,
    sourceLabel: SOURCE_LABELS.get(source) || source,
    exampleValue: sampleValueForSource(source),
    isPriority: Boolean(priority && source === priority)
  }))
}

export function toExportScheme(row) {
  const base = {
    productId: row.product_id || row.productId || 'detla',
    role: row.role,
    scenario: row.scenario,
    name: row.name,
    templateHint: row.template_hint ?? row.templateHint ?? '',
    templateIdShort: row.templateIdShort || '',
    keywordNames: Array.isArray(row.keywordNames) ? [...row.keywordNames] : [],
    priorityDisplaySource: row.priorityDisplaySource || '',
    url: row.url || '',
    miniprogram: row.miniprogram && typeof row.miniprogram === 'object' ? { ...row.miniprogram } : {},
    status: row.status || 'DRAFT'
  }
  if (row.mappingMode === 'SEMANTIC') {
    base.mappingMode = 'SEMANTIC'
    base.fieldSuggestions = (row.fieldSuggestions || []).map(item => ({
      label: item.label,
      type: item.type,
      source: item.source
    }))
    base.fields = {}
  } else {
    base.fields = { ...(row.fields || {}) }
  }
  return base
}

export function serializeSchemesForExport(rows) {
  const schemes = rows.filter(row => row?.source !== 'DEFAULT').map(toExportScheme)
  return {
    schema: EXPORT_SCHEMA,
    exportedAt: new Date().toISOString(),
    count: schemes.length,
    schemes
  }
}

export function parseImportPayload(rawText) {
  const text = String(rawText || '').trim()
  if (!text) return { ok: false, schemes: [], error: '请粘贴 JSON 内容或选择本地 JSON 文件' }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, schemes: [], error: 'JSON 格式无效，请检查括号与引号' }
  }
  let list
  if (Array.isArray(parsed)) {
    list = parsed
  } else if (parsed && typeof parsed === 'object') {
    if (Array.isArray(parsed.schemes)) {
      list = parsed.schemes
    } else if (parsed.role && parsed.scenario && parsed.name) {
      list = [parsed]
    }
  }
  if (!Array.isArray(list) || !list.length) {
    return { ok: false, schemes: [], error: '未识别到模板方案数组（支持单条对象、数组或导出包）' }
  }
  if (list.length > 30) {
    return { ok: false, schemes: [], error: `单次最多导入 30 条方案，当前共 ${list.length} 条` }
  }
  const invalidIdx = list.findIndex(item => !item || typeof item !== 'object' || Array.isArray(item) || !item.role || !item.scenario || !item.name)
  if (invalidIdx >= 0) {
    return { ok: false, schemes: [], error: `第 ${invalidIdx + 1} 条缺少必填字段（role / scenario / name）` }
  }
  return { ok: true, schemes: list, error: '' }
}

export function downloadJsonFile(filename, data) {
  const content = JSON.stringify(data, null, 2)
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function buildApprovalPresetScheme(role) {
  return {
    role,
    scenario: 'staff_approved',
    name: `${ROLE_LABELS[role] || role} · 人员录入审批通过`,
    templateHint: '人员录入审批通过提醒',
    templateIdShort: '52838',
    keywordNames: ['审批人', '审批时间'],
    fieldSuggestions: [
      { label: '审批人', type: 'thing', source: 'approvalOperator' },
      { label: '审批时间', type: 'time', source: 'approvalTime' }
    ],
    priorityDisplaySource: ''
  }
}

export function buildGroupedSources(productId, role, scenario) {
  const suggestion = defaultWechatTemplateRows({ id: productId }).find(
    row => row.role === role && row.scenario === scenario
  )
  const preferred = new Set(suggestion?.fieldSuggestions?.map(f => f.source) || [])
  const groups = new Map()
  for (const item of sourceCatalog) {
    const name = preferred.has(item.source) ? '当前场景常用' : item.group
    if (!groups.has(name)) groups.set(name, [])
    groups.get(name).push(item)
  }
  return [...groups]
    .sort(([a], [b]) => Number(b === '当前场景常用') - Number(a === '当前场景常用'))
    .map(([name, items]) => ({ name, items }))
}
