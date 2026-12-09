---
status: accepted
date: 2026-12-08
related: supersedes ADR-037 Decision 4（#1656）；只重述现行规则，不改规则
---

# ADR-121：本地套件缺凭据时，需要登录的用例显式 skip

## Context

登录用例需要 dev 实例的 `CLERK_SECRET_KEY` 和测试用户。没有凭据的环境（新机器、贡献者）仍应能跑本地套件，但不能让缺凭据看起来像通过。

## Decision

- 本地套件里，需要登录的用例在 `CLERK_SECRET_KEY` 或 `E2E_CLERK_USER_EMAIL` 缺失时 `test.skip` 并写明原因。
- 不需要登录的用例（options 页、未登录 popup 等）在任何环境都能跑。
