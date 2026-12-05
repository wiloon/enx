# ADR-037：enx-chrome E2E 改为「本地三件套 + `@clerk/testing` 真登录」——不做测试专用的鉴权旁路，需要登录的用例在缺少凭据时显式 skip

| 字段 | 值 |
| --- | --- |
| **状态** | Accepted — 2026-09-25；Amended by ADR-109（Decision 3：每次运行只登录一次，用例复用保存的登录态）。Decision 1-5 已实现（分支 `feat/e2e-clerk-testing`）。需要登录的用例尚未在真实凭据下跑通过一次：实现时 AI 会话无权读取 Clerk secret key，由维护者本地跑（见「验证」） |
| **日期** | 2026-09-25 |
| **关联** | [`adr-015-cognito-to-clerk-auth-migration.md`](adr-015-cognito-to-clerk-auth-migration.md)（Clerk 取代 Cognito；扩展经 `syncHost` 同步网站会话）、[`adr-034-site-support-on-demand-injection-and-generic-content-detection.md`](adr-034-site-support-on-demand-injection-and-generic-content-detection.md)（`content_scripts.matches` 收窄）、`docs/tasks/BACKLOG-2026-09-24-preexisting-issues.md` §2 |

---

## Context

`enx-chrome/e2e/` 的 Playwright 用例在 Clerk 迁移（ADR-015）之后事实上全部失效，失效原因有四层，彼此独立：

1. **登录是假的。** `helpers.ts:seedLoggedInState()` 往 `chrome.storage.local` 写一个假 `accessToken`——这是 Cognito 时代的会话形态。现在后台每次调 API 都用 Clerk 客户端 `session.getToken()` 现铸 JWT（`background.ts:getSyncedClerk`），storage 里的 token 没人读。高亮（`getWords`）、查词、翻译全部需要 token，所以所有 content 用例都失败。
2. **扩展指向 homelab。** `e2e/fixtures.ts` 固定加载 `dist-homelab`，扩展打到 `https://enx-api.wiloon.lab`；而 `playwright.config.ts` 在 :8090 起的本地 enx-api 没有任何用例用到。
3. **内容脚本根本不在测试页上。** ADR-034 之后 `content_scripts.matches` 只剩 X / RSSX / enx-ui 三类站点；测试 fixture 页面由 `http-server` 起在 `localhost:8080`，不在名单里，`helpers.ts:enableLearningMode()` 直接 `chrome.tabs.sendMessage` 给一个不存在的内容脚本。
4. **用例和 UI 脱节。** `popup-login.spec.ts` 断言的还是 "Sign in with email or Google (AWS Cognito)." 文案。

现有的 `enx-api/clerktest` 包（本地 JWKS + 自签 JWT）只服务 Go 单测，扩展这一侧没有对应物：扩展的 token 来自真实的 clerk-js，不是我们能在测试里替换的一个 HTTP 头。

