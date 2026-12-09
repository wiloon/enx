---
status: accepted
date: 2026-12-08
related: supersedes ADR-037 Decision 6（#1656）；只重述现行规则，不改规则
---

# ADR-122：HomeLab 人工冒烟，内部 beta 和发布前手动运行

## Context

本地栈看不到部署配置与密钥、ingress/TLS、真实扩展 ID 及其 CORS、生产式镜像和已有数据上的迁移。回归套件不指向 homelab（ADR-119），这些要另有一道检查。

## Decision

- 内部 beta 前及发布前，手动运行一个小型 Clerk dev 实例套件；不设计划任务，不进 CI。
- 范围只含本地栈看不到的部署配置与密钥、ingress/TLS、真实扩展 ID 及其 CORS、生产式镜像和已有数据上的迁移；新功能 E2E 留在本地套件。
- `signedIn` 的网站 origin 可配置，不写本地种子数据。
- 缺凭据时报错而非跳过，避免人工运行空通过；每条用例各自登录，不用共享会话。
