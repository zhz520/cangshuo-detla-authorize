import { semanticPlan, conversionPlan, uniqueMappedSources } from './wechat-semantic-plan.mjs'
import sourceCatalog from './wechat-notification-sources.json' with { type: 'json' }
import { createPrivateKey, createPublicKey, randomUUID, sign } from 'node:crypto'
import { chmodSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { isIP } from 'node:net'
import path from 'node:path'
import { fail, identifier, integer, text, timestamp, compareVersions } from './store.mjs'
import { ensureIdentityPackagePaymentOpenid } from './migrations/identity-package-payment-openid.mjs'
import { ensureSmsRecordsIndex } from './migrations/sms-records-index.mjs'
import { ensureWechatTemplateLibrary } from './migrations/wechat-template-library.mjs'
import { defaultWechatTemplateRows, wechatRoleApplies } from './wechat-template-defaults.mjs'
import { WechatInstanceTemplates } from './wechat-instance-templates.mjs'

export const DEFAULT_PRODUCT = 'detla'
export const stamp = () => new Date().toISOString()
export const publicReleaseText = value => String(value ?? '')
  .replace(/\[([^\]]+)\]\((?:https?:\/\/)?(?:[a-z0-9-]+\.)*github(?:usercontent)?\.com\/[^\s)]+\)/gi, '$1')
  .replace(/(?:https?:\/\/)?(?:[a-z0-9-]+\.)*github(?:usercontent)?\.com\/[^\s<>\"')]+/gi, '[内部地址已隐藏]')
const releaseNotesUrl = (productId, version, publicBase) => {
  const target = `/public/release-notes/${encodeURIComponent(productId)}/${encodeURIComponent(version)}`
  return publicBase ? new URL(target, publicBase).href : target
}
export const PAYMENT_METHODS = ['H5', 'JSAPI', 'OFFICIAL', 'NATIVE', 'APP']
const WECHAT_PAY_FIELDS = [
  {key:'appId',label:'微信应用 AppID（H5 / 小程序 / Native）',type:'text',required:false,requiredFor:['H5','JSAPI','NATIVE','APP'],help:'选择 H5、小程序、Native 或 App 支付时需要；仅开通公众号支付时可留空。'},
  {key:'officialAppId',label:'公众号支付 AppID',type:'text',required:false,requiredFor:['OFFICIAL'],help:'仅公众号支付使用，可与其他微信应用 AppID 不同。'},
  {key:'officialAppSecret',label:'公众号 AppSecret',type:'password',required:false,requiredFor:['OFFICIAL'],help:'仅用于公众号网页授权换取 OpenID，保存后不回显。'},
  {key:'officialReturnOrigin',label:'授权中心支付站点 Origin',type:'text',required:false,requiredFor:['OFFICIAL'],help:'填写授权中心收款页的 HTTPS Origin，例如 https://auth.kk520yy.com；该域名需加入公众号“网页授权域名”，并把“https://该域名/api/pay/wx/”加入微信支付商户平台的 JSAPI 支付授权目录。'},
  {key:'merchantId',label:'微信支付商户号',type:'text',required:true},
  {key:'apiV3Key',label:'API v3 密钥',type:'password',required:true,help:'微信支付商户平台 API 安全中设置的 32 字节密钥。'},
  {key:'merchantSerialNo',label:'商户证书序列号',type:'text',required:true},
  {key:'privateKeyPath',label:'商户私钥文件',type:'text',required:true,upload:'private',help:'上传微信支付商户平台下载的 apiclient_key.pem；上传后自动填写服务器受保护路径。'},
  {key:'publicKeyId',label:'微信支付公钥 ID',type:'text',required:true},
  {key:'publicKeyPath',label:'微信支付公钥文件',type:'text',required:true,upload:'public',help:'上传当前商户号在微信支付平台下载的 pub_key.pem；上传后自动填写服务器受保护路径。'},
  {key:'notifyUrl',label:'授权中心支付回调地址（Notify URL）',type:'text',required:true,placeholder:'https://auth.kk520yy.com/api/pay/wx/notify',help:'用于接收客户购买付费功能后的微信支付结果，必须填写授权中心的公网 HTTPS 地址，固定路径为 /api/pay/wx/notify。'},
  {key:'refundNotifyUrl',label:'授权中心退款回调地址（可选）',type:'text',required:false,placeholder:'https://auth.kk520yy.com/api/pay/wx/refund-notify',help:'用于授权中心处理功能订单退款结果，固定路径为 /api/pay/wx/refund-notify。'},
  {key:'h5AppName',label:'H5 支付展示名称',type:'text',required:false,help:'仅在项目开放 H5 支付时使用。'},
  {key:'h5Type',label:'H5 客户端类型（WAP/IOS/ANDROID）',type:'text',required:false,help:'普通手机浏览器使用 WAP。'}
]

function paymentCallbackUrl(value,label,expectedPath) {
  let url
  try { url=new URL(value) } catch { fail(`${label}格式不正确，请填写完整的 HTTPS 地址`) }
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)fail(`${label}必须是不含账号、参数和锚点的 HTTPS 地址`)
  if(url.pathname.replace(/\/+$/,'')!==expectedPath)fail(`${label}路径必须为 ${expectedPath}`)
  const host=url.hostname.toLowerCase().replace(/^\[|\]$/g,'')
  if(host==='localhost'||host.endsWith('.localhost')||host.endsWith('.local'))fail(`${label}必须使用公网域名`)
  const version=isIP(host)
  if(version===4){
    const [a,b]=host.split('.').map(Number)
    if(a===10||a===127||a===0||(a===169&&b===254)||(a===172&&b>=16&&b<=31)||(a===192&&b===168))fail(`${label}不能使用内网或本机 IP`)
  }
  if(version===6){
    const normalized=host.toLowerCase()
    if(normalized==='::'||normalized==='::1'||normalized.startsWith('fc')||normalized.startsWith('fd')||normalized.startsWith('fe8')||normalized.startsWith('fe9')||normalized.startsWith('fea')||normalized.startsWith('feb'))fail(`${label}不能使用内网或本机 IP`)
  }
  return url.toString()
}
export function emailAddress(value) {
  if (!/^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(String(value || '')) || value.length > 254) fail('邮箱地址格式不正确')
  return value
}
export function emailAddresses(value, {label='邮箱地址'}={}) {
  const values=(Array.isArray(value)?value:[value]).flatMap(item=>String(item??'').split(/[,;\n]+/))
  const addresses=[],seen=new Set()
  for(const candidate of values) {
    const raw=String(candidate??'').trim();if(!raw)continue
    const address=emailAddress(raw),normalized=address.toLowerCase()
    if(seen.has(normalized))continue
    seen.add(normalized);addresses.push(address)
    if(addresses.length>20)fail(`${label}最多配置 20 个`)
  }
  return addresses
}
export function repositoryName(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  const repository = raw.replace(/^https:\/\/github.com\//, '').replace(/\.git$/, '').replace(/\/$/, '')
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) fail('填写 GitHub owner/repository 仓库名称')
  return repository
}
function schemeRow({ template_id_short, keyword_names, field_suggestions, priority_display_source, ...row }) {
  return { ...row, ...(field_suggestions != null ? {mappingMode:'SEMANTIC',fieldSuggestions:JSON.parse(field_suggestions)} : {}), source:'CUSTOM', priorityDisplaySource:priority_display_source, templateIdShort:template_id_short, keywordNames:JSON.parse(keyword_names),
    fields:JSON.parse(row.fields), miniprogram:JSON.parse(row.miniprogram) }
}

function templateLibrary(shortId, names, semantic=false) {
  if (typeof shortId !== 'string' || !/^[A-Za-z0-9_-]{0,128}$/.test(shortId.trim())) fail('标准库短编号须为最多 128 位字母、数字、下划线或短横线')
  const templateIdShort = shortId.trim()
  if (!Array.isArray(names) || names.length > 20) fail('标准库关键词须为最多 20 项的有序列表')
  const keywordNames = names.map(name => {
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 64 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name))
      fail('标准库关键词须为 1 至 64 个字符的单行名称')
    return name.trim()
  })
  if (new Set(keywordNames).size !== keywordNames.length) fail('标准库关键词不能重复')
  if (keywordNames.length && !templateIdShort && !semantic) fail('配置标准库关键词时须填写短编号')
  return { templateIdShort, keywordNames }
}

