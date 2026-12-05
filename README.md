# 沧烁授权运营中心

运营仓库：`zhz520/cangshuo-detla-authorize`；电竞客户端仓库：`zhz520/cangshuo-detla`。本中心也支持登记其他 Web、H5、小程序与自定义软件及其 GitHub 仓库。

运营菜单、独立入口、动效例外及验收命令见[页面与动效清单](docs/ui-motion.md)。

授权中心发布：[当前生产状态](docs/CURRENT_STATE.md) · [变更记录](docs/CHANGELOG.md) · [独立运维与维护窗口](docs/OPERATIONS.md)。

## 管理结构

客户 → 项目 → 实例。每个项目选择软件和仓库，独立管理维护期、状态、暂停策略、默认支付接入与通知邮箱。实例独立绑定 UUID、域名和模块授权，并从所属项目继承支付通道与默认支付方式。现有实例自动迁移为独立项目，保留原编号和业务配置。

客户管理支持新增、搜索、编辑名称与备注、启用或停用以及删除。停用客户后不能继续为其新增实例；仍有关联项目或实例的客户禁止物理删除，避免误删授权关系。

## 微信收款

0.9.16 支持未支付的功能、短信和实名套餐订单更换微信付款人。重复通知不重复签发；[关单、查单和回退说明](docs/wechat-payment-configuration.md#未支付订单更换付款人授权中心-0916)。

## 微信开放平台

**0.9.15 本地候选（配套 Delta 1.26.6）**：产品及实例级模板方案使用相同的角色范围；客户不接收人员审核，旧的无效组合不再下发。员工通用审核没有标准短编号时保留搜索提示和人工入口，不用仅适用“审批通过”的模板代替。语义方案支持实付金额、投诉创建时间两个独立数据源。

**托管公众号通知绑定（0.9.14）**：实例使用签名接口 `POST /api/client/wechat-open/binding-component` 发起绑定、`POST /api/client/wechat-open/binding-openid` 兑换授权码。两步分别校验实例权益、所选公众号与当前组件的有效授权关系，并向微信核实该号当前的 `authorization_info.func_info` 含数字权限集 4。未授予权限返回 403，授权元数据异常返回 502，不降级为直连。

| 发起接口业务字段 | 响应与回跳 |
| --- | --- |
| `{appId}` | 原样返回 `{appId, componentAppId, webOAuthAuthorized: true}`，不创建中转会话。 |
| `{appId, returnUrl}`（1.26.3 起） | 额外返回 `redirectUri` 和随机 32 位十六进制 `relayState`。实例用同一个 `relayState` 发起微信授权、保存绑定凭据并校验回跳；浏览器从授权 URL 保存的 state 与回跳一致。 |
| `{appId, returnUrl, clientState}`（1.26.2） | 保留旧协议：微信授权使用返回的 `relayState`，实例回跳仍带原 `clientState`。显式传入的 `clientState` 必须是 32 位十六进制字符串，不能传 `null` 或空串代替省略。 |

`redirectUri` 仅取自可信配置 `AUTHORITY_PUBLIC_URL` 加固定路径 `/api/wechat/open-platform/binding-callback`，不使用请求头。返回地址必须是当前实例精确登记域名的 HTTPS 页面，不允许通配匹配、非标准端口、用户信息、查询串或片段。

公开 GET 回调校验授权码和中转会话，再以 302 跳回原绑定页，仅携带编码后的 `code` 和上表约定的 `state`。回调不换码、不消费会话，禁止缓存及发送 Referer；预览、刷新和重试不影响后续跳转。沿用 0.9.13 的 SQLite 中转表及到期索引，存随机状态的摘要和加密的回跳状态，不保存授权码。会话满 5 分钟立即失效，签发新会话时清理过期记录；最终消费和身份校验仍在实例端。

先升级授权中心，再升级实例。**对已经切换中转的托管通知绑定**，微信开放平台「公众号开发域名」只需 `auth.kk520yy.com`，新租户不再新增域名。只传 `appId` 的旧客户端仍走原回调；确认不再有旧绑定流程或其他业务依赖后才移除原域名。此项不是授权事件、消息接收或直连公众号的域名配置。

本地浏览器回归：在本仓库运行 `node test/e2e-wechat-binding-relay.mjs`。需要 Playwright Chromium 和 OpenSSL；也可通过 `E2E_CHROMIUM_EXECUTABLE`、`E2E_OPENSSL_EXECUTABLE` 指定已安装的程序。测试仅使用回环 HTTPS、模拟租户/微信和临时 SQLite：重开数据库后，浏览器从授权 URL 保存到租户 sessionStorage 的 state 须与 302 回跳相同；另验证刷新、返回重试及到期中文 400。不运行产品前后端，也不代表微信真机验收。

在「服务接入 → 微信开放平台」填写第三方平台 AppID、AppSecret、消息校验 Token 和 EncodingAESKey。公网根地址由 `AUTHORITY_PUBLIC_URL` 指定；在微信开放平台登记页面显示的授权域名、事件回调和部署出口 IP，并配置相应公众号权限。预发布阶段需微信授权测试名单。HTTPS 反代需转发事件与浏览器回调，禁止在访问日志保留授权码查询串。密钥与凭据加密存储；备份需包含 SQLite 与持久化加密密钥。

微信「消息与事件接收」下的两个回调不同：**授权事件接收配置**填 `<授权中心 HTTPS Origin>/api/wechat/open-platform/events`；**消息与事件接收配置**填 `<授权中心 HTTPS Origin>/api/wechat/open-platform/messages/$APPID$`，保留占位符。若表单已单独选择 `https://`，只填写域名和路径。两条地址后台均可复制；不要混用 SaaS 已有第三方平台的回调。

Nginx 可在授权中心站点引用 [微信开放平台反代片段](deploy/wechat-open-platform.nginx.conf.example)，仅对授权及消息回调路径关闭可能含令牌的日志与缓存。切换前先执行 `nginx -t`。

从授权窗口跳转微信时只在 `Referer` 发送授权中心 Origin；不要在反代覆盖发起页和 303 响应的 `Referrer-Policy: strict-origin`。授权回调和失败页仍保持 `no-referrer`。本地 Chrome 回归验证接收端实际收到的来源，不代替微信官方二维码验收。

收到微信票据后，有有效公众号权益及授权中心网关凭据的客户管理员可在客户后台扫码接入多个公众号。消息回调先验签、解密并核对公众号原始 ID 和实例权益，再按该公众号的规则返回加密的被动文本回复。授权中心不存储入站正文、不转发到客服。若账号在上一版本已扫码，重新扫码可补齐归属校验所需的公众号原始 ID；不会替换已有直连登录或通知发件号。「公众号模板」提供 19 套默认文案例及字段建议，与被动回复无关。

两个绑定接口均须携带原实例 license 并参与签名。兑换接口保持不变：授权中心使用自己的 component access token 兑换并仅返回 `{appId, openid, webOAuthAuthorized: true}`；不向实例返回 OAuth 令牌，不记录授权码、换码 URL 或 OpenID。

电竞系统的「公众号模板 → 新增方案 / 编辑 → 字段映射」左侧填写微信给出的变量名，右侧按中文或字段键搜索系统数据源。优先列出当前角色、场景常用项，其余按业务分组；选项是字段定义，不代表每条事件都有该值。此目录不适用于其他产品。
变更发送端字段时，在授权中心运行 `node scripts/check-wechat-sources.mjs <Delta源码根目录>`，核对 Java 发送白名单、客户后台名称和授权中心目录。

公众号标准库选用信息由授权中心维护。运营在「公众号模板 → 自定义方案 / 编辑」录入微信标准库短编号及按选用顺序排列的关键词，不录入公众号实际发送用的模板 ID。管理 API（POST/PUT/GET `/api/wechat-template-schemes`，PUT 路径另带方案 ID）和已签名项目载荷 `wechatTemplates.schemes[]` 使用相同字段：

- `templateIdShort`：字符串，空串表示未配置；非空时限 1–128 位 ASCII 字母、数字、下划线或短横线。
- `keywordNames`：有序字符串数组，最多 20 项；每项为非空单行名称（最多 64 个 UTF-16 码元），去除首尾空白后不能重复。无关键词传 `[]`；配置关键词时必须同时有短编号。
- 以上是中心输入校验，不验证该编号是否存在于微信或可供某个公众号选用。默认方案始终提供 `""` / `[]`，不从示例或标题生成编号和关键词。老方案升级沿用这两个空值；更新时省略字段保留原值，显式传空可清除。
- `priorityDisplaySource`：可选的系统数据源键，不是微信变量名或关键词。固定方案从 `fields` 的值、语义方案从 `fieldSuggestions[].source` 中选择，只允许在本方案出现一次。新建不选、旧数据和显式清除均为 `""`；更新时省略沿用已存值，若映射失效则须清除或重新选择。复制方案保留此偏好，生效方案随项目签名下发；它不触发微信设置，也不是微信生效回执。
- 沿用 `cangshuo-project-v1` 和 `wechatTemplates.version=1`。只有对应产品生效的方案被签入实例快照；草稿和停用继续屏蔽同场景默认方案。消费端缺少短编号时不应请求标准库选用；关键词不可从字段映射推导或重新排序。

### 开放平台被动文本回复

- `POST /api/client/wechat-open/reply-rules` 复用网关请求签名及实例授权验签，需要 `license` 和属于当前实例的 `appId`。授权中心是 OPEN_PLATFORM 规则的唯一数据源，不跨账号读取或回退。
- 省略 `rules` 查询，返回 `{revision, rules}`；从未保存且未撤销过授权的账号返回 `{"revision":0,"rules":[]}`。替换传入当前数字 `revision` 和完整 `rules`，成功后返回递增版本及保存结果，版本不符返回 409；清空同样先读取再用当前版本提交 `rules: []`。
- 已授权但缺少有效公众号原始 ID 的旧账号可查询，不可替换或清空。写入返回 409（`WECHAT_MESSAGE_ROUTE_MISSING`），提示「请重新扫码授权以启用消息回调」。重新扫码补齐原始 ID 后即可保存。
- 每项使用 `{id, ruleType, keyword, matchMode, replyType, content, priority, enabled}`。ID 是不重复的 JSON 正安全整数；`ruleType` 为 `KEYWORD`、`SUBSCRIBE` 或 `DEFAULT`；`matchMode` 为 `EXACT` 或 `CONTAINS`；`replyType` 只支持 `TEXT`；`priority` 为 -1000 到 1000 的整数；`enabled` 为布尔值。关键词限 120 字符，非关键词规则传空；正文限 2048 UTF-8 字节。最多 100 项，完整签名请求（含实例授权材料）不超过 65536 字节。
- 同类型中优先级较大的先匹配，同优先级按提交顺序。文本先匹配关键词（忽略大小写），不命中才用默认；关注事件仅匹配关注规则。其他事件及非文本消息只应答 `success`。已回复的文本按消息 ID、关注事件按发送者和事件时间按公众号去重；只保留短期摘要，不保存原文或回复正文。重试只应答 `success`，不会再回复一次。
- 规则快照加密存储。取消授权停止回复并清空规则、向前推进版本；同 AppID 重新授权后不会恢复旧规则。未启用、未授权或权益到期的账号均不能继续使用该能力。

## 多租户运行时导出

实例可登记全局唯一的小写 `runtimeTenantId`（1 至 48 位小写字母、数字或短横线），例如 `jax`、`742`、`747`。它不同于授权实例 UUID；UUID 继续作为 `platformInstanceId`，缺失运行时租户编号的实例不会被导出。授权管理员登录后可读取 `GET /api/runtime/tenants`，导出 `formatVersion`、`generatedAt` 和按运行时租户编号排序的 `tenants`，每个租户包含客户、项目、软件、平台实例、规范化后的普通域名、通配域名、维护期和启用状态。该接口只读，不返回数据库密码、支付密钥、私钥、令牌或其他业务数据；项目或客户停用时 `active=false`。

## 共享服务组与签名发布

授权管理员可在“服务组发布”页面登记服务组、添加已配置 `runtimeTenantId` 的实例，并创建共享服务组发布计划。服务组成员必须属于同一软件，实例只能属于一个服务组；计划会绑定当前启用的租户集合、维护窗口、正式版本和三个 backend/admin/h5 制品的 URL、大小与 SHA-256。计划使用授权中心 Ed25519 私钥离线端签发，浏览器只接收签名信封，不接触私钥。

共享服务组计划只供受控的 `shared_worker` 使用。授权中心不执行服务器命令，不接收任意路径、容器名或数据库迁移；生产执行器必须先验签、备份数据库和文件、按后端/后台/H5 顺序启动并完成健康检查，失败回退。运营后台的服务组页面不会直接替换客户线上文件。

私有 GitHub 仓库的制品不由浏览器下载，也不把访问令牌放入前端或更新计划。发布执行器通过服务器 root-only 配置中的 `github_token_path` 读取只读令牌，并用 GitHub Release API 定位制品；跳转到资产域名时不携带令牌。令牌不得写入签名计划、日志、普通文档或聊天。

详细发布记录见[共享服务组发布说明](docs/0.7.0-多租户服务组发布.md)。

0.7.1 在保留共享服务组的基础上增加实名核验按次用量账户、冻结/扣费流水、服务商 HTTP 适配器、实例签名接口，以及柔光拟态主题草稿商品。服务商未配置时核验接口明确返回不可用，不扣费；主题商品未定价时保持草稿，不进入客户可购买目录。

功能与定价支持新增、查询、编辑和删除模块。已有订单或授权记录的模块禁止删除，可改为草稿停止销售。`official_wechat_notifications` 默认以 100 元上架，客户获得签名授权后在客户后台功能商城启用。

授权管理员可在项目设置中记录项目定金、尾款和收款备注。金额按元录入、按分保存，项目列表显示定金、尾款及合计。该记录用于商务核对，不会创建订单、触发扣款或改变维护期/授权状态。

维护期就是授权到期时间。续期后重新生成与维护期一致的功能授权，客户端每 5 分钟同步；签名维护凭据用于本地到期判断，续期同步后恢复。项目可选择到期后暂停全部请求，或停止新业务并允许已存在的业务完成。其他技术栈项目须按协议接入验签、域名和暂停逻辑，登记项目本身不会自动修改外部网站。

## 版本与更新

软件页可配置各自 GitHub 仓库；不使用 GitHub 的软件可留空仓库和令牌，仍能正常登记项目、维护期、授权和商务金额，只是不启用自动版本检查。版本页检查正式 Releases，忽略草稿和预览版，使用语义版本比较；客户端列出比当前版本新的每个版本。更新项可标记为必须更新、配置依赖和付费模块。客户端可逐项勾选或取消非必要内容，必须更新、所选内容的依赖和付费授权由中心复核；这些条件不满足时不会生成安装计划。

客户端的“查看发布说明”和版本页使用授权运营中心的公开说明页 `/public/release-notes/<软件编号>/<版本号>`，不会向客户暴露私有 GitHub 地址；客户端版本目录也不再返回仓库名和 GitHub 资产地址。反代需保留 `Host`、`X-Forwarded-Host` 与 `X-Forwarded-Proto`，也可配置 `AUTHORITY_PUBLIC_URL=https://授权域名` 固定对外链接。

更新计划由中心签名，绑定客户、实例、版本、校验值和短期有效期。客户端宿主执行器验证后备份、安装并健康检查，失败回退。缺少 GitHub SHA-256 digest 或正式组件包时不能安装。数据库结构变更目前不自动执行，执行器仅接受 schemaVersion=1，详见客户端 `deploy/updater/README.md`。

## 系统设置、邮箱与支付

邮箱页配置 SMTP 服务器、SSL/TLS 或 STARTTLS、账号、发信授权码和发件人，支持测试邮件。维护期到期前 30、7、1 天和当天、续期、状态变更、正式发布、更新成功和失败产生通知；发信记录支持自动重试与人工重试。没有启用有效 SMTP 配置时不会发信。

运营菜单按工作台、客户与项目、授权与发布、系统设置分组。微信支付已从插件页移到系统设置中的支付设置。商户号、API v3 密钥、回调地址在系统级统一维护，密码字段保存后不回显。商户私钥和微信支付公钥可在对应字段旁直接上传，服务会校验 PEM 内容，并以受保护权限保存到 `DATA_DIR/payment-keys/wechat/` 后自动回填路径。支付与退款回调只填写客户系统自己的公网 HTTPS 地址，固定路径分别为 `/api/pay/wx/notify` 和 `/api/pay/wx/refund-notify`，详见[微信支付配置说明](docs/wechat-payment-configuration.md)。

系统启用微信支付并可选择 H5、JSAPI（小程序）、OFFICIAL（公众号）、Native 或 App 后，项目设置页才可选择该通道作为默认接入，并选择项目允许在授权中心收款页使用的支付方式。公众号支付需要单独配置公众号 AppID、AppSecret 与 HTTPS 站点 Origin。客户在客户端功能商城点击购买或续费后，客户端只提交签名实例和功能编号；授权中心按系统定价创建订单并生成一次性收款链接。商户号、API v3 密钥、证书和公众号材料仅保存在授权中心，不会同步给客户端。微信支付回调由授权中心验签、核对金额并自动签发功能授权，客户端随后同步授权结果。

## 短信服务

授权中心提供统一的阿里云短信网关，客户系统只通过服务端调用授权中心，不再在客户后台保存公司阿里云 AccessKey。

- 后台位置：系统设置 -> 短信服务。
- 服务端密钥：必须配置 `AUTHORITY_SMS_MASTER_KEY`（32 字节 base64/hex）；短信 Secret 和实例客户端 Secret 使用 AES-256-GCM 加密保存。
- 模板：客户提交 `templateKey` 和变量，阿里云模板 Code、签名和变量规则由授权中心维护。
- 计费模式：项目级支持 `METERED`（只按条）、`PACKAGE`（只套餐）和 `HYBRID`（套餐优先，余额兜底）。
- 套餐：可配置额度、价格、有效期和适用项目。短信与实名套餐支持公众号支付（手机微信直付、其他浏览器扫码）及原有 Native 通道；以支付回调确认后发放为准。详见[微信支付配置](docs/wechat-payment-configuration.md#p0-固定规则公众号支付按终端展示)。
- 客户端接入：在实例接入页生成/轮换 client secret，服务端使用 `X-SMS-Instance`、`X-SMS-Timestamp`、`X-SMS-Nonce` 和 `X-SMS-Signature` 签名请求。
- 发送接口：`POST /api/sms/v1/send`；账户接口：`GET /api/sms/v1/account`；请求查询：`GET /api/sms/v1/requests/:id`。
- 发送结果未知时保留预占，不使用同一逻辑消息自动重发；运营可在用量页释放未知请求，或后续接入阿里云查询后对账。
- 阿里云受理只预占余额或套餐额度，收到可验证的成功回执才扣费；已确认失败释放预占。不能以 `Code=OK` 或项目后台“已发送”证明已送达。
- 回执支持两种接入，任选其一，不要同时开启：
  - **HTTP 批量推送（推荐）**：阿里云短信控制台「国内消息 → 回执配置 → 状态报告接收」选择 HTTP 批量推送，填写后台生成的 `https://<授权中心域名>/api/sms/receipts/aliyun/http?token=...` 地址。授权中心收到推送后会调用 `QuerySendDetails` 复核，只有确认成功才扣费；RAM 账号需具备 `dysms:QuerySendDetails`。
  - **MNS 队列**：已有队列可由可信消费者转发到 `/api/sms/receipts/aliyun`，并使用后台保存的回执签名密钥做 HMAC 验签。
- 单独在后台保存回执密钥不会自动接通阿里云回执；接入后用一条受控短信检验「阿里云受理 → 成功或失败回执 → 账本终态」，并核对重复回执不重复扣费。
- 业务通知与验证码必须分别配置。不复用验证码模板；业务通知按 `notice_<role>_<event_group>` 匹配已启用的模板、已审核的阿里云模板及变量。

## 运行

推荐 Node.js 24，最低 22.13。本地可控文件与缓存放 D 盘：

```powershell
$env:TEMP='D:\CodexData\temp\detla-authorize'
$env:TMP=$env:TEMP
$env:TMPDIR=$env:TEMP
$env:npm_config_cache='D:\CodexData\temp\detla-authorize\npm-cache'
npm ci
npm run init
npm run build
npm start
```

初始化生成本地管理员配置和 Ed25519 密钥，不覆盖已有密钥。数据库位于 DATA_DIR/authority.sqlite，密钥、数据库和 operator.env 需在停服务后一起备份，并保留访问权限。不得提交私钥、登录密码、支付密钥或业务数据库。客户端只持有验证公钥。

Docker Compose 默认仅监听本机 17441，不增加客户服务端口。反代应保留 Host、X-Forwarded-Host 和 X-Forwarded-Proto；配置 AUTHORITY_ALLOWED_ORIGINS 与 COOKIE_SECURE=true。私有仓库在“软件与仓库”编辑页填写 Fine-grained 令牌，只选择当前仓库并授予 Contents: Read-only。令牌按软件隔离，保存后不回显。也兼容 GITHUB_TOKEN 环境变量。

## 客户端协议

运营人员可导出实例接入凭据（cangshuo-instance-v1），也兼容现有 delta-license-v1。POST /api/client/report 提交 {license, version, updateResult?}，返回签名项目维护凭据、当前功能授权及正式更新目录。过期的签名身份仍可查询续期；只有有效维护期能获得更新计划或业务访问权。调用方必须验证签名、客户与实例绑定、维护时间和域名。

POST /api/client/update-plan 提交 {license, version, componentVersions?, selection}，selection 使用 version:itemId。返回 cangshuo-update-v1 签名计划，不包含服务器命令、私钥或部署密码。

### 单实例公众号模板方案

共享方案仍在「公众号模板」维护。单实例例外由运营人员通过受认证的 `GET/PUT /api/wechat-template-instances/<实例 UUID>`（写入需 CSRF）管理，或在授权中心容器内使用 `node scripts/wechat-instance-templates.mjs get|replace <实例 UUID>`。`replace` 从标准输入读取 JSON：`expectedRevision`、`confirmDomain`、`schemes`（当前实例的完整覆盖列表）。先备份并确认实际公众号目录，使用短编号、模板标题、有序关键词及语义映射，不填跨公众号模板 ID。

覆盖只随目标实例的签名上报响应下发，不改共享方案。GET 的版本用于并发保护；移除某项覆盖会回落到共享方案。校验其他实例的有效签发摘要未变，再对目标实例检查真实公众号目录、实际变量映射和同步状态。映射就绪不代表已经试发消息。

## 验证

npm test 验证授权、订单快照、CSRF、登录限流、项目隔离、续期同步、系统支付与项目默认接入、项目定金尾款、GitHub 正式版本、SMTP 重试和更新依赖。npm run build 构建运营界面。
