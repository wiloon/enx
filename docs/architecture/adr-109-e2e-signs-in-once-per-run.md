---
status: superseded by ADR-120
date: 2026-12-04
related: adr-037（本 ADR 修订其 Decision 3「按用例登录、不用 storageState」）、#1482、#1489
---

# ADR-109：E2E 每次运行只登录一次，用例复用保存的登录态

ADR-037 Decision 3 规定需要登录的用例各自 `clerk.signIn()`，不复用登录态；enx-ui 也照此实现。一次完整运行因此要登录几十次，每次都调用 Clerk 的 Backend API 和 Frontend API。Clerk 按 IP 和按实例限流，ser8 上的夜间运行和推送前校验共用一个 dev 实例和一个 IP。Clerk 官方的 Playwright 指南的做法是：在 setup project 里登录一次，用 `storageState` 保存会话，其余用例加载它。

所有者决定（2026-12-04）：改为每次运行只登录一次，enx-ui 和扩展都改。

## 决策

- 每次运行在 Playwright 的 setup project 里登录一次，把登录态保存到不进 git 的文件。Testing Token（`clerkSetup()`）照旧。
- enx-ui：需要登录的用例通过 `storageState` 加载这份登录态。
- 扩展：每条用例仍然用全新的临时 profile（ADR-037「用例之间零共享状态」不变），打开 profile 后、扩展同步之前，把保存的 enx-ui 登录态（cookie 和 localStorage）注入进去。
- 改变会话的用例（登出、注销、切换用户）不用共享登录态，自己登录。
- 加载后发现登录态已失效时，重新登录并覆盖文件，每个 worker 最多一次。

## 后果

- 一次运行的 Clerk 登录从「每条用例一次」降到「一次，加上每个 worker 最多一次兜底」。
- Playwright 的 setup project 失败时，依赖它的项目不会运行，独立的未登录项目仍可运行。
- 扩展的注入做法要先验证能让扩展同步到会话。验证不通过，扩展退回 ADR-037 的按用例登录，enx-ui 部分不受影响。
- 用例可能依赖共享会话上的服务端状态（例如用户词表）。改动会话的用例已经隔离，其余用例之间的数据依赖按现在的做法处理，本 ADR 不改。
