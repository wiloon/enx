---
status: accepted
related: adr-062（决定 6，撤销会话）、adr-036（决定 3，Logto）、#2517、#2077、#2519
---

# ADR-172：国内版撤销会话后立即拒绝旧访问令牌

管理员撤销会话用于处理疑似会话被盗。Logto 撤销会话和刷新授权后，已签发的访问令牌仍可通过离线 JWT 验证，直到令牌到期。仅缩短令牌有效期仍会留下可以调用 API 的时间窗口。

国内版由 ENX API 执行即时失效。管理员的撤销请求成功后，任何 API 实例都拒绝此次撤销之前或同时签发的旧访问令牌。成功需要同时完成 Logto 会话及刷新授权撤销和 ENX 本地失效状态的持久化。账号保持可用，用户重新登录后可以取得在撤销边界之后签发的令牌。该规则落实 [ADR-062 决定 6](adr-062-account-deletion-and-disable.md) 在 [Logto 部署](adr-036-china-edition-authentication-logto.md) 中的要求。海外版沿用现有的 Clerk 行为。
