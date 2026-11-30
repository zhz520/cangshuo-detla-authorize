// Delta business guidance, not a copy of the WeChat catalog. Only the account's
// actual template supplies variable keys, text and template ID.
const NEW_ORDER = 'new_order'
const ORDER_STATUS = 'order_status'
const REFUND_STATUS = 'refund_status'
const COMPLAINT_STATUS = 'complaint_status'
const STAFF_REVIEW = 'staff_review'

const roleNames = { USER: '客户', PLAYER: '打手', ADMIN: '管理员', CS: '客服' }
const field = (type, source, label, example) => ({ type, source, label, example })
const orderNo = field('character_string', 'orderNo', '订单编号', 'DEMO20261123001')
const product = field('thing', 'productName', '服务名称', '双人护航')
const amount = field('amount', 'orderAmount', '订单金额', '￥99.00')
const time = field('time', 'time', '通知时间', '2026-11-23 14:30:00')
const status = example => field('thing', 'status', '业务状态', example)
const refundNo = field('character_string', 'refundNo', '退款单号', 'DEMOREF20261123001')
const refundAmount = field('amount', 'refundAmount', '退款金额', '￥99.00')
const complaintType = field('thing', 'complaintType', '投诉类型', '服务质量')

const make = (role, scenario, title, searchHint, example, fieldSuggestions) => ({
  id: `default:${role}:${scenario}`,
  role, scenario, name: `${roleNames[role]} · ${title}`,
  template_hint: `搜索关键词：${searchHint}`,
  example, fieldSuggestions: [...fieldSuggestions, time],
  // Exact keys in `fields` are reserved for administrator-configured mappings.
  templateIdShort: '', keywordNames: [], priorityDisplaySource: '', fields: {}, url: '', miniprogram: {}, version: 1, status: 'ACTIVE', source: 'DEFAULT'
})

const defaults = [
  make('USER', NEW_ORDER, '新订单', '订单创建、支付成功',
    '您的双人护航订单已支付，请在订单详情查看接单进度。', [orderNo, product, amount, status('新订单')]),
  make('USER', ORDER_STATUS, '订单进度', '订单进度、服务状态',
    '您的双人护航订单已接单，请在订单详情查看服务进度。', [orderNo, product, status('打手已接单')]),
  make('USER', REFUND_STATUS, '退款进度', '退款进度、退款结果',
    '您的退款申请已提交，请在订单详情查看处理进度。', [orderNo, refundNo, refundAmount, status('退款申请已提交')]),
  make('USER', COMPLAINT_STATUS, '投诉进度', '投诉进度、售后结果',
    '您的订单投诉已处理，请查看售后详情了解结果。', [orderNo, complaintType, status('投诉已处理')]),

  make('PLAYER', NEW_ORDER, '新订单待接', '待接订单、新订单',
    '接单大厅有新的双人护航订单，请查看订单要求后接单。', [orderNo, product, status('新订单')]),
  make('PLAYER', ORDER_STATUS, '服务进度', '订单进度、服务状态',
    '订单服务已完成，请查看订单详情确认后续流程。', [orderNo, product, status('服务已完成')]),
  make('PLAYER', REFUND_STATUS, '退款 / 提现进度', '业务处理进度、退款、提现',
    '您的提现已处理，请在钱包查看结果；如收到退款提醒，请到对应订单查看。', [status('提现已完成')]),
  make('PLAYER', COMPLAINT_STATUS, '订单投诉进度', '订单投诉、售后进度',
    '您服务的订单有新的售后处理进度，请查看详情。', [orderNo, complaintType, status('投诉已处理')]),
  make('PLAYER', STAFF_REVIEW, '入驻与资料审核', '资格审核、资料审核',
    '您的打手入驻审核已通过，请前往打手工作台查看接单要求。', [status('入驻审核通过')]),

  make('ADMIN', NEW_ORDER, '新订单待处理', '新订单、订单待处理',
    '后台收到一笔双人护航订单，请查看分配及服务状态。', [orderNo, product, amount, status('新订单')]),
  make('ADMIN', ORDER_STATUS, '订单进度', '订单进度、订单状态',
    '双人护航订单已完成，请在订单管理查看确认状态。', [orderNo, product, status('服务已完成')]),
  make('ADMIN', REFUND_STATUS, '退款 / 提现处理', '资金处理进度、退款、提现',
    '有一笔提现申请待处理，请前往提现管理核对。', [status('提现申请待处理')]),
  make('ADMIN', COMPLAINT_STATUS, '投诉处理', '订单投诉、售后待处理',
    '有一笔新的订单投诉，请在售后管理核对并处理。', [orderNo, complaintType, status('新投诉待处理')]),
  make('ADMIN', STAFF_REVIEW, '人员审核', '人员审核、入驻审核',
    '收到一条打手入驻申请，请在打手管理审核。', [status('新入驻申请待审核')]),

  make('CS', NEW_ORDER, '新订单跟进', '新订单、订单待处理',
    '您的值班范围内有一笔新订单，请核对服务要求和接单进度。', [orderNo, product, status('新订单')]),
  make('CS', ORDER_STATUS, '订单进度跟进', '订单进度、服务状态',
    '您跟进的订单已开始服务，请关注后续进度。', [orderNo, product, status('已开始服务')]),
  make('CS', REFUND_STATUS, '退款 / 提现跟进', '业务处理进度、退款、提现',
    '有一笔退款正在核验，请在售后管理查看申请及处理进度。', [status('退款客服核验中')]),
  make('CS', COMPLAINT_STATUS, '投诉跟进', '订单投诉、售后待处理',
    '有一笔订单投诉待处理，请核对订单和投诉详情后跟进。', [orderNo, complaintType, status('新投诉待处理')]),
  make('CS', STAFF_REVIEW, '人员审核跟进', '资料审核、人员审核',
    '有新的打手主页资料待审核，请在有权限的审核页面查看。', [status('主页素材待审核')])
]

const defaultPairs = new Set(defaults.map(row => row.role + ':' + row.scenario))

// Staff approval is an explicit, optional scheme, never a missing default.
export function wechatRoleApplies(productId, role, scenario) {
  if (productId !== 'detla') return scenario !== 'staff_approved' || role !== 'USER'
  return defaultPairs.has(role + ':' + scenario) ||
    (scenario === 'staff_approved' && ['ADMIN', 'CS', 'PLAYER'].includes(role))
}

export function defaultWechatTemplateRows(product) {
  // Other products can implement entirely different event/variable contracts.
  if (product?.id !== 'detla') return []
  return defaults.map(row => ({ ...structuredClone(row), product_id: product.id, product_name: product.name }))
}
