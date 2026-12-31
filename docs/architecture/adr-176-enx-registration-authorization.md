---
status: accepted
related: adr-173、adr-062、adr-172、adr-174、#2575、#2555
---

# ADR-176：由 ENX 授权账号注册

Clerk 和 Logto 提供外部身份验证。一次社交认证可以登录已有的外部身份，也可以首次创建该身份。Logto 的微信探针在审计记录中区分了这两种情况，两者的标准认证回调均可验证身份。外部身份的创建时机与 ENX 账号的生命周期各自独立（[#2575](https://github.com/wiloon/enx/issues/2575#issuecomment-8238881104)）。

在 [ADR-173](adr-173-explicit-account-provisioning.md) 的显式注册边界内，ENX 服务端签发短期注册尝试，并将其与这次认证事务关联。Clerk 或 Logto 的适配器通过服务端验证的认证完成结果确定外部身份，并与同一次尝试、签发方、应用实例和部署核对。用户明确确认创建 ENX 账号后，建档入口才可使用这次尝试。注册和登录可以共用一个社交认证入口，已有 ENX 账号的用户直接登录。普通登录会话只提供身份，外部平台的注册事件无需参与建档授权。

建档与消费授权在同一事务中完成。原账号存在时，同一次授权的有效重试返回原账号。消费记录与账号生命周期独立，至少保留到该授权不再可能被接受，防止已用授权重建已注销的账号。注销后的重新注册需要新授权，并按 [ADR-062](adr-062-account-deletion-and-disable.md) 和 [ADR-174](adr-174-china-account-identity-ban.md) 执行准入和权益规则。

[#2555](https://github.com/wiloon/enx/issues/2555) 落地这个契约。在建档时能从同一次认证验证实际登录方式的情况下，才可向可选的注册方式字段提供证据（[#2646](https://github.com/wiloon/enx/issues/2646)）。
