# enx-ui

基于 Next.js 构建的前端应用。

## 技术栈

| 类别     | 技术                                                                       | 版本   |
| -------- | -------------------------------------------------------------------------- | ------ |
| 框架     | [Next.js](https://nextjs.org)                                              | 15.4.4 |
| 构建工具 | [Turbopack](https://turbo.build/pack)                                      | 内置   |
| UI 库    | [React](https://react.dev)                                                 | 19.2.6 |
| 语言     | TypeScript                                                                 | ^5     |
| 样式     | [Tailwind CSS](https://tailwindcss.com)                                    | ^4     |
| UI 组件  | [Radix UI](https://www.radix-ui.com)                                       | -      |
| 状态管理 | [Jotai](https://jotai.org)                                                 | ^2     |
| 数据请求 | [TanStack Query](https://tanstack.com/query)                               | ^5     |
| 图标     | [Lucide React](https://lucide.dev)                                         | -      |
| 错误监控 | [Sentry](https://sentry.io)（运行时 `SENTRY_DSN`，ADR-117）                | ^11    |
| 测试     | [Jest](https://jestjs.io) + [Testing Library](https://testing-library.com) | -      |
| 代码格式 | [Prettier](https://prettier.io) + [ESLint](https://eslint.org)             | -      |

## 快速开始

```bash
npm run dev
```

打开 [http://localhost:3000](http://localhost:3000) 查看应用。

## 常用命令

```bash
npm run dev        # 启动开发服务器（Turbopack）
npm run build      # 构建生产版本
npm run start      # 启动生产服务器
npm run test       # 运行测试
npm run lint       # 代码检查
npm run format     # 代码格式化
```

## UI language configuration (runtime)

The UI language is set by two runtime environment variables, read on every request, so one image serves every environment (ADR-108).

| Variable              | When unset                | Accepted values                                                                                                      |
| --------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `UI_LANGUAGES`        | Offers both `en` and `zh` | `en`, `en,zh` (either order), or `zh` for `EDITION=cn AUTH_PROVIDER=none`; whitespace is trimmed |
| `UI_DEFAULT_LANGUAGE` | `en` (or `zh` when only Chinese is offered) | `en` or `zh`; must be in `UI_LANGUAGES` when that is set                                                             |

- `UI_LANGUAGES=en`: English only. Hides the language switch (desktop header, mobile menu, `/welcome` header), the other-language links in the footer and on legal pages, and the language bar (it does not write `catglish_language_bar_shown`). `/zh`, `/zh/pricing`, `/zh/privacy`, `/zh/terms`, `/zh/refund` and `/zh/data-sources` redirect with HTTP 307 to the unprefixed English URL, query string kept (a percent-encoded locale such as `/%7Ah` is matched too). `/welcome` renders English even with a `catglish_ui_language=zh` cookie. Canonical, hreflang and the sitemap list English URLs only.
- `UI_LANGUAGES=zh` on the China review site: offers only Simplified Chinese. The language switch, language suggestion and alternate-language links are hidden. `/en` and its localised public pages redirect with HTTP 307 to the unprefixed Chinese URLs, preserving the query. Canonical, hreflang and the sitemap list Chinese URLs only.
- `UI_LANGUAGES` unset or `en,zh`: behaviour is unchanged. With `UI_LANGUAGES` unset, an unrecognised `UI_DEFAULT_LANGUAGE` still falls back to `en`.
- The explanation language (ADR-129) is a separate preference and is not affected.

### Invalid configuration

These make the production launcher print an error naming the variable and exit non-zero:

- `UI_LANGUAGES` set but empty (`UI_LANGUAGES=`) or with an empty entry (`en,,zh`, `en,`);
- `UI_LANGUAGES` with an unknown code (`fr`, `EN`), or `zh` outside the China review site;
- with `UI_LANGUAGES` set, an unknown `UI_DEFAULT_LANGUAGE` (including the empty string) or one outside the offered languages (`UI_LANGUAGES=en` with `UI_DEFAULT_LANGUAGE=zh`).

### Where start-up validation runs

The production image is built by the Cloud Native Buildpack in `cnb/nextjs-standalone` (`bin/build`). It copies `scripts/launch.mjs` and `src/lib/uiLanguage.ts` into the image next to the standalone server, and the launcher validates the variables with that same resolver (Node runs the TypeScript directly) before starting the server. The `Containerfile` build copies the same two files. `next dev` and `next start` do not go through the launcher, so they skip this check; an invalid value throws on the first request instead. `scripts/smoke-runtime.sh` runs the same build artifact with the variable unset and with `UI_LANGUAGES=en`, and checks that each invalid configuration above stops the artifact at start-up. With `SMOKE_IMAGE` set it runs against the built image, which is how CI smoke-tests the CNB image.

## Website theme switching

Set `ENX_THEME_SWITCH_ENABLED=true` in the running website deployment to enable the theme selector in the site footer and on `/settings`. The default is light only. With the flag off, the website renders in light mode from first paint and hides the footer selector. Settings displays Light with all theme choices disabled and explains that theme switching is unavailable in this release. This setting takes effect on a server restart with the same build.

For the first international production release, set `ENX_THEME_SWITCH_ENABLED=false` in AWS (wiloon/w10n-config#906). Only the literal value `true` enables switching. Locked mode preserves the timestamped browser-local theme preference and ignores OS appearance changes.

Compatible extensions (wiloon/enx#2209) read `GET /theme-policy` on their configured website origin. The public, unlocalized endpoint returns HTTP 200 with exactly `{ "themeSwitchEnabled": boolean }` and `Cache-Control: no-store`. It requires no authentication, exposes no account data, and reads the deployment's runtime setting. Existing extension origin permissions and theme preference messages continue to apply.

## Reading positions and pinned sentences

Set `ENX_READING_POSITIONS_ENABLED=true` on the running website to enable the signed-in list and its navigation entry. The default is off in both editions. China public review redirects the route to the home page. The API has its own `READING_POSITIONS_ENABLED` setting and rollout follows [ADR-175](../docs/architecture/adr-175-server-backed-reading-data.md).

Set `ENX_PINNED_SENTENCES_ENABLED=true` to enable the signed-in Pinned Sentences library and its navigation entry independently. The library requires `PINNED_SENTENCES_ENABLED=true` on the API to read or remove pins. Both reading features default to off in both editions, and China public review redirects either library path to the home page.

## Review

Set `ENX_REVIEW_ENABLED=true` on the running website to enable `/review` and its signed-in navigation entry. Only the literal value `true` enables it. The page returns 404 by default, and China public review mode redirects it to the home page. This switch controls the website only.

## Extension popup statistics policy (runtime)

`ENX_POPUP_STATS_ENABLED` defaults to false for HomeLab and production. Set `ENX_POPUP_STATS_ENABLED=true` in the running website deployment to explicitly enable the popup statistics card for all users of compatible extensions. Only the literal value `true` enables it; unset, empty, `false` and malformed values all disable it. The production launcher accepts these values without validation errors. Restart or redeploy the same website build with the desired environment value; no extension rebuild or per-account preference is required.

Compatible extensions read `GET /popup-policy` from their configured website origin. The public, unlocalized endpoint returns HTTP 200 with exactly `{ "popupStatsEnabled": boolean }` and `Cache-Control: no-store`. It requires no authentication and exposes no account data. Deploy the website policy endpoint before releasing the compatible extension consumer (#2333). Existing extensions continue to behave as before.

## 运行时配置：版本（EDITION）与认证（AUTH_PROVIDER）

同一个镜像通过运行时环境变量选择版本，不需要重新构建（ADR-031）。启动器 `scripts/launch.mjs` 在启动时校验，非法值会直接退出并在日志中指出变量名。

| 变量            | 取值                      | 说明                                                                           |
| --------------- | ------------------------- | ------------------------------------------------------------------------------ |
| `EDITION`       | 未设置 / `global` / `cn`  | 默认 `global`。`cn` 为中国公开审查版站点外壳（#1424）；其他值启动失败。        |
| `AUTH_PROVIDER` | 未设置 / `clerk` / `logto` / `none` | 默认 `clerk`。`none` 仅允许与 `EDITION=cn` 同时使用（ADR-113），否则启动失败。 |

`EDITION=cn AUTH_PROVIDER=none` 的行为：

- 不需要 Clerk 凭据，也不需要 enx-api：首页、定价（人民币充值预览）、隐私、条款、退款、数据来源页面直接渲染；浏览器请求全部同源，不加载 Sentry。
- 页脚显示 `星钺英语阅读 · © <年份> 星钺（大连）科技有限公司 · 辽ICP备2026029069号-1`（链接到 https://beian.miit.gov.cn/）；公安备案号目前为空，填写后自动显示备案链接。主体信息集中在 `src/lib/cnEdition.ts`。
- `/app`、登录/注册、`/welcome`、`/join/*`、`/invite/*`、`/extension/connected`、`/reader/sample`、`/help` 等需要账号的路由一律重定向到 `/`。
- 首页显示不可点击的“浏览器扩展即将上线”，演示区使用同源产品示意图（`public/landing/cn-reading-demo.webp`），不加载视频。
- 站点地图和 robots 使用 `SITE_URL`，不包含帮助页。

`AUTH_PROVIDER=none` 只用于接入 Logto 之前的公开审查阶段（ADR-113 Decision 2）；中国版正式部署时改为 `AUTH_PROVIDER=logto`。

`EDITION=cn` alone leaves English as the default UI language. Set `UI_DEFAULT_LANGUAGE=zh` to make Chinese the default while both languages are offered.

For a Simplified Chinese-only review site, set `EDITION=cn AUTH_PROVIDER=none UI_LANGUAGES=zh SITE_URL=https://catglish.net`. Leave `API_BASE_URL` unset. To offer both UI languages on the review site, omit `UI_LANGUAGES`.

本地验证：`pnpm exec playwright test --project=chromium-cn`（`e2e/cn-edition.spec.ts`，使用独立端口 3002 与 `.next-cn` 构建目录），以及 `task test:ui:smoke`（启动器的失败与成功用例）。

### Logto web deployment (runtime)

Set `AUTH_PROVIDER=logto` and configure a Traditional Web Application in Logto. The following settings are read on the server at runtime and validated by the standalone launcher. Clerk credentials are unnecessary in this mode.

| Variable | Purpose |
| --- | --- |
| `LOGTO_ENDPOINT` | Logto origin, e.g. `https://auth-dev.catglish.net` |
| `LOGTO_APP_ID` | Logto web application ID, also accepted by enx-api `OIDC_AUTHORIZED_PARTIES` |
| `LOGTO_APP_SECRET` | Server-only application secret |
| `LOGTO_COOKIE_SECRET` | Server-only session encryption secret, at least 32 characters |
| `LOGTO_API_RESOURCE` | API resource indicator, identical to enx-api `OIDC_AUDIENCE` |
| `LOGTO_BASE_URL` | Canonical website origin, used for callback and logout |
| `LOGTO_WECHAT_ENABLED` | Defaults to off when unset or `false`. Accepts only the exact values `true` and `false`. Direct WeChat selection requires `true`, `EDITION=cn` and `AUTH_PROVIDER=logto`. |
| `LOGTO_WECHAT_IDP_NAME` | Required for direct WeChat selection. Use the configured WeChat Web connector's IdP name. The connector ID is a separate value. |

Register `<LOGTO_BASE_URL>/auth/logto/callback` as the redirect URI and `<LOGTO_BASE_URL>/` as the post sign-out redirect URI. The SDK stores the session in an encrypted cookie and refreshes the resource token in a local route handler. Client requests to `/api/*` continue to relay to enx-api.

Both WeChat settings are server-only. The standard website sign-in and sign-up routes pass `directSignIn: { method: 'social', target: idpName }` to `handleSignIn` in `@logto/next` 5.0.3. The SDK serializes the option as `direct_sign_in=social:<IdP name>` and owns the callback, state, PKCE and cookies. With the flag off, the same routes use the generic hosted Logto experience. Use an isolated Logto deployment and test user for email/password sign-in.

#### China WeChat rollout (#1952)

Ship the web image with `LOGTO_WECHAT_ENABLED=false`. Public activation waits for #2077 lifecycle support, including #2519 revocation and #2518 admin safeguards, and verified unionid eligibility in #2078 after #2513. Keep the existing payment rollout gates.

Once those prerequisites pass, access production Logto through SSH forwarding. Configure WeChat Web as the sole social connector and the sole sign-in and sign-up method in the hosted Sign-in experience. Leave email and phone collection optional and serve the Catglish logo from our domain. Keep email/password on the isolated deployment. The China extension opens hosted Logto directly, so its exposure follows the hosted settings.

Enable direct selection using the same web image:

```dotenv
EDITION=cn
AUTH_PROVIDER=logto
LOGTO_WECHAT_ENABLED=true
LOGTO_WECHAT_IDP_NAME=wechat-web
```

Replace `wechat-web` with the production connector's actual IdP name. In #1952, verify real QR authorization, the callback to catglish.net, authenticated API access and sign-out, and unchanged global Clerk website and extension behavior. Retain the access-token mappings `wechat_unionid: context.user.identities.wechat?.userId` and `name: context.user.name`. Confirm the real connector's identity target and verify the claim contains unionid rather than the openid fallback, without logging tokens or identifiers (ADR-036 Decisions 4 and 7).

To roll back, set `LOGTO_WECHAT_ENABLED=false` before restoring an older web image and remove WeChat from the hosted Sign-in experience. Verify from signed-out standard website and China extension sessions that both omit WeChat.
