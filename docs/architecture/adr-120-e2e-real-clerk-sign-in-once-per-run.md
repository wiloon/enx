---
status: accepted
date: 2026-12-08
related: supersedes ADR-037 Decision 3–4（登录部分）和 ADR-109（#1656）；只重述现行规则，不改规则
---

# ADR-120：E2E 用 `@clerk/testing` 真登录，每次运行登录一次，不做鉴权旁路

## Context

扩展的 token 来自真实的 clerk-js 和 `syncHost` 会话同步，不是测试里能替换的一个 HTTP 头。每条用例各自登录会让一次运行登录几十次，撞上 Clerk 按 IP 和按实例的限流。

## Decision

- enx-chrome 和 enx-ui 的 E2E 都用 `@clerk/testing` 真登录：`clerkSetup()` 换 Testing Token，`clerk.signIn()` 用 ticket 登录。
- E2E 只用 Clerk **development** 实例。若换实例，`DEV_CLERK_PUBLISHABLE_KEY` 和 `config.toml` 的 issuer 要一起改。
- 测试用户用 Clerk 测试邮箱格式（`xxx+clerk_test@...`），只建在 dev 实例；密钥只从环境变量读。
- 每次运行在 setup project 里登录一次，把会话保存到不进 git 的文件。enx-ui 的用例用 `storageState` 加载；enx-chrome 每条用例仍用全新的临时 profile，在扩展同步之前把保存的会话恢复进去。
- 改变会话的用例（登出、切换账号）不用共享会话，自己登录。
- 保存的会话不可用时，重新登录一次并覆盖文件，每个 worker 最多一次。
- 扩展 ID 变了，`config.toml` 的 `authorized-parties` 必须同步，否则登录用例在 enx-api 上 401（`azp` 校验在正常工作）。
- fixture 和 project 的布局见 `docs/agents/testing.md`。

## Alternatives considered

- **测试专用的鉴权旁路**（扩展或 enx-api 认一个测试 token）：不需要密钥，但生产代码里多一条「某个条件下不验签」的分支，构建开关一旦出错整条鉴权失效；且绕过了 `syncHost` 同步、`getToken()` 重试和 `azp` 校验这些真正出过事故的环节。不采用。
