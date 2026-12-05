# 授权中心页面与动效清单

运营端、客服和交易 HTML 是三个独立入口。只共享一份静态样式，不共享会话、数据或业务请求。权威参数见 `server/presentation/motion-v1.css`，与 Delta 的 `ui-motion.json` v1 对齐；两个仓库可以独立构建。服务端启动时读取随包 CSS，不在用户请求中读取远程文件。

## 当前生产验收（0.9.17）

2026-12-05 上线提交 `ba7412f`。三个移动抽屉支持 38% / 66% / 94% 吸附与键盘调档；桌面仍为侧栏。后台及客服启动保留恢复入口，过期分包每个标签页会话最多自动重载一次。全量单测 169/169，隔离浏览器覆盖 19 个菜单、付款换号、上传配置与客服；不代表物理手机帧率测试。

同一公网登录页、冷浏览器、逐资源 gzip-6 合计：306,136 → 223,789 B；非全站体积，也不是服务端 API 延迟。生产检查覆盖桌面/390px 登录页打开与刷新、五实例签名流水只读查询；未发送真实短信。回退版本 0.9.16，数据库与签发密钥已一并备份验证；不应无条件恢复旧库覆盖上线后产生的数据。

## 运营菜单

路由来自 `src/navigation.js`；直接打开 `/#<id>`、菜单点击和历史返回使用同一正文。`AuthorityShell` 持有侧栏、工作区和浮层插槽；页头、菜单、正文不会因动画被销毁重建。正文只对首次挂载和页面 ID 变化入场。搜索、分页、保存、请求重试不重播；折叠菜单、图表及对话框保持各自语义。

| 分组 | 页面（hash） |
|---|---|
| 工作台 | 运营概览 `overview`、在线客服 `support`、操作记录 `audit` |
| 客户与项目 | 客户管理 `customers`、项目管理 `projects`、实例接入 `instances` |
| 产品与授权 | 软件中心 `products`、功能与定价 `modules`、客户功能 `entitlements`、授权管理 `licenses` |
| 订单与支付 | 购买订单 `orders`、支付设置 `payments` |
| 服务接入 | 微信开放平台 `wechatOpenPlatform`、公众号模板 `wechatTemplates`、短信服务 `sms`、实名用量账户 `usage`、邮件通知 `mail` |
| 版本与发布 | 版本发布 `releases`、服务组发布 `serviceGroups` |

首次总览数据读保留占位面积；160ms 内完成不闪骨架，慢读只显示一处骨架。刷新保留正文、禁重复点击、失败显示旧数据与重试入口。局部读取面板区分未读取和成功的空列表。写操作的 pending/确认/幂等逻辑不依赖动画。减少动态时取消正文位移和循环骨架，不隐藏状态或错误；偏好在入场中改变也会取消该动画。

## 非菜单、嵌套和特殊路径

| 自有界面 / 边界 | 状态和处理 |
|---|---|
| `/`、`/#…` | HTML 启动、资源失败、会话连接失败/重试、未登录/登录失败、认证失效、未知 hash 回概览；登录独立入场，不提前读运营数据。 |
| 菜单内嵌 | 顶栏搜索/通知，移动遮罩，业务编辑/交付弹层，客服站点/历史与分页/告警/审核，版本说明链接，所有异步组件加载和失败。不是新路由，不重建 Shell。 |
| `/chat/:slug` | 访客独立客服：启动、断网/禁用/拒绝、重试、会话、历史追加、评价。滚动容器和输入框不因轮询重建。 |
| `/chat/:slug/agent` | 坐席登录、会话列表、会话详情、返回列表。状态切换保留原客服认证和权限。错误 slug 或 chunk 加载失败有独立错误文案。 |
| `/pay/:token` | 功能收款、二维码/付款方式、成功/等待/提示。状态轮询不重播页面，不自动再次发起支付。 |
| `/pay/sms-package/:token`、`/pay/identity-package/:token` | 短信套餐、实名套餐/余额充值收款；同源服务端 HTML，不挂载 Vue 或另取动效 CSS。 |
| `/api/pay/wx/oauth`、`oauth-callback` | 外部 OAuth 跳转本身无动画；返回到自有 JSAPI、支付成功和错误提示页面才应用 CSS，不拦截用户手势。 |
| `/api/wechat/open-platform/launch/:state`、`complete/:state` | 预览、继续确认、官方目的地、成功、过期/拒绝。仅自有 HTML 入场；不改 GET/POST、会话绑定、消费时机、跳转或 Referrer/CSP。 |
| `/public/release-notes/:product/:version` | 独立只读服务端说明页；无运营会话或后台资源依赖。 |
| `deploy/support-evaluation-privacy.html` | 可选静态隐私说明，保持静态，无动画、无运行时请求。 |
| 非页面 | 微信官方域名、支付控件、外部隐私链接、邮件客户端、原生浏览器提示、JSON/回调/下载均不接入页面动效。 |

## 复现与后续发版

Node ≥22.13，在干净检出中 `npm ci`、`npm run build`、`npm test`；安装 CI 对应 Playwright 浏览器后 `npm run test:browser`、`npm run test:browser:support` 和 `node test/e2e-payment-page.mjs`。本机可用 `E2E_CHROMIUM_EXECUTABLE` 指定 Chrome，支付脚本用 `CHROME_PATH`。测试只用合成账号/本地夹具，不使用客户 SQLite、密钥或真实微信支付。

本功能分支不升版、不发标签。集成方合并并通过回归后，按新功能升 Authority 自己的次版本，同时更新 package 与 lock 版本；由固定发布提交构建 Dockerfile 的完整镜像（含 dist、server/presentation），记录不可变镜像 digest、制品 SHA256 和提交。不要只替换静态目录。另获部署批准后，备份运行配置与一致性校验过的 SQLite、保留卷及旧镜像指针。验收实际 HTTPS 入口、静态哈希、轻量独立页和运营登录页，不产生业务写入；验收不通过按旧 digest 回切。此变更不含数据库迁移。
