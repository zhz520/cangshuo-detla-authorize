import {
  Box, ChatDotRound, Clock, Connection, CreditCard, Document, Goods, HomeFilled,
  Key, Link, Message, Monitor, Postcard, Upload, User, Wallet
} from '@element-plus/icons-vue'

const route = (id, name, icon, description, table = false) => ({ id, name, icon, description, table })

export const navigationGroups = [
  { id: 'workspace', name: '工作台', items: [
    route('overview', '运营概览', HomeFilled, '统一管理客户授权、开通流程与交付状态。'),
    route('support', '在线客服', ChatDotRound, '管理客服会话与客户入口。'),
    route('audit', '操作记录', Clock, '查看后台操作日志。', true)
  ] },
  { id: 'customers', name: '客户与项目', items: [
    route('customers', '客户管理', User, '登记客户编号与名称，与客户系统独立维护。', true),
    route('projects', '项目管理', Monitor, '管理项目维护期、支付方式和通知邮箱。'),
    route('instances', '实例接入', Connection, '登记实例、绑定域名和查看客户端版本。', true)
  ] },
  { id: 'licensing', name: '产品与授权', items: [
    route('products', '软件中心', Box, '管理软件项目和正式版仓库。'),
    route('modules', '功能与定价', Goods, '配置可购买的功能、价格和期限。', true),
    route('entitlements', '客户功能', Key, '管理客户实例的功能权益与续费。', true),
    route('licenses', '授权管理', Document, '查看已签发的授权与交付内容。', true)
  ] },
  { id: 'billing', name: '订单与支付', items: [
    route('orders', '购买订单', Postcard, '管理功能订单、收款与交付。', true),
    route('payments', '支付设置', CreditCard, '配置授权中心收款方式。')
  ] },
  { id: 'integrations', name: '服务接入', items: [
    route('wechatOpenPlatform', '微信开放平台', Link, '配置微信开放平台的第三方平台接入。'),
    route('wechatTemplates', '公众号模板', Document, '配置通知场景和默认字段映射；模板 ID 按公众号匹配。'),
    route('sms', '短信服务', ChatDotRound, '管理短信模板、套餐、计费和用量。'),
    route('usage', '实名用量账户', Wallet, '管理实名核验余额、请求与资金流水。'),
    route('mail', '邮件通知', Message, '配置发信并查看邮件发送记录。')
  ] },
  { id: 'releases', name: '版本与发布', items: [
    route('releases', '版本发布', Upload, '管理客户端版本目录与发布说明。'),
    route('serviceGroups', '服务组发布', Connection, '管理共享服务组和签发发布计划。')
  ] }
]

export const navigationItems = navigationGroups.flatMap(group =>
  group.items.map(item => ({ ...item, groupName: group.name }))
)
const pages = new Map(navigationItems.map(item => [item.id, item]))

export function pageById(id) {
  return pages.get(id) ?? pages.get('overview')
}

export function pageFromHash(hash) {
  return pageById(hash.slice(1)).id
}