Clerk 官方给 E2E 的方案是 `@clerk/testing`：`clerkSetup()` 用 `CLERK_SECRET_KEY` 换一个 Testing Token（绕过 dev 实例的 bot 检测）；`clerk.signIn({ page, emailAddress })` 用 Backend API 给指定用户签发 sign-in token 并走 ticket 策略登录，跳过第一因素验证（如邮箱验证码）；用户若启用了 MFA 或有待完成的 session task，仍需完成（[生产测试指南](https://clerk.com/docs/guides/development/testing/test-against-production)）。自 2025-08 起 Testing Token 也支持生产实例（[changelog](https://clerk.com/changelog/2025-08-19-production-testing-tokens)、[生产测试指南](https://clerk.com/docs/guides/development/testing/test-against-production)），但要求部署后的生产域名和生产 secret key，官方推荐用 sign-in token 而非在生产开 test mode。ENX 的 E2E 仍只用 development 实例（Decision 4、Consequences），这是本项目的选择，不是 Clerk 的能力限制。

## Options Considered

### A. 测试专用鉴权旁路（扩展或 enx-api 认一个测试 token）

扩展在 `environment === 'test'` 时跳过 Clerk、直接用注入的 token；enx-api 在 dev-mode 下信任 `clerktest` 的 JWKS。

| Pros | Cons |
| --- | --- |
| 不需要任何密钥，CI 里也能跑 | 生产代码里多一条「某个条件下不验签」的分支——扩展和 API 都是鉴权边界，这类分支一旦被错误的构建开关打开就是整条鉴权失效（env.ts 的生产 API URL 守卫就是为同类风险加的）；而且测的不再是真实链路：`syncHost` 会话同步、`getToken()` 重试、`azp` 校验这些真正出过事故的环节（见 `enx-chrome-false-session-expired` 相关记录）全部被绕过 |

### B.（采用）本地三件套 + `@clerk/testing` 真登录

扩展构建成指向本地的变体，Playwright 起本地 enx-api（:8091）和 enx-ui（:3000），在 enx-ui 页面上 `clerk.signIn()`，扩展经 `syncHost` 同步到这个会话。

| Pros | Cons |
| --- | --- |
| 零生产代码改动；测的是用户真实走的链路（网站登录 → 扩展同步 → 后台铸 JWT → enx-api JWKS 验签 + `azp` 校验）；Clerk 官方支持的方式 | 需要 dev 实例的 `CLERK_SECRET_KEY` 和一个测试用户；依赖 Clerk dev 实例在线（网络、限流）；每条用例都要起 enx-ui，本地首次冷启动慢 |

### C. 继续对着 homelab 跑

| Pros | Cons |
| --- | --- |
| 不用起本地服务 | 共享环境、共享数据库，用例之间和用例与人之间互相污染；homelab 部署状态决定测试结果，失败时分不清是代码还是环境；`playwright.homelab.config.ts` 作为人工冒烟保留，不作为回归套件 |

## Decision

1. **扩展的 E2E 构建变体 `dist-e2e`。** `pnpm build:e2e` = `development` target，API 保持该 target 的 `localhost:8091`（Playwright 在同一端口起本地 enx-api），`syncHost`/enx-ui 为 `localhost:3000`。设置 `VITE_ENX_UI_ORIGINS=http://localhost:3000`，另用构建期 `VITE_CONTENT_SCRIPT_ORIGINS=http://localhost:8765` 把 fixture 服务器加入通用 `contentScriptOrigins`，使内容脚本常驻注入测试页。8765 是普通站点，不是 Reader 或 RSSX：不加入 `uiOrigins`、`rssxOrigins` 或 `externally_connectable`，也不写 enx-ui 的安装态与学习模式标记。保留 fixture 原有的 `http://localhost:8765/*` host permission：`buildManifest` 把通用 `contentScriptOrigins` 的 patterns 同时加入 `host_permissions`，让现有 E2E helper 能通过 `tab.url` / `tabs.query({ url })` 找到测试 tab；不增加宽泛的 `tabs` 权限。RSSX 移入专用列表后，各声明 target 的通用列表均为空，仅 E2E override 加入 fixture，因此默认发布构建不增加 host permission；`rssxOrigins` 仍只生成内容脚本 matches，不生成 host permission。这个测试构建参数不进入发布产物。`fixtures.ts` 加载 `dist-e2e`，缺失时报错提示先构建，而不是悄悄加载别的目录。
2. **本地回归套件的 Playwright 起本地三件套，不指向 homelab。** enx-api 用每次运行独立的临时 `DB_PATH`（不复用开发机的 `/var/lib/enx-api/enx.db`），Clerk issuer / `azp` 允许列表沿用 `config.toml` 默认值（已含 `http://localhost:3000` 和扩展 ID `chrome-extension://combdcldlodkikjfhjbdbogjlfmnbjkf`）。enx-ui 只在提供了登录凭据时才启动（它自己也需要 `CLERK_SECRET_KEY`），`API_BASE_URL` 指向本地 enx-api。
3. **登录走 `@clerk/testing`，按用例登录。** worker-scoped fixture 调 `clerkSetup()`，因为它把 `CLERK_TESTING_TOKEN` 写到当前进程的环境变量，必须在使用该 token 的 worker 中执行；需要登录的用例通过依赖该 fixture 的 `signedIn` fixture：在可配置的网站 origin 上（本地默认 `localhost:3000`）`clerk.signIn({ page, emailAddress: E2E_CLERK_USER_EMAIL })`，再轮询扩展后台的 `validateSession`，直到扩展确认已同步到会话。不用 `storageState` 复用登录态：扩展测试用的是 `launchPersistentContext`（加载扩展的唯一方式），每条用例一个全新临时 profile；ticket 登录只需一次 Backend API 调用，按用例登录的代价可以接受，换来用例之间零共享状态。

   登录态复用规则见 [ADR-109](adr-109-e2e-signs-in-once-per-run.md)，该 ADR 修订本条。

4. **本地套件缺凭据时显式 skip，不假装通过。** 本地需要登录的用例在 `CLERK_SECRET_KEY` 或 `E2E_CLERK_USER_EMAIL` 缺失时 `test.skip` 并写明原因；不需要登录的用例（options 页、未登录 popup）任何环境都能跑。测试用户用 Clerk 测试邮箱格式（`xxx+clerk_test@...`，验证码固定 `424242`），只建在 dev 实例。密钥只从环境变量读，不进仓库、不进 `.env` 模板以外的任何文件。
5. **删掉 Cognito 时代的假登录。** `seedLoggedInState()` / `login()` 删除；`popup-login.spec.ts` 按现在的 Clerk 登录界面重写。

6. **HomeLab 人工冒烟。** 内部 beta 前及发布前手动运行一个小型 Clerk dev 实例套件，不设计划任务或 CI。它只检查本地栈看不到的部署配置与密钥、ingress/TLS、真实扩展 ID 及其 CORS、生产式镜像和已有数据上的迁移；新功能 E2E 留在本地套件。HomeLab 使用可配置的 `signedIn` origin 且不写本地种子数据，缺凭据时报错而非跳过，避免人工运行空通过。

## Consequences

- 生产 Clerk 切换（`clerk-production-instance`）不影响本 ADR：E2E 永远用 dev 实例。反过来，dev 实例如果被删或换域名，`targets.ts` 的 `DEV_CLERK_PUBLISHABLE_KEY` 和 `config.toml` 的 issuer 要一起改。
- 扩展 ID 变了（`manifest.json` 的 `key` 被换），`config.toml` 的 `authorized-parties` 必须同步，否则所有登录用例在 enx-api 上 401——这是 `azp` 校验在正常工作，不是测试坏了。
- 用例顺序依赖（backlog §2 记录的 `options-page.spec.ts` 单跑过、整跑挂）在这个结构下没有了扩展侧的来源：context fixture 本来就是每用例一个新 profile。若仍复现，来源只能是服务端（fixture 服务器或 enx-api 数据库），届时按服务端排查。

## 验证

- Manifest 单测：fixture 同时位于 `host_permissions` 与 `content_scripts[0].matches`，不在 `externally_connectable`，也不被识别为 UI/RSSX；RSSX 列表本身不生成 host permission，默认 production/homelab host permissions 保持不变。
- 不需要登录的用例：本地可跑（`pnpm build:e2e && pnpm test:e2e`）。
- 需要登录的用例：`CLERK_SECRET_KEY=sk_test_... E2E_CLERK_USER_EMAIL=e2e+clerk_test@example.com pnpm test:e2e`。首次需在 Clerk dashboard（dev 实例 rational-deer-4450）建这个用户。
- **enx-ui 也用同一套（2026-09-28）**：`enx-ui/e2e/fixtures.ts` 提供同名 `signedIn` fixture（`clerkSetup()` 按 worker 取 Testing Token，`clerk.signIn()` 在 `/` 上登录，不涉及扩展同步），`billing.spec.ts` 所有用例先登录、账单 API 仍用 `page.route` 桩掉；缺凭据时整份 skip。运行：`set -a; . ./.env.local; set +a; E2E_CLERK_USER_EMAIL=e2e+clerk_test@example.com pnpm test:e2e`（`playwright.config.ts` 的 `webServer.env` 会用占位 key 覆盖 `.env.local`，所以必须先 export）。测试用户 `e2e+clerk_test@example.com` 已在 dev 实例建好。

## 修订记录

- 2026-10-23（#231）：依照 owner 已确定的「Reader 识别来自所选 target 的 `uiOrigins`」，把 fixture 注入从借用 UI origins 改为独立的构建期通用注入列表，保持 fixture 普通站点行为与本 ADR 的真实登录测试方案。

- 2026-10-23（#231，第二轮审查）：修正上一轮拆分列表时误删 fixture host permission 的说明，保留 ADR-037 原有的测试 tab URL 可见性；补充 manifest 验证边界，默认发布构建与 RSSX 权限不变。

- 2026-10-31（#472）：记录 owner 已确定的 HomeLab 人工冒烟范围；明确 `signedIn` 的 origin 可配置，缺凭据的 skip 仅适用于本地套件，避免 HomeLab 空通过。

- 2026-11-05（#585）：将 setup project 更正为现有的 worker-scoped fixture，确保 Testing Token 的环境变量到达使用它的 worker。
