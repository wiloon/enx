---
status: accepted
date: 2026-12-08
related: supersedes ADR-037 Decision 1–2（#1656）；只重述现行规则，不改规则
---

# ADR-119：扩展 E2E 用 `dist-e2e` 构建变体，回归套件对着本地栈跑，不指向 homelab

## Context

扩展的回归 E2E 需要一个确定、可丢弃的环境。共享的 homelab 有共享数据库和不确定的部署状态，失败时分不清是代码还是环境。

## Decision

- 扩展有一个专用的 `dist-e2e` 构建变体（`pnpm build:e2e`）：API 指向本地 enx-api，`syncHost` 指向本地 enx-ui，永远不指向 homelab。
- fixture 服务器的 origin 只在这个变体里加入内容脚本注入，使内容脚本常驻测试页。这个测试构建参数不进入发布产物。
- `fixtures.ts` 加载 `dist-e2e`；目录缺失时报错并提示先构建，不悄悄加载别的目录。
- 本地回归套件的 Playwright 起本地 enx-api（每次运行独立的临时 `DB_PATH`，不复用开发机的数据库）和 fixture 服务器；enx-ui 只在提供登录凭据时才起（它还需要 `CLERK_SECRET_KEY`），其 `API_BASE_URL` 指向本地 enx-api。Clerk issuer 与 `azp` 允许列表沿用 `config.toml` 默认值。
- `VITE_CONTENT_SCRIPT_ORIGINS`、`host_permissions` 等 manifest 细节见 `enx-chrome/src/config/manifest.ts`、单测 `enx-chrome/src/__tests__/manifest.test.ts` 和 `docs/agents/testing.md`。

## Alternatives considered

- **对着 homelab 跑回归套件**：不用起本地服务，但共享环境、共享数据库让用例之间、用例与人之间互相污染，homelab 的部署状态决定测试结果。homelab 只作为人工冒烟（见 ADR-122），不作为回归套件。
