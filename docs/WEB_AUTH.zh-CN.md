[English](WEB_AUTH.md) | [简体中文](WEB_AUTH.zh-CN.md)

# 网页与 App 访问认证

`web/backend/auth.mjs` 负责实例业务 API、SSE 流、附件下载和静态资源的认证，本机回环访问同样适用。Web 服务在校验实例会话前单独处理几类请求，包括校验来源的本机发行目录（`/api/releases`）、实例探测（`/auth/instance`）、带独立密钥的入站 Webhook（`/api/webhooks/*/ingest`、`/h/*`），以及凭专用票据读取的已发布游戏资源。[实例路由](../web/backend/server.mjs#L149-L173)

## 1. 访问令牌（`web.accessToken`）

- 正式部署在数据根 `config/deployment.json` 的 `web.accessToken` 中保存独立的 32 字节随机令牌（base64url 编码，至少 43 字符）。
- 该令牌独立于内部网关通信凭据，绝不写入源码仓库。
- 新部署自动生成；若配置缺失或长度不足，Web 进程直接拒绝启动。

## 2. 各端认证方式

- **iOS / Android 原生客户端**：在连接界面通过中转 Hub 账号密码登录（或凭邀请码注册），由 Hub 签发会话令牌（iOS 存系统 Keychain，Android 存加密存储），请求时携带 `Authorization: Bearer <hubSessionToken>` 并选择在线电脑节点；若脚本或客户端直连本机/自管实例，同样可使用 `Authorization: Bearer <web.accessToken>`。
- **通过中转 Hub 打开网页。** 登录 Hub 并选择已配对的在线主机，Hub 会将请求转发到该节点。
- **已安装的 Tauri 桌面端。** 启动时从本机部署配置读取 `web.accessToken`，调用 `POST /auth/session` 换取会话，将返回的 Cookie 写入 WebView 后打开工作台。
- **浏览器直连实例**
  - 首次未登录访问根路径或页面时，仅返回状态码 `401` 的独立最小登录页（不泄露任何业务数据，启用严格 `Content-Security-Policy` 随机 nonce、`Referrer-Policy: no-referrer` 与 `frame-ancestors 'none'`）。
  - 提交令牌调用 `POST /auth/session`（以 Bearer 头携带，令牌不放入 URL 或 `localStorage`）校验通过后，服务端签发 HMAC-SHA256 签名会话 Cookie：
    - 公网 HTTPS 使用 `__Host-summon_session` 并启用 `Secure`；
    - 本机 HTTP（如 `8787`）使用端口隔离的 `summon_local_session`（非 8787 端口附加 `_<port>`）。
  - Cookie 统一携带 `HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`（30 天有效），活跃使用时按天自动滑动续期；页面刷新、重启浏览器或重启后端服务均不会失效。
  - 由于签名绑定当前 `web.accessToken`，一旦修改正式配置中的令牌并重启 Web，原令牌与所有已签发网页会话立即失效；网页收到 API `401` 后自动回到登录页。

## 3. 失败限流与本机发行回退

- 缺失或无效凭据按底层 TCP 连接源地址（`req.socket.remoteAddress`，不信任伪造的转发头）统计：单来源每分钟最多 **20 次**，全服务每分钟最多 **200 次**（来源跟踪表上限 4096 条），超限返回 `429` 与 `Retry-After: 60`。
- 通过反向隧道访问时，公网访客可能共享同一本地来源额度；但已持有效令牌或有效签名 Cookie 的合法请求不受失败计数影响，防止攻击者锁死正常用户。
- 签名会话无状态校验，不占用服务端会话表内存。此限流专用于认证失败节流，不替代公网边界流量防护。
- 通过来源校验的本机回环请求可直接读取本机公开发行物。远端访问 `/api/releases` 需要有效的实例会话或访问令牌，返回 GitHub 发行目录和下载直链。`?local=1` 仅供本机查询。