export class Management {
  constructor(store) {
    this.store = store; this.db = store.db
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, repository TEXT NOT NULL, checked_at TEXT, check_error TEXT, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS github_tokens (product_id TEXT PRIMARY KEY REFERENCES products(id), token TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES customers(id), product_id TEXT NOT NULL REFERENCES products(id), name TEXT NOT NULL, maintenance_until TEXT NOT NULL, pause_policy TEXT NOT NULL DEFAULT 'PENDING', status TEXT NOT NULL DEFAULT 'ACTIVE', notification_email TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS release_catalog (product_id TEXT NOT NULL REFERENCES products(id), version TEXT NOT NULL, channel TEXT NOT NULL, notes TEXT NOT NULL, source_url TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, published_at TEXT, items TEXT NOT NULL DEFAULT '[]', assets TEXT NOT NULL DEFAULT '[]', origin TEXT NOT NULL DEFAULT 'MANUAL', PRIMARY KEY(product_id,version));
      CREATE TABLE IF NOT EXISTS maintenance_licenses (instance_id TEXT PRIMARY KEY REFERENCES instances(id), envelope TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS mail_settings (id INTEGER PRIMARY KEY CHECK(id=1), config TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS mail_queue (id TEXT PRIMARY KEY, dedupe_key TEXT NOT NULL UNIQUE, project_id TEXT, event TEXT NOT NULL, recipient TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'PENDING', attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at TEXT NOT NULL, last_error TEXT, created_at TEXT NOT NULL, sent_at TEXT);
      CREATE TABLE IF NOT EXISTS project_status_history (project_id TEXT PRIMARY KEY REFERENCES projects(id), status TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS payment_providers (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, config_schema TEXT NOT NULL, config TEXT NOT NULL DEFAULT '{}', enabled INTEGER NOT NULL DEFAULT 0, methods TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS checkout_sessions (token_hash TEXT PRIMARY KEY, order_id TEXT NOT NULL UNIQUE REFERENCES orders(id), expires_at INTEGER NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS online_payments (id TEXT PRIMARY KEY, order_id TEXT NOT NULL UNIQUE REFERENCES orders(id), out_trade_no TEXT NOT NULL UNIQUE, method TEXT NOT NULL, openid TEXT, prepay_id TEXT, transaction_id TEXT UNIQUE, amount_cents INTEGER NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, paid_at TEXT);
      CREATE TABLE IF NOT EXISTS service_accounts (instance_id TEXT PRIMARY KEY REFERENCES instances(id), balance_cents INTEGER NOT NULL DEFAULT 0, reserved_cents INTEGER NOT NULL DEFAULT 0, billing_mode TEXT NOT NULL DEFAULT 'HYBRID', unit_price_cents INTEGER NOT NULL DEFAULT 100, status TEXT NOT NULL DEFAULT 'ACTIVE', updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS service_ledger (id TEXT PRIMARY KEY, instance_id TEXT NOT NULL, type TEXT NOT NULL, amount_cents INTEGER NOT NULL, balance_after INTEGER NOT NULL, reference TEXT, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS verification_requests (id TEXT PRIMARY KEY, instance_id TEXT NOT NULL, idempotency_key TEXT NOT NULL, subject_hash TEXT NOT NULL, status TEXT NOT NULL, billing_mode TEXT NOT NULL DEFAULT 'METERED', package_balance_id TEXT, price_cents INTEGER NOT NULL, result TEXT, provider_request_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(instance_id,idempotency_key));
      CREATE TABLE IF NOT EXISTS identity_package_products (id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, verification_count INTEGER NOT NULL, price_cents INTEGER NOT NULL, validity_days INTEGER NOT NULL, credit_cents INTEGER NOT NULL DEFAULT 0, scope_type TEXT NOT NULL DEFAULT 'GLOBAL', scope_id TEXT, status TEXT NOT NULL DEFAULT 'DRAFT', sort INTEGER NOT NULL DEFAULT 0, description TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS identity_package_balances (id TEXT PRIMARY KEY, instance_id TEXT NOT NULL REFERENCES instances(id), package_product_id TEXT NOT NULL REFERENCES identity_package_products(id), total_count INTEGER NOT NULL, remaining_count INTEGER NOT NULL, reserved_count INTEGER NOT NULL DEFAULT 0, valid_from TEXT NOT NULL, valid_until TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'ACTIVE', source_type TEXT NOT NULL DEFAULT 'MANUAL', source_order_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS identity_package_orders (id TEXT PRIMARY KEY, instance_id TEXT NOT NULL REFERENCES instances(id), package_product_id TEXT NOT NULL REFERENCES identity_package_products(id), package_name TEXT NOT NULL DEFAULT '', verification_count INTEGER NOT NULL DEFAULT 0, validity_days INTEGER NOT NULL DEFAULT 0, amount_cents INTEGER NOT NULL, credit_cents INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'UNPAID', payment_reference TEXT, paid_at TEXT, granted_at TEXT, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS identity_package_checkout_sessions (token_hash TEXT PRIMARY KEY, package_order_id TEXT NOT NULL REFERENCES identity_package_orders(id), expires_at INTEGER NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS identity_package_payments (id TEXT PRIMARY KEY, package_order_id TEXT NOT NULL UNIQUE REFERENCES identity_package_orders(id), out_trade_no TEXT NOT NULL UNIQUE, method TEXT NOT NULL, openid TEXT, prepay_id TEXT, transaction_id TEXT UNIQUE, amount_cents INTEGER NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, paid_at TEXT);
      CREATE TABLE IF NOT EXISTS sms_provider_settings (id INTEGER PRIMARY KEY CHECK(id=1), endpoint TEXT NOT NULL DEFAULT 'dysmsapi.aliyuncs.com', access_key_id TEXT NOT NULL DEFAULT '', access_key_secret_cipher TEXT NOT NULL DEFAULT '', default_sign_name TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 0, timeout_ms INTEGER NOT NULL DEFAULT 8000, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS identity_provider_settings(id INTEGER PRIMARY KEY CHECK(id=1), provider TEXT NOT NULL DEFAULT 'CUSTOM', endpoint TEXT NOT NULL DEFAULT '', token_cipher TEXT NOT NULL DEFAULT '', secret_id TEXT NOT NULL DEFAULT '', secret_key_cipher TEXT NOT NULL DEFAULT '', region TEXT NOT NULL DEFAULT 'ap-guangzhou', aliyun_access_key_id TEXT NOT NULL DEFAULT '', aliyun_access_key_cipher TEXT NOT NULL DEFAULT '', tencent_secret_id TEXT NOT NULL DEFAULT '', tencent_secret_key_cipher TEXT NOT NULL DEFAULT '', tencent_region TEXT NOT NULL DEFAULT 'ap-guangzhou', enabled INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS sms_templates (id TEXT PRIMARY KEY, template_key TEXT NOT NULL UNIQUE, name TEXT NOT NULL, scene TEXT NOT NULL, sign_name TEXT NOT NULL DEFAULT '', provider_template_code TEXT NOT NULL DEFAULT '', variables_schema TEXT NOT NULL DEFAULT '[]', billing_units INTEGER NOT NULL DEFAULT 1, billable INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'DRAFT', min_client_version TEXT NOT NULL DEFAULT '1.16.5', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sms_accounts (project_id TEXT PRIMARY KEY REFERENCES projects(id), billing_mode TEXT NOT NULL DEFAULT 'HYBRID', unit_price_cents INTEGER NOT NULL DEFAULT 5, daily_limit INTEGER NOT NULL DEFAULT 0, monthly_limit INTEGER NOT NULL DEFAULT 0, low_balance_cents INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sms_wallets (project_id TEXT PRIMARY KEY REFERENCES projects(id), balance_cents INTEGER NOT NULL DEFAULT 0, reserved_cents INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sms_ledger (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, instance_id TEXT, request_id TEXT, type TEXT NOT NULL, amount_cents INTEGER NOT NULL, balance_after_cents INTEGER NOT NULL, package_balance_id TEXT, operator TEXT, note TEXT, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sms_package_products (id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, message_count INTEGER NOT NULL, price_cents INTEGER NOT NULL, validity_days INTEGER NOT NULL, credit_cents INTEGER NOT NULL DEFAULT 0, scope_type TEXT NOT NULL DEFAULT 'GLOBAL', scope_id TEXT, status TEXT NOT NULL DEFAULT 'DRAFT', sort INTEGER NOT NULL DEFAULT 0, description TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sms_package_balances (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), package_product_id TEXT NOT NULL REFERENCES sms_package_products(id), total_count INTEGER NOT NULL, remaining_count INTEGER NOT NULL, reserved_count INTEGER NOT NULL DEFAULT 0, valid_from TEXT NOT NULL, valid_until TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'ACTIVE', source_type TEXT NOT NULL DEFAULT 'MANUAL', source_order_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sms_requests (id TEXT PRIMARY KEY, instance_id TEXT NOT NULL, project_id TEXT NOT NULL, request_key TEXT NOT NULL, template_id TEXT NOT NULL, scene TEXT NOT NULL, phone_hash TEXT NOT NULL, phone_masked TEXT NOT NULL, variables_digest TEXT NOT NULL, billing_mode TEXT NOT NULL, billing_status TEXT NOT NULL, billing_units INTEGER NOT NULL DEFAULT 1, unit_price_cents INTEGER NOT NULL DEFAULT 0, charge_cents INTEGER NOT NULL DEFAULT 0, package_balance_id TEXT, status TEXT NOT NULL, provider_request_id TEXT, provider_message_id TEXT, error_code TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, completed_at TEXT, UNIQUE(instance_id,request_key));
      CREATE TABLE IF NOT EXISTS sms_client_credentials (instance_id TEXT PRIMARY KEY REFERENCES instances(id), secret_cipher TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'ACTIVE', created_at TEXT NOT NULL, rotated_at TEXT, last_used_at TEXT);
      CREATE TABLE IF NOT EXISTS sms_package_orders (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), package_product_id TEXT NOT NULL REFERENCES sms_package_products(id), package_name TEXT NOT NULL DEFAULT '', message_count INTEGER NOT NULL DEFAULT 0, validity_days INTEGER NOT NULL DEFAULT 0, amount_cents INTEGER NOT NULL, credit_cents INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'UNPAID', payment_reference TEXT, paid_at TEXT, granted_at TEXT, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sms_package_checkout_sessions (token_hash TEXT PRIMARY KEY, package_order_id TEXT NOT NULL REFERENCES sms_package_orders(id), expires_at INTEGER NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sms_package_payments (id TEXT PRIMARY KEY, package_order_id TEXT NOT NULL UNIQUE REFERENCES sms_package_orders(id), out_trade_no TEXT NOT NULL UNIQUE, method TEXT NOT NULL, openid TEXT, prepay_id TEXT, transaction_id TEXT UNIQUE, amount_cents INTEGER NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, paid_at TEXT);
      CREATE TABLE IF NOT EXISTS sms_request_nonces (instance_id TEXT NOT NULL, nonce TEXT NOT NULL, expires_at INTEGER NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(instance_id,nonce));
      CREATE TABLE IF NOT EXISTS wechat_template_schemes (id TEXT PRIMARY KEY, product_id TEXT NOT NULL REFERENCES products(id), role TEXT NOT NULL, scenario TEXT NOT NULL, name TEXT NOT NULL, template_hint TEXT NOT NULL DEFAULT '', fields TEXT NOT NULL, url TEXT NOT NULL DEFAULT '', miniprogram TEXT NOT NULL DEFAULT '{}', version INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'DRAFT', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(product_id,role,scenario));
      CREATE INDEX IF NOT EXISTS idx_sms_requests_project_status_time ON sms_requests(project_id,status,created_at);
      CREATE INDEX IF NOT EXISTS idx_sms_ledger_project_time ON sms_ledger(project_id,created_at);
    `)
    for (const [table, column, definition] of [['instances','project_id','TEXT REFERENCES projects(id)'], ['modules','product_id',"TEXT NOT NULL DEFAULT 'detla'"], ['projects','payment_provider',"TEXT NOT NULL DEFAULT ''"], ['projects','payment_methods',"TEXT NOT NULL DEFAULT '[]'"], ['projects','deposit_amount_cents','INTEGER'], ['projects','balance_amount_cents','INTEGER'], ['projects','contract_note',"TEXT NOT NULL DEFAULT ''"], ['service_accounts','billing_mode',"TEXT NOT NULL DEFAULT 'HYBRID'"], ['service_accounts','unit_price_cents','INTEGER NOT NULL DEFAULT 100'], ['verification_requests','billing_mode',"TEXT NOT NULL DEFAULT 'METERED'"], ['verification_requests','package_balance_id','TEXT'], ['verification_requests','provider_request_id','TEXT'], ['identity_provider_settings','provider',"TEXT NOT NULL DEFAULT 'CUSTOM'"], ['identity_provider_settings','secret_id',"TEXT NOT NULL DEFAULT ''"], ['identity_provider_settings','secret_key_cipher',"TEXT NOT NULL DEFAULT ''"], ['identity_provider_settings','region',"TEXT NOT NULL DEFAULT 'ap-guangzhou'"], ['identity_provider_settings','aliyun_access_key_id',"TEXT NOT NULL DEFAULT ''"], ['identity_provider_settings','aliyun_access_key_cipher',"TEXT NOT NULL DEFAULT ''"], ['identity_provider_settings','tencent_secret_id',"TEXT NOT NULL DEFAULT ''"], ['identity_provider_settings','tencent_secret_key_cipher',"TEXT NOT NULL DEFAULT ''"], ['identity_provider_settings','tencent_region',"TEXT NOT NULL DEFAULT 'ap-guangzhou'"], ['identity_package_orders','package_name',"TEXT NOT NULL DEFAULT ''"], ['identity_package_orders','verification_count','INTEGER NOT NULL DEFAULT 0'], ['identity_package_orders','validity_days','INTEGER NOT NULL DEFAULT 0'], ['identity_package_products','credit_cents','INTEGER NOT NULL DEFAULT 0'], ['identity_package_orders','credit_cents','INTEGER NOT NULL DEFAULT 0'], ['sms_provider_settings','receipt_secret_cipher',"TEXT NOT NULL DEFAULT ''"], ['sms_package_orders','package_name',"TEXT NOT NULL DEFAULT ''"], ['sms_package_orders','message_count','INTEGER NOT NULL DEFAULT 0'], ['sms_package_orders','validity_days','INTEGER NOT NULL DEFAULT 0'], ['sms_package_products','credit_cents','INTEGER NOT NULL DEFAULT 0'], ['sms_package_orders','credit_cents','INTEGER NOT NULL DEFAULT 0']]) {
      if (!this.db.prepare(`PRAGMA table_info(${table})`).all().some(row => row.name === column)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
    }
    this.db.prepare("UPDATE identity_provider_settings SET tencent_secret_id=secret_id,tencent_secret_key_cipher=secret_key_cipher,tencent_region=region WHERE provider='TENCENT_FACEID' AND tencent_secret_id='' AND secret_id<>''").run()
    ensureSmsRecordsIndex(this.db)
    ensureWechatTemplateLibrary(this.db)
    this.wechatInstanceTemplates = new WechatInstanceTemplates(this.db)
    this.wechatInstanceTemplates.ensureSchema()
    ensureIdentityPackagePaymentOpenid(this.db)
    store.transaction(() => {
      this.db.prepare('INSERT OR IGNORE INTO products(id,name,kind,repository,created_at) VALUES (?,?,?,?,?)').run(DEFAULT_PRODUCT,'电竞业务系统','WEB','zhz520/cangshuo-detla',stamp())
      this.db.prepare("INSERT OR IGNORE INTO modules(id,name,description,price_cents,term_days,status,min_version,product_id) VALUES (?,?,?,?,?,?,?,?)").run('official_wechat_notifications','公众号模板通知','公众号账号绑定及新订单、接单、订单完成、素材审核和提现审核模板通知。',10000,365,'ACTIVE','1.3.5',DEFAULT_PRODUCT)
      this.db.prepare("INSERT OR IGNORE INTO modules(id,name,description,price_cents,term_days,status,min_version,product_id) VALUES (?,?,?,?,?,?,?,?)").run('identity_verification','实名认证','用户实名资料提交、人工审核、状态回显与隐私删除。',2000,365,'ACTIVE','1.4.0',DEFAULT_PRODUCT)
      this.db.prepare("INSERT OR IGNORE INTO modules(id,name,description,price_cents,term_days,status,min_version,product_id) VALUES (?,?,?,?,?,?,?,?)").run('email_notifications','邮件通知','通过客户自有 SMTP 邮箱接收新订单、接单、订单完结、提现、售后和打手审核等重要通知。',5000,365,'ACTIVE','1.4.2',DEFAULT_PRODUCT)
      this.db.prepare("INSERT OR IGNORE INTO modules(id,name,description,price_cents,term_days,status,min_version,product_id) VALUES (?,?,?,?,?,?,?,?)").run('player_directory_layouts','打手列表多布局','购买启用后可切换打手列表的图文卡片、详情列表和紧凑列表布局。',500,365,'ACTIVE','1.5.0',DEFAULT_PRODUCT)
      this.db.prepare("INSERT OR IGNORE INTO modules(id,name,description,price_cents,term_days,status,min_version,product_id) VALUES (?,?,?,?,?,?,?,?)").run('theme_neumorphism','柔光拟态主题','网页端主题商店商品；客户购买后在后台启用，授权到期自动回退默认主题。',null,365,'DRAFT','1.15.0',DEFAULT_PRODUCT)
      for (const instance of this.db.prepare('SELECT * FROM instances WHERE project_id IS NULL').all()) {
        const projectId = randomUUID()
        this.db.prepare('INSERT INTO projects(id,customer_id,product_id,name,maintenance_until,created_at) VALUES (?,?,?,?,?,?)').run(projectId,instance.customer_id,DEFAULT_PRODUCT,instance.name,instance.maintenance_until,stamp())
        this.db.prepare('UPDATE instances SET project_id=? WHERE id=?').run(projectId,instance.id)
      }
      if (!this.db.prepare("SELECT value FROM metadata WHERE key='release_catalog_migrated'").get()) {
        this.db.exec("INSERT OR IGNORE INTO release_catalog(product_id,version,channel,notes,source_url,status,created_at,published_at) SELECT 'detla',version,channel,notes,source_url,status,created_at,published_at FROM releases")
        this.db.prepare('INSERT INTO metadata VALUES (?,?)').run('release_catalog_migrated','1')
      }
      this.db.prepare("UPDATE plugins SET status='RETIRED' WHERE id IN ('aliyun_sms','wechat_miniapp')").run()
      this.db.prepare('INSERT OR IGNORE INTO sms_provider_settings(id,endpoint,updated_at) VALUES (1,?,?)').run('dysmsapi.aliyuncs.com',stamp())
      this.db.prepare('INSERT OR IGNORE INTO payment_providers(id,name,description,config_schema,config,enabled,methods,updated_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)').run('wechat_pay','微信支付','客户购买付费功能时由授权中心统一收款，项目可独立开放一种或多种支付方式。',JSON.stringify(WECHAT_PAY_FIELDS),'{}',0,JSON.stringify(['H5','JSAPI']),stamp(),stamp())
      this.db.prepare("UPDATE payment_providers SET description=?,config_schema=? WHERE id='wechat_pay'").run('客户购买付费功能时由授权中心统一收款，项目可独立开放一种或多种支付方式。',JSON.stringify(WECHAT_PAY_FIELDS))
      const provider=this.db.prepare("SELECT config FROM payment_providers WHERE id='wechat_pay'").get()
      if(provider?.config==='{}') {
        const legacy=this.db.prepare("SELECT ip.config,ip.enabled FROM instance_plugins ip WHERE ip.plugin_id='wechat_pay' AND ip.config<>'{}' ORDER BY ip.updated_at DESC LIMIT 1").get()
        if(legacy)try {
          const legacyConfig=JSON.parse(legacy.config),methods=Array.isArray(legacyConfig.paymentMethods)?legacyConfig.paymentMethods:['H5','JSAPI'];delete legacyConfig.paymentMethods
          this.db.prepare("UPDATE payment_providers SET config=?,enabled=?,methods=?,updated_at=? WHERE id='wechat_pay'").run(JSON.stringify(legacyConfig),legacy.enabled?1:0,JSON.stringify(methods),stamp())
        }catch {}
      }
    })
  }
  signed(format, claims) {
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url')
    return {format,payload,signature:sign(null,Buffer.from(format+'.'+payload),this.store.key).toString('base64url')}
  }
  projectStatus(project, at = Date.now()) {
    return project.status !== 'ACTIVE' ? 'PAUSED' : Date.parse(project.maintenance_until) <= at ? 'EXPIRED' : 'ACTIVE'
  }
  lists() {
    const products = this.db.prepare('SELECT p.*,EXISTS(SELECT 1 FROM github_tokens t WHERE t.product_id=p.id) AS token_configured FROM products p ORDER BY created_at').all()
    const projects = this.db.prepare('SELECT p.*,c.name AS customer_name,s.name AS product_name,s.kind,s.repository,pay.name AS payment_provider_name,pay.enabled AS payment_provider_enabled FROM projects p JOIN customers c ON c.id=p.customer_id JOIN products s ON s.id=p.product_id LEFT JOIN payment_providers pay ON pay.id=p.payment_provider ORDER BY p.created_at DESC').all().map(row => ({...row,payment_methods:JSON.parse(row.payment_methods||'[]'),contract_total_cents:row.deposit_amount_cents==null&&row.balance_amount_cents==null?null:(row.deposit_amount_cents||0)+(row.balance_amount_cents||0),effective_status:this.projectStatus(row)}))
    const releases = this.db.prepare('SELECT r.*,p.name AS product_name FROM release_catalog r JOIN products p ON p.id=r.product_id ORDER BY r.published_at DESC,r.created_at DESC').all().map(row => ({...row,items:JSON.parse(row.items),assets:JSON.parse(row.assets)}))
    const latestByProduct=new Map()
    for(const release of releases)if(release.channel==='stable'&&release.status==='PUBLISHED'&&(!latestByProduct.has(release.product_id)||compareVersions(release.version,latestByProduct.get(release.product_id))>0))latestByProduct.set(release.product_id,release.version)
    const instances = this.db.prepare('SELECT i.*,c.name AS customer_name,p.name AS project_name,p.product_id,p.pause_policy,p.payment_provider,p.payment_methods,p.status AS project_status,p.maintenance_until AS project_maintenance_until FROM instances i JOIN customers c ON c.id=i.customer_id JOIN projects p ON p.id=i.project_id ORDER BY i.created_at DESC').all().map(row => {
      const latest = latestByProduct.get(row.product_id) || null
      return {...row,maintenance_until:row.project_maintenance_until,domains:JSON.parse(row.domains),payment_methods:JSON.parse(row.payment_methods||'[]'),latest_version:latest,update_available:!!(latest && row.client_version && compareVersions(latest,row.client_version)>0)}
    })
    return {products,projects,releases,instances,wechatTemplateSchemes:this.wechatTemplateSchemes(),paymentProviders:this.paymentProviders(),mailSettings:this.mailSettings(),mailQueue:this.db.prepare('SELECT id,project_id,event,recipient,subject,status,attempts,next_attempt_at,last_error,created_at,sent_at FROM mail_queue ORDER BY created_at DESC LIMIT 200').all()}
  }
  wechatTemplateSchemes(productId = null) {
    const select = 'SELECT s.*,p.name AS product_name FROM wechat_template_schemes s JOIN products p ON p.id=s.product_id'
    const stored = productId ? this.db.prepare(select+' WHERE s.product_id=?').all(productId) : this.db.prepare(select).all()
    const rows = stored.map(schemeRow)
    if (!productId || productId === DEFAULT_PRODUCT) {
      const product = this.db.prepare('SELECT id,name FROM products WHERE id=?').get(DEFAULT_PRODUCT)
      // Resolve precedence before filtering to ACTIVE. Drafts and explicit stops both shadow the default.
      const overridden = new Set(stored.filter(row=>row.product_id===DEFAULT_PRODUCT).map(row=>row.role+':'+row.scenario))
      rows.push(...defaultWechatTemplateRows(product).filter(row=>!overridden.has(row.role+':'+row.scenario)))
    }
    return rows.sort((a,b)=>a.product_id.localeCompare(b.product_id)||a.role.localeCompare(b.role)||a.scenario.localeCompare(b.scenario))
  }
  wechatTemplateScheme(id) {
    const row=this.db.prepare('SELECT * FROM wechat_template_schemes WHERE id=?').get(id)
    return row ? schemeRow(row) : null
  }
  clientWechatTemplates(productId, instanceId) {
    const schemes = this.wechatTemplateSchemes(productId).filter(row=>row.status==='ACTIVE').map(row=>({
      id:row.id,role:row.role,scenario:row.scenario,name:row.name,templateHint:row.template_hint,fields:row.fields,
      templateIdShort:row.templateIdShort,keywordNames:row.keywordNames,priorityDisplaySource:row.priorityDisplaySource,
      url:row.url,miniprogram:row.miniprogram,version:row.version,source:row.source,
      ...(row.mappingMode==='SEMANTIC'?{mappingMode:'SEMANTIC',fieldSuggestions:row.fieldSuggestions}:{}),
      ...(row.source==='DEFAULT'?{example:row.example,fieldSuggestions:row.fieldSuggestions}:{})
    }))
    return {version:1,schemes:this.wechatInstanceTemplates.apply(instanceId,productId,schemes)
      .filter(row => wechatRoleApplies(productId, row.role, row.scenario))}
  }
  createWechatTemplateScheme(body, actor) {
    if(identifier(body.productId || DEFAULT_PRODUCT,'软件编号')===DEFAULT_PRODUCT && body.mappingMode!=='SEMANTIC')
      fail('新增电竞方案须选择关键词、微信类型和系统数据源')
    return this.saveWechatTemplateScheme(body,actor)
  }
  saveWechatTemplateScheme(body, actor, id = null) {
    const productId = identifier(body.productId || DEFAULT_PRODUCT, '软件编号')
    if (!this.db.prepare('SELECT id FROM products WHERE id=?').get(productId)) fail('软件不存在',404)
    const role = String(body.role || '').trim().toUpperCase()
    if (!['USER','PLAYER','ADMIN','CS'].includes(role)) fail('通知角色不正确')
    const scenario = String(body.scenario || '').trim().toLowerCase()
    if (!['new_order','order_status','refund_status','complaint_status','staff_review','staff_approved'].includes(scenario)) fail('通知场景不正确')
    const name = text(body.name, '模板方案名称', 80)
    const templateHint = String(body.templateHint || '').trim()
    if (templateHint.length > 160) fail('微信模板标题提示最多 160 字符')
    const status = String(body.status || 'DRAFT').toUpperCase()
    if (!['DRAFT','ACTIVE','DISABLED'].includes(status)) fail('模板方案状态不正确')
    if (productId === 'detla' && !(id && status === 'DISABLED') && !wechatRoleApplies(productId,role,scenario))
      fail('人员审核只供管理员、客服或打手，不能为客户角色配置')
    const semantic=body.mappingMode==='SEMANTIC'
    if (body.mappingMode !== undefined && !semantic || semantic && productId !== 'detla' || !semantic && body.fieldSuggestions !== undefined) fail('不支持此映射模式')
    const url = String(body.url || '').trim()
    if (url) this.wechatTemplateUrl(url)
    let miniprogram = body.miniprogram && typeof body.miniprogram === 'object' && !Array.isArray(body.miniprogram) ? body.miniprogram : {}
    const miniAppId = String(miniprogram.appid || '').trim(), miniPagepath = String(miniprogram.pagepath || '').trim()
    if (miniAppId || miniPagepath) {
      if (!/^[A-Za-z0-9_-]{2,64}$/.test(miniAppId) || !miniPagepath || miniPagepath.length > 200) fail('小程序 AppID 和页面路径需要同时填写且格式正确')
      miniprogram = {appid:miniAppId,pagepath:miniPagepath}
    } else miniprogram = {}
    return this.store.transaction(() => {
      const current = id ? this.db.prepare('SELECT * FROM wechat_template_schemes WHERE id=?').get(id) : null
      if (id && !current) fail('模板方案不存在',404)
      if (current && (current.product_id!==productId || current.role!==role || current.scenario!==scenario))
        fail('已保存方案不能更改软件、角色或场景，请新建方案',409)
      if(current && (current.field_suggestions != null)!==semantic) fail('不能直接切换映射模式，请使用转换预览',409)
      if(current && (semantic || body.expectedVersion!==undefined) && current.version!==body.expectedVersion) fail('版本已变化，请重新加载',409)
      const fields = this.wechatTemplateFields(body.fields === undefined && current ? JSON.parse(current.fields) : body.fields ?? {}, semantic || status === 'DISABLED', productId)
      if (semantic && Object.keys(fields).length) fail('语义方案不能包含固定变量名')
      const duplicate = this.db.prepare('SELECT id FROM wechat_template_schemes WHERE product_id=? AND role=? AND scenario=? AND id<>?').get(productId,role,scenario,id||'')
      if (duplicate) fail('该软件、角色和场景已经有模板方案',409)
      const {templateIdShort,keywordNames} = templateLibrary(
        body.templateIdShort === undefined ? current?.template_id_short ?? '' : body.templateIdShort,
        body.keywordNames === undefined ? JSON.parse(current?.keyword_names ?? '[]') : body.keywordNames, semantic)
      let suggestions=null
      if(semantic){try{suggestions=semanticPlan(keywordNames,body.fieldSuggestions,sourceCatalog)}catch(e){fail(e.message)}}
      const priority = body.priorityDisplaySource === undefined ? current?.priority_display_source ?? '' : body.priorityDisplaySource
      const sources = semantic ? suggestions.map(field => field.source) : Object.values(fields)
      const approvalSources = sources.filter(source => ['approvalOperator','approvalTime'].includes(source))
      if (scenario === 'staff_approved') {
        if (productId !== DEFAULT_PRODUCT || !semantic || role === 'USER' || suggestions.length !== 2 ||
            !suggestions.some(item => item.label === '审批人' && item.source === 'approvalOperator' && item.type === 'thing') ||
            !suggestions.some(item => item.label === '审批时间' && item.source === 'approvalTime' && item.type === 'time'))
          fail('入驻审批通过方案仅支持管理员、客服或打手，且须按实际模板映射审批人和审批时间')
      } else if (templateIdShort === '52838' || approvalSources.length) {
        fail('审批通过模板 52838 不能用于其他事件，请改选「入驻审批通过」场景')
      }
      if (priority !== '' && !uniqueMappedSources(sources).includes(priority)) fail('优先展示字段必须是本方案中只映射一次的系统数据源')
      const nextId = id || randomUUID(), version = current ? current.version + 1 : 1
      this.db.prepare(`INSERT INTO wechat_template_schemes(id,product_id,role,scenario,name,template_hint,template_id_short,keyword_names,field_suggestions,priority_display_source,fields,url,miniprogram,version,status,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET priority_display_source=excluded.priority_display_source,field_suggestions=excluded.field_suggestions,name=excluded.name,template_hint=excluded.template_hint,template_id_short=excluded.template_id_short,keyword_names=excluded.keyword_names,fields=excluded.fields,url=excluded.url,miniprogram=excluded.miniprogram,version=excluded.version,status=excluded.status,updated_at=excluded.updated_at`)
        .run(nextId,productId,role,scenario,name,templateHint,templateIdShort,JSON.stringify(keywordNames),semantic ? JSON.stringify(suggestions) : null,priority,JSON.stringify(fields),url,JSON.stringify(miniprogram),version,status,current?.created_at||stamp(),stamp())
      this.store.audit(actor,current?'UPDATE_WECHAT_TEMPLATE_SCHEME':'CREATE_WECHAT_TEMPLATE_SCHEME',nextId,{productId,role,scenario,version,status})
      return this.wechatTemplateScheme(nextId)
    })
  }
  convertWechatTemplateScheme(id, body, actor) {
    if(!body || Object.keys(body).sort().join(',')!=='confirmed,expectedVersion,preview' || body.confirmed!==true) fail('须明确确认当前转换预览')
    return this.store.transaction(()=>{
      const row=this.wechatTemplateScheme(id)
      if(!row) fail('模板方案不存在',404)
      if(row.product_id!=='detla' || row.mappingMode || row.version!==body.expectedVersion) fail('方案或版本已变化，请重新预览',409)
      let plan
      try { plan=conversionPlan(row.fields,body.preview,sourceCatalog) } catch(e){fail(e.message)}
      this.db.prepare("UPDATE wechat_template_schemes SET fields='{}',field_suggestions=?,keyword_names=?,version=version+1,updated_at=? WHERE id=? AND version=?")
        .run(JSON.stringify(plan.fieldSuggestions),JSON.stringify(plan.keywordNames),stamp(),id,row.version)
      this.store.audit(actor,'CONVERT_WECHAT_TEMPLATE_SCHEME',id,{version:row.version+1,count:plan.keywordNames.length})
      return this.wechatTemplateScheme(id)
    })
  }
  deleteWechatTemplateScheme(id, actor) {
    const row = this.db.prepare('SELECT * FROM wechat_template_schemes WHERE id=?').get(id)
    if (!row) fail('模板方案不存在',404)
    return this.store.transaction(() => {
      this.db.prepare('DELETE FROM wechat_template_schemes WHERE id=?').run(id)
      this.store.audit(actor,'DELETE_WECHAT_TEMPLATE_SCHEME',id,{productId:row.product_id,role:row.role,scenario:row.scenario})
      return {id}
    })
  }
  _ensureActivatableWechatScheme(row) {
    if (row.product_id === 'detla' && !wechatRoleApplies(row.product_id,row.role,row.scenario))
      fail('人员审核只供管理员、客服或打手，不能向客户角色发布')
    if (row.field_suggestions != null) {
      let keywordNames = [], suggestions = []
      try {
        keywordNames = JSON.parse(row.keyword_names || '[]')
        suggestions = JSON.parse(row.field_suggestions)
      } catch { fail('至少配置一个有效字段映射后才能发布') }
      if (!Array.isArray(suggestions) || !suggestions.length) fail('至少配置一个有效字段映射后才能发布')
      try { semanticPlan(keywordNames, suggestions, sourceCatalog) } catch { fail('至少配置一个有效字段映射后才能发布') }
      return
    }
    let fields = {}
    try { fields = JSON.parse(row.fields || '{}') } catch { fields = {} }
    if (!fields || typeof fields !== 'object' || Array.isArray(fields) || !Object.keys(fields).length)
      fail('至少配置一个字段映射后才能发布')
  }
  setWechatTemplateSchemeStatus(id, body, actor) {
    const status = String(body?.status || '').trim().toUpperCase()
    if (!['DRAFT', 'ACTIVE', 'DISABLED'].includes(status)) fail('模板方案状态不正确')
    const expectedVersion = body?.expectedVersion
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) fail('请提供有效的当前方案版本号')
    return this.store.transaction(() => {
      const current = this.db.prepare('SELECT * FROM wechat_template_schemes WHERE id=?').get(id)
      if (!current) fail('模板方案不存在', 404)
      if (current.version !== expectedVersion) fail('版本已变化，请重新加载', 409)
      if (status === 'ACTIVE') this._ensureActivatableWechatScheme(current)
      if (current.status === status) return this.wechatTemplateScheme(id)
      const nowStamp = stamp()
      const result = this.db.prepare('UPDATE wechat_template_schemes SET status=?,version=version+1,updated_at=? WHERE id=? AND version=?')
        .run(status, nowStamp, id, expectedVersion)
      if (result.changes !== 1) fail('版本已变化，请重新加载', 409)
      this.store.audit(actor, 'UPDATE_WECHAT_TEMPLATE_SCHEME_STATUS', id, {
        productId: current.product_id, role: current.role, scenario: current.scenario,
        fromStatus: current.status, toStatus: status, version: current.version + 1
      })
      return this.wechatTemplateScheme(id)
    })
  }
  batchWechatTemplateSchemes(body, actor) {
    const action = String(body?.action || '').trim().toUpperCase()
    if (!['PUBLISH', 'DRAFT', 'DISABLE', 'DELETE'].includes(action)) fail('不支持的批量操作类型')
    const items = body?.items
    if (!Array.isArray(items) || !items.length || items.length > 50) fail('请选择 1 至 50 项自定义方案后再操作')
    const normalized = [], seenIds = new Set()
    for (const raw of items) {
      const item = typeof raw === 'string' ? { id: raw } : raw
      const id = String(item?.id || '').trim()
      if (id.startsWith('default:')) fail('系统默认方案不能直接批量操作，请先复制或自定义')
      if (!/^[0-9a-f-]{36}$/i.test(id)) fail('包含无效的模板方案编号')
      if (seenIds.has(id)) fail('批量请求包含重复方案')
      if (item?.expectedVersion !== undefined && (!Number.isSafeInteger(item.expectedVersion) || item.expectedVersion < 1))
        fail('版本号格式不正确')
      seenIds.add(id)
      normalized.push({ id, expectedVersion: item?.expectedVersion })
    }
    const targetStatus = { PUBLISH: 'ACTIVE', DRAFT: 'DRAFT', DISABLE: 'DISABLED' }[action]
    return this.store.transaction(() => {
      const updated = []
      const nowStamp = stamp()
      for (const item of normalized) {
        const current = this.db.prepare('SELECT * FROM wechat_template_schemes WHERE id=?').get(item.id)
        if (!current) fail('模板方案不存在', 404)
        if (item.expectedVersion !== undefined && current.version !== item.expectedVersion)
          fail('版本已变化，请重新加载', 409)
        if (action === 'DELETE') {
          this.db.prepare('DELETE FROM wechat_template_schemes WHERE id=?').run(item.id)
          continue
        }
        if (targetStatus === 'ACTIVE') this._ensureActivatableWechatScheme(current)
        if (current.status !== targetStatus) {
          const result = this.db.prepare('UPDATE wechat_template_schemes SET status=?,version=version+1,updated_at=? WHERE id=? AND version=?')
            .run(targetStatus, nowStamp, item.id, current.version)
          if (result.changes !== 1) fail('版本已变化，请重新加载', 409)
        }
        updated.push(this.wechatTemplateScheme(item.id))
      }
      const ids = normalized.map(item => item.id)
      this.store.audit(actor, 'BATCH_WECHAT_TEMPLATE_SCHEMES', action, { action, count: ids.length, ids })
      return { action, affected: ids.length, ids, updated }
    })
  }
  importWechatTemplateSchemes(body, actor) {
    const mode = String(body?.mode || 'CREATE_ONLY').trim().toUpperCase()
    if (!['CREATE_ONLY', 'UPSERT'].includes(mode)) fail('导入模式仅支持 CREATE_ONLY 或 UPSERT')
    const schemes = body?.schemes
    if (!Array.isArray(schemes) || !schemes.length || schemes.length > 30) fail('每次请导入 1 至 30 条模板方案')
    const seenScopes = new Set()
    const normalized = schemes.map(item => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) fail('导入列表格式不正确')
      const productId = identifier(item.productId ?? item.product_id ?? DEFAULT_PRODUCT, '软件编号')
      const role = String(item.role || '').trim().toUpperCase()
      const scenario = String(item.scenario || '').trim().toLowerCase()
      const scopeKey = `${productId}:${role}:${scenario}`
      if (seenScopes.has(scopeKey)) fail('导入列表中存在重复的软件、角色和场景配置')
      seenScopes.add(scopeKey)
      const payload = {
        productId,
        role,
        scenario,
        name: item.name,
        templateHint: item.templateHint ?? item.template_hint ?? '',
        templateIdShort: item.templateIdShort ?? item.template_id_short ?? '',
        keywordNames: item.keywordNames ?? [],
        fields: item.fields ?? {},
        priorityDisplaySource: item.priorityDisplaySource ?? '',
        url: item.url ?? '',
        miniprogram: item.miniprogram ?? {},
        status: item.status ?? 'DRAFT'
      }
      if (item.mappingMode !== undefined) payload.mappingMode = item.mappingMode
      if (item.fieldSuggestions !== undefined) payload.fieldSuggestions = item.fieldSuggestions
      return payload
    })
    return this.store.transaction(() => {
      let created = 0, updated = 0
      const results = []
      for (const payload of normalized) {
        const existing = this.db.prepare('SELECT * FROM wechat_template_schemes WHERE product_id=? AND role=? AND scenario=?')
          .get(payload.productId, payload.role, payload.scenario)
        if (existing) {
          if (mode === 'CREATE_ONLY') fail('导入失败：已存在相同软件、角色和场景的自定义方案，请改用覆盖更新或移除冲突项', 409)
          results.push(this.saveWechatTemplateScheme({ ...payload, expectedVersion: existing.version }, actor, existing.id))
          updated++
        } else {
          results.push(this.createWechatTemplateScheme(payload, actor))
          created++
        }
      }
      this.store.audit(actor, 'IMPORT_WECHAT_TEMPLATE_SCHEMES', mode, { mode, created, updated, total: results.length })
      return { mode, created, updated, total: results.length, schemes: results }
    })
  }
  instanceEffectiveWechatTemplates(instanceId) {
    const meta = this.wechatInstanceTemplates.get(instanceId)
    const effective = this.clientWechatTemplates(DEFAULT_PRODUCT, instanceId).schemes
    const overrideScopes = new Set(meta.schemes.map(scheme => `${scheme.role}:${scheme.scenario}`))
    return {
      ...meta,
      effective: effective.map(scheme => ({
        ...scheme,
        effectiveOrigin: overrideScopes.has(`${scheme.role}:${scheme.scenario}`)
          ? 'INSTANCE'
          : (scheme.source === 'DEFAULT' ? 'DEFAULT' : 'PRODUCT')
      }))
    }
  }
  wechatTemplateFields(value, allowEmpty, productId) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail('请配置模板字段映射')
    const entries = Object.entries(value)
    if ((!entries.length && !allowEmpty) || entries.length > 20) fail('模板字段映射须为 1 至 20 项')
    const result = {}, prefixes = ['thing','character_string','time','amount','phone_number','car_number','const']
    for (const [rawKey, rawSource] of entries) {
      const key = String(rawKey || '').trim(), source = String(rawSource || '').trim()
      if (!/^[A-Za-z_]+[0-9]*$/.test(key) || !prefixes.some(prefix => key.startsWith(prefix))) fail(`模板字段 ${key || '(空)'} 不是微信官方支持的类型`)
      if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(source)) fail(`模板字段 ${key} 的系统数据源格式不正确`)
      if (productId === 'detla' && !sourceCatalog.some(item => item.source === source)) fail(`模板字段 ${key} 的系统数据源不在电竞系统目录中，请重新选择`)
      if (Object.hasOwn(result,key)) fail(`模板字段 ${key} 重复`)
      result[key] = source
    }
    return result
  }
  wechatTemplateUrl(value) {
    let url
    try { url = new URL(value) } catch { fail('模板跳转链接必须是有效的 HTTP/HTTPS 地址') }
    if (!['http:','https:'].includes(url.protocol) || !url.hostname || url.username || url.password || url.hash || value.length > 2000) fail('模板跳转链接必须是有效的 HTTP/HTTPS 地址')
  }
  saveProduct(id, body, actor) {
    id = identifier(id || body.id,'软件编号'); const name = text(body.name,'软件名称',80), repository = repositoryName(body.repository)
    if (!['WEB','H5','MINIAPP','OTHER'].includes(body.kind)) fail('项目类型不正确')
    if (body.githubToken && !repository) fail('只读令牌需要先填写 GitHub 仓库；未使用 GitHub 可同时留空')
    return this.store.transaction(() => {
      const previous = this.db.prepare('SELECT repository FROM products WHERE id=?').get(id)
      if (previous?.repository && repository && previous.repository!==repository && this.db.prepare('SELECT 1 FROM release_catalog WHERE product_id=? LIMIT 1').get(id)) fail('已有版本的软件不能直接更换仓库，请登记新软件')
      this.db.prepare('INSERT INTO products(id,name,kind,repository,created_at) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,kind=excluded.kind,repository=excluded.repository').run(id,name,body.kind,repository,stamp())
      if(body.githubToken) {
        if(typeof body.githubToken!=='string'||!/^github_pat_[A-Za-z0-9_]{20,500}$/.test(body.githubToken.trim()))fail('请填写独立的 GitHub Fine-grained 只读令牌')
        this.db.prepare('INSERT INTO github_tokens VALUES (?,?,?) ON CONFLICT(product_id) DO UPDATE SET token=excluded.token,updated_at=excluded.updated_at').run(id,body.githubToken.trim(),stamp())
        this.db.prepare('UPDATE products SET checked_at=NULL,check_error=NULL WHERE id=?').run(id)
      }
      this.store.audit(actor,'SAVE_PRODUCT',id); return {id}
    })
  }
  saveProject(id, body, actor) {
    const previous = id ? this.db.prepare('SELECT * FROM projects WHERE id=?').get(id) : null
    if (id && !previous) fail('项目不存在',404)
    id ||= randomUUID()
    const customerId = identifier(body.customerId || previous?.customer_id,'客户编号'), productId = identifier(body.productId || previous?.product_id,'软件编号'), name = text(body.name,'项目名称',80)
    const maintenanceUntil = timestamp(body.maintenanceUntil,'维护期至'), policy = body.pausePolicy || previous?.pause_policy || 'PENDING'
    const status = body.status || previous?.status || 'ACTIVE', email = body.notificationEmail ? emailAddress(body.notificationEmail.trim()) : ''
    const paymentProvider = Object.prototype.hasOwnProperty.call(body,'paymentProvider')
      ? String(body.paymentProvider || '').trim()
      : (previous?.payment_provider || '')
    const selectedProvider = paymentProvider ? this.db.prepare('SELECT * FROM payment_providers WHERE id=?').get(paymentProvider) : null
    const paymentMethods = selectedProvider ? [...new Set(Array.isArray(body.paymentMethods) ? body.paymentMethods : JSON.parse(previous?.payment_methods || '[]'))] : []
    const samePayment=previous?.payment_provider===paymentProvider&&JSON.stringify([...paymentMethods].sort())===JSON.stringify(JSON.parse(previous.payment_methods||'[]').sort())
    if (paymentProvider && (!selectedProvider || selectedProvider.enabled !== 1) && !samePayment) fail('先到支付设置启用该支付通道，再为项目接入')
    const supportedMethods = selectedProvider ? JSON.parse(selectedProvider.methods) : []
    if (selectedProvider && !samePayment && (!paymentMethods.length || paymentMethods.some(method => !supportedMethods.includes(method)))) fail('请选择该支付通道已启用的默认支付方式')
    const amount=(key,label,fallback)=> {
      if(!Object.prototype.hasOwnProperty.call(body,key))return fallback ?? null
      if(body[key]==null||body[key]==='')return null
      return integer(body[key],label,0,100000000000)
    }
    const depositAmountCents=amount('depositAmountCents','项目定金',previous?.deposit_amount_cents)
    const balanceAmountCents=amount('balanceAmountCents','项目尾款',previous?.balance_amount_cents)
    const contractNote=body.contractNote===undefined?String(previous?.contract_note||''):String(body.contractNote||'').trim().slice(0,500)
    if (!['PENDING','STOP_ALL','FINISH_EXISTING'].includes(policy) || !['ACTIVE','PAUSED'].includes(status)) fail('暂停策略或状态不正确')
    if (previous && (previous.customer_id!==customerId || previous.product_id!==productId)) fail('项目所属客户和软件不可更改，请新建项目')
    return this.store.transaction(() => {
      this.db.prepare('INSERT INTO projects(id,customer_id,product_id,name,maintenance_until,pause_policy,status,notification_email,payment_provider,payment_methods,deposit_amount_cents,balance_amount_cents,contract_note,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,maintenance_until=excluded.maintenance_until,pause_policy=excluded.pause_policy,status=excluded.status,notification_email=excluded.notification_email,payment_provider=excluded.payment_provider,payment_methods=excluded.payment_methods,deposit_amount_cents=excluded.deposit_amount_cents,balance_amount_cents=excluded.balance_amount_cents,contract_note=excluded.contract_note').run(id,customerId,productId,name,maintenanceUntil,policy,status,email,paymentProvider,JSON.stringify(paymentMethods),depositAmountCents,balanceAmountCents,contractNote,stamp())
      this.db.prepare('UPDATE instances SET maintenance_until=? WHERE project_id=?').run(maintenanceUntil,id)
      for (const instance of this.db.prepare('SELECT id FROM instances WHERE project_id=?').all()) this.reconcileLicense(instance.id)
      this.store.audit(actor,previous?'UPDATE_PROJECT':'CREATE_PROJECT',id,{maintenanceUntil,pausePolicy:policy,status,paymentProvider,paymentMethods,depositAmountCents,balanceAmountCents,contractNote})
      if (previous && Date.parse(maintenanceUntil)>Date.parse(previous.maintenance_until)) this.queueProjectMail(id,'RENEWED',`renewed:${id}:${maintenanceUntil}`,'项目维护期已续期',`项目 ${name} 的维护期至 ${maintenanceUntil}，授权将自动同步。`)
      return {id}
    })
  }
  reconcileLicense(instanceId) {
    const instance = this.db.prepare('SELECT i.*,p.maintenance_until AS until_at FROM instances i JOIN projects p ON p.id=i.project_id WHERE i.id=?').get(instanceId)
    if (!instance || !Number.isFinite(Date.parse(instance.until_at)) || Date.parse(instance.until_at)<=Date.now()) return null
    const grants = this.store.activeEntitlements(instanceId)
    const allowedDomains = JSON.parse(instance.domains)
    const previous = this.db.prepare('SELECT envelope FROM maintenance_licenses WHERE instance_id=?').get(instanceId)?.envelope
    const oldEnvelope = previous ? JSON.parse(previous) : null
    const oldClaims = oldEnvelope ? JSON.parse(Buffer.from(oldEnvelope.payload,'base64url')) : null
    const issuedAt = new Date(Math.max(Date.now(), oldClaims ? Date.parse(oldClaims.issuedAt)+1 : 0)).toISOString()
    const features = grants.length ? grants.map(row=>row.module_id) : ['core_platform']
    const featureExpiresAt = grants.length ? Object.fromEntries(grants.map(row=>[row.module_id,row.valid_until])) : {core_platform:instance.until_at}
    if (oldClaims?.expiresAt===instance.until_at && JSON.stringify(oldClaims.allowedDomains)===JSON.stringify(allowedDomains) && JSON.stringify(oldClaims.features)===JSON.stringify(features) && JSON.stringify(oldClaims.featureExpiresAt)===JSON.stringify(featureExpiresAt)) return oldEnvelope
    const envelope = this.signed('delta-license-v1',{licenseId:randomUUID(),customerId:instance.customer_id,instanceId,issuedAt,notBefore:issuedAt,expiresAt:instance.until_at,features,featureExpiresAt,allowedDomains})
    this.db.prepare('INSERT INTO maintenance_licenses VALUES (?,?,?) ON CONFLICT(instance_id) DO UPDATE SET envelope=excluded.envelope,updated_at=excluded.updated_at').run(instanceId,JSON.stringify(envelope),stamp())
    this.store.audit('system','REISSUE_MAINTENANCE_LICENSE',instanceId,{expiresAt:instance.until_at,features})
    return envelope
  }
  clientResponse(instanceId, version) {
    const instance = this.db.prepare('SELECT i.*,p.product_id,p.maintenance_until AS until_at,p.pause_policy,p.status,p.payment_provider,p.payment_methods,pay.enabled AS payment_enabled,pay.methods AS provider_methods FROM instances i JOIN projects p ON p.id=i.project_id LEFT JOIN payment_providers pay ON pay.id=p.payment_provider WHERE i.id=?').get(instanceId)
    const methods=JSON.parse(instance.payment_methods||'[]').filter(method=>JSON.parse(instance.provider_methods||'[]').includes(method))
    const payment = instance.payment_provider && instance.payment_enabled === 1 && methods.length ? {provider:instance.payment_provider,methods} : null
    const grants = this.store.currentEntitlements(instanceId)
    const current = new Map(grants.map(row=>[row.module_id,Boolean(row.enabled)]))
    const featureIds=new Set(this.db.prepare('SELECT id FROM modules WHERE product_id=? AND price_cents IS NOT NULL').all(instance.product_id).map(row=>row.id))
    for(const row of grants)featureIds.add(row.module_id)
    const featureEnabled = Object.fromEntries([...featureIds].sort().map(id=>[id,current.get(id)===true]))
    const featureStartsAt = Object.fromEntries(grants.map(row=>[row.module_id,row.valid_from]))
    const featureExpiresAt = Object.fromEntries(grants.map(row=>[row.module_id,row.valid_until]))
    const license=this.reconcileLicense(instanceId)
    const licenseId=license?JSON.parse(Buffer.from(license.payload,'base64url')).licenseId:null
    const project = this.signed('cangshuo-project-v1',{customerId:instance.customer_id,projectId:instance.project_id,productId:instance.product_id,instanceId,licenseId,issuedAt:stamp(),maintenanceUntil:instance.until_at,status:instance.status,pausePolicy:instance.pause_policy,allowedDomains:JSON.parse(instance.domains),payment,featureEnabled,featureStartsAt,featureExpiresAt,wechatTemplates:this.clientWechatTemplates(instance.product_id,instanceId)})
    return {project,license,updates:this.clientUpdates(instance.product_id,version)}
  }
  identity(instanceId,actor) {
    const row=this.db.prepare('SELECT * FROM instances WHERE id=?').get(instanceId);if(!row)fail('实例不存在',404)
    this.store.audit(actor,'EXPORT_INSTANCE_IDENTITY',instanceId)
    return this.signed('cangshuo-instance-v1',{customerId:row.customer_id,instanceId:row.id,projectId:row.project_id,issuedAt:stamp()})
  }
  updateNotification(instanceId,result) {
    if(!result||!['SUCCEEDED','FAILED','ROLLED_BACK'].includes(result.status)||typeof result.id!=='string'||!/^[a-f0-9-]{36}$/.test(result.id))return
    const row=this.db.prepare('SELECT project_id FROM instances WHERE id=?').get(instanceId)
    this.queueProjectMail(row.project_id,'UPDATE_RESULT',`update:${result.id}:${result.status}`,result.status==='SUCCEEDED'?'客户端更新成功':'客户端更新失败',`实例 ${instanceId} 更新任务 ${result.id}：${result.status==='SUCCEEDED'?'更新成功':result.status==='ROLLED_BACK'?'安装失败，程序已回退':'更新失败，请检查客户端更新记录'}。`)
  }
  saveModule(body,actor) {
    const id=identifier(body.id,'模块编号'),productId=identifier(body.productId,'软件编号'),name=text(body.name,'模块名称',80),description=text(body.description,'模块说明',1000)
    const minVersion=text(body.minVersion,'最低客户端版本',80);compareVersions(minVersion,minVersion)
    if(!this.db.prepare('SELECT id FROM products WHERE id=?').get(productId))fail('软件不存在',404)
    const priceCents=body.priceCents==null?null:integer(body.priceCents,'价格（分）',0,100000000)
    const termDays=body.termDays==null?365:integer(body.termDays,'授权天数',0,3660)
    const status=body.status||'DRAFT'
    if(!['DRAFT','ACTIVE'].includes(status)||(status==='ACTIVE'&&priceCents==null))fail('模块上架前必须配置价格')
    this.db.prepare("INSERT INTO modules(id,name,description,price_cents,term_days,status,min_version,product_id) VALUES (?,?,?,?,?,?,?,?)").run(id,name,description,priceCents,termDays,status,minVersion,productId)
    this.store.audit(actor,'CREATE_MODULE',id,{productId,priceCents,termDays,status});return {id}
  }
  clientUpdates(productId, version, publicBase = '') {
    compareVersions(version,version)
    const product = this.db.prepare('SELECT * FROM products WHERE id=?').get(productId)
    if (!product) fail('软件不存在',404)
    const releases = this.db.prepare("SELECT * FROM release_catalog WHERE product_id=? AND status='PUBLISHED' AND channel='stable'").all(productId).filter(row=>compareVersions(row.version,version)>0).sort((a,b)=>compareVersions(a.version,b.version)).map(row=>({version:row.version,notes:publicReleaseText(row.notes),sourceUrl:releaseNotesUrl(productId,row.version,publicBase),publishedAt:row.published_at,items:JSON.parse(row.items).map(item=>({...item,description:publicReleaseText(item.description)}))}))
    const all = this.db.prepare("SELECT version FROM release_catalog WHERE product_id=? AND status='PUBLISHED' AND channel='stable'").all(productId).sort((a,b)=>compareVersions(b.version,a.version))
    return {currentVersion:version,latestVersion:all[0]?.version || null,updateAvailable:releases.length>0,checkedAt:product.checked_at,checkError:product.check_error,releases}
  }
  clientModules(productId) {
    return this.db.prepare("SELECT id,name,description,price_cents,term_days,min_version FROM modules WHERE product_id=? AND status='ACTIVE' ORDER BY name,id").all(productId).map(row=>({
      id:row.id,name:row.name,description:row.description,priceCents:row.price_cents,termDays:row.term_days,minVersion:row.min_version
    }))
  }
  mailSettings(raw=false) {
    const stored = JSON.parse(this.db.prepare('SELECT config FROM mail_settings WHERE id=1').get()?.config || '{}')
    const config = {...stored,operatorEmails:emailAddresses(stored.operatorEmails ?? stored.operatorEmail,{label:'运营通知收件邮箱'})}
    delete config.operatorEmail
    if (raw) return config
    const {password,...rest} = config
    return {...rest,hasPassword:!!password}
  }
  paymentProviders() {
    return this.db.prepare('SELECT * FROM payment_providers ORDER BY name,id').all().map(row => {
      const schema=JSON.parse(row.config_schema),config=JSON.parse(row.config||'{}'),masked={}
      for(const [key,value] of Object.entries(config)) {
        const field=schema.find(field=>field.key===key)
        masked[key]=field?.type==='password'?'':value
      }
      return {...row,config_schema:schema,config:masked,enabled:row.enabled===1,methods:JSON.parse(row.methods||'[]'),secretsSet:schema.some(field=>field.type==='password'&&config[field.key])}
    })
  }
  savePaymentProvider(id,body,actor) {
    const provider=this.db.prepare('SELECT * FROM payment_providers WHERE id=?').get(identifier(id,'支付通道编号'))
    if(!provider)fail('支付通道不存在',404)
    if(!body||typeof body.config!=='object'||Array.isArray(body.config))fail('支付配置格式不正确')
    const schema=JSON.parse(provider.config_schema),previous=JSON.parse(provider.config||'{}'),allowed=new Set(schema.map(field=>field.key)),config={}
    const submittedFields=new Set(Object.keys(body.config))
    for(const [key,value] of Object.entries(body.config)) {
      if(!allowed.has(key))fail(`支付配置包含未知字段：${key}`)
      const field=schema.find(field=>field.key===key)
      if(field.type==='password') {if(value==null||value==='')continue;if(typeof value!=='string'||value.length>5000)fail(`${field.label}格式不正确`);config[key]=value.trim();continue}
      if(typeof value!=='string'||value.length>5000||/[\r\n]/.test(value))fail(`支付配置 ${key} 格式不正确`)
      if(value.trim())config[key]=value.trim()
    }
    for(const field of schema)if(previous[field.key]&&!config[field.key]
      &&(field.type==='password'||!submittedFields.has(field.key)))config[field.key]=previous[field.key]
    const methods=[...new Set(Array.isArray(body.methods)?body.methods:[])]
    if(methods.length>PAYMENT_METHODS.length||methods.some(method=>!PAYMENT_METHODS.includes(method)))fail('支付方式选择不正确')
    const enabled=body.enabled===true
    if(enabled){
      if(!methods.length)fail('启用支付通道前至少选择一种支付方式')
      for(const field of schema.filter(field=>field.required))if(!config[field.key])fail(`启用前请填写${field.label}`)
      for(const field of schema.filter(field=>(field.requiredFor||[]).some(method=>methods.includes(method))))
        if(!config[field.key])fail(`启用${field.label}对应的支付方式前请填写${field.label}`)
    }
    if(config.officialReturnOrigin){try{const url=new URL(config.officialReturnOrigin);if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||(url.pathname&&url.pathname!=='/'))fail('公众号支付站点 Origin 必须是不含路径的 HTTPS 地址')}catch{fail('公众号支付站点 Origin 必须是不含路径的 HTTPS 地址')}}
    if(config.notifyUrl)config.notifyUrl=paymentCallbackUrl(config.notifyUrl,'支付回调地址','/api/pay/wx/notify')
    if(config.refundNotifyUrl)config.refundNotifyUrl=paymentCallbackUrl(config.refundNotifyUrl,'退款回调地址','/api/pay/wx/refund-notify')
    if(config.apiV3Key && Buffer.byteLength(config.apiV3Key,'utf8')!==32) fail('微信支付 API v3 密钥必须为 32 字节')
    if(config.h5Type){config.h5Type=config.h5Type.toUpperCase();if(!['WAP','IOS','ANDROID'].includes(config.h5Type))fail('H5 客户端类型只能填写 WAP、IOS 或 ANDROID')}
    return this.store.transaction(()=>{
      this.db.prepare('UPDATE payment_providers SET config=?,enabled=?,methods=?,updated_at=? WHERE id=?').run(JSON.stringify(config),enabled?1:0,JSON.stringify(methods),stamp(),id)
      this.store.audit(actor,'UPDATE_PAYMENT_PROVIDER',id,{enabled,methods,fields:Object.keys(config)})
      return this.paymentProviders().find(row=>row.id===id)
    })
  }
  uploadPaymentKey(body,actor) {
    if(!body||typeof body!=='object'||Array.isArray(body))fail('上传内容格式不正确')
    if(!this.store.dataDirectory)fail('当前运行环境不支持密钥文件上传')
    const kind=body.kind
    if(!['private','public'].includes(kind))fail('密钥文件类型不正确')
    if(typeof body.filename!=='string'||body.filename.length>255||!/[.](?:pem|key|txt)$/i.test(body.filename))fail('仅支持 pem、key 或 txt 格式的密钥文件')
    if(typeof body.contentBase64!=='string'||body.contentBase64.length>60000||!/^[A-Za-z0-9+/]+={0,2}$/.test(body.contentBase64))fail('密钥文件内容不正确')
    const bytes=Buffer.from(body.contentBase64,'base64')
    if(!bytes.length||bytes.length>32*1024)fail('密钥文件大小须在 32KB 以内')
    const content=bytes.toString('utf8').trim()+'\n'
    try {
      if(kind==='private') {
        if(!content.includes('-----BEGIN PRIVATE KEY-----')||!content.includes('-----END PRIVATE KEY-----'))fail('私钥文件必须为 PEM PKCS#8 格式')
        createPrivateKey(content)
      } else {
        if(!content.includes('-----BEGIN PUBLIC KEY-----')||!content.includes('-----END PUBLIC KEY-----'))fail('公钥文件必须为 PEM 格式')
        createPublicKey(content)
      }
    } catch(error) {
      if(error instanceof Error&&error.status)fail(error.message,error.status)
      fail(kind==='private'?'商户私钥内容无效':'微信支付公钥内容无效')
    }
    const directory=path.join(this.store.dataDirectory,'payment-keys','wechat')
    mkdirSync(directory,{recursive:true,mode:0o700})
    try{chmodSync(directory,0o700)}catch{}
    const name=kind==='private'?'merchant-private-key.pem':'wechat-pay-public-key.pem'
    const target=path.join(directory,name),temporary=path.join(directory,'.upload-'+randomUUID())
    try {
      writeFileSync(temporary,content,{encoding:'utf8',mode:0o600,flag:'wx'})
      renameSync(temporary,target)
      try{chmodSync(target,0o600)}catch{}
    } finally { try{unlinkSync(temporary)}catch{} }
    this.store.audit(actor,'UPLOAD_PAYMENT_KEY',kind,{filename:body.filename,bytes:bytes.length})
    return {kind,path:target,bytes:bytes.length}
  }
  saveMailSettings(body, actor) {
    const previous = this.mailSettings(true)
    const operatorEmails = emailAddresses(body.operatorEmails ?? body.operatorEmail ?? previous.operatorEmails,{label:'运营通知收件邮箱'})
    const config = {enabled:body.enabled===true,host:String(body.host||'').trim(),port:Number(body.port||465),security:body.security||'TLS',username:String(body.username||'').trim(),password:body.password || previous.password || '',from:String(body.from||'').trim(),senderName:String(body.senderName||'沧烁授权中心').trim(),operatorEmails}
    if (!['TLS','STARTTLS'].includes(config.security) || !Number.isSafeInteger(config.port) || config.port<1 || config.port>65535) fail('SMTP 端口或加密方式不正确')
    if (config.host.length>253 || /[\s/]/.test(config.host) || Object.values(config).some(value=>typeof value==='string'&&(value.length>1000 || /[\r\n]/.test(value)))) fail('SMTP 配置格式不正确')
    if (config.enabled) { text(config.host,'SMTP 服务器'); text(config.username,'邮箱账号'); text(config.password,'邮箱密码/授权码',1000); emailAddress(config.from); if(!operatorEmails.length)fail('启用发信前请至少配置一个运营通知收件邮箱') }
    this.db.prepare('INSERT INTO mail_settings VALUES (1,?,?) ON CONFLICT(id) DO UPDATE SET config=excluded.config,updated_at=excluded.updated_at').run(JSON.stringify(config),stamp())
    this.store.audit(actor,'UPDATE_MAIL_SETTINGS','SMTP',{enabled:config.enabled})
    return this.mailSettings()
  }
  queueMail({key,projectId=null,event,recipient,subject,body}) {
    const address=emailAddress(recipient)
    this.db.prepare('INSERT OR IGNORE INTO mail_queue(id,dedupe_key,project_id,event,recipient,subject,body,next_attempt_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)').run(randomUUID(),`${key}:${address.toLowerCase()}`,projectId,event,address,subject,body,stamp(),stamp())
  }
  queueProjectMail(id,event,key,subject,body,{operatorKey=key}={}) {
    const project = this.db.prepare('SELECT * FROM projects WHERE id=?').get(id), settings=this.mailSettings(true)
    // One address receives this event once even when it is both the project and operator recipient.
    const recipients=new Map()
    if(project.notification_email)recipients.set(project.notification_email.toLowerCase(),{address:project.notification_email,key:`project:${key}`,projectId:id})
    for(const address of settings.operatorEmails)if(!recipients.has(address.toLowerCase()))recipients.set(address.toLowerCase(),{address,key:`operator:${operatorKey}`,projectId:null})
    for(const target of recipients.values())this.queueMail({key:target.key,projectId:target.projectId,event,recipient:target.address,subject,body})
  }
  scheduleNotifications(at=Date.now()) {
    for (const project of this.db.prepare('SELECT * FROM projects').all()) {
      const current = this.projectStatus(project,at), previous=this.db.prepare('SELECT status FROM project_status_history WHERE project_id=?').get(project.id)?.status
      if (previous && previous!==current) this.queueProjectMail(project.id,current,`status:${project.id}:${project.maintenance_until}:${current}`,'项目状态变更',`项目 ${project.name} 状态：${current==='ACTIVE'?'维护期内':current==='EXPIRED'?'维护期已过期':'已暂停'}。维护期至 ${project.maintenance_until}。`)
      this.db.prepare('INSERT INTO project_status_history VALUES (?,?) ON CONFLICT(project_id) DO UPDATE SET status=excluded.status').run(project.id,current)
      const remaining = Date.parse(project.maintenance_until)-at
      for (const days of [30,7,1,0]) {
        const due = days===0 ? remaining<=0&&remaining> -86400000 : remaining>0&&remaining<=days*86400000&&remaining>(days-1)*86400000
        if (due) this.queueProjectMail(project.id,'MAINTENANCE_REMINDER',`expiry:${project.id}:${project.maintenance_until}:${days}`,days?'项目维护期即将到期':'项目维护期已到期',`项目 ${project.name} 维护期至 ${project.maintenance_until}。${days?`距到期不足 ${days} 天，请及时续期。`:'项目业务将按暂停策略处理，请及时续期。'}`)
      }
    }
  }
}
