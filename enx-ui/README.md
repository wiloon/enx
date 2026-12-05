# enx-ui

基于 Next.js 构建的前端应用。

## 技术栈

| 类别     | 技术                                                                       | 版本   |
|----------|----------------------------------------------------------------------------|--------|
| 框架     | [Next.js](https://nextjs.org)                                              | 15.4.4 |
| 构建工具 | [Turbopack](https://turbo.build/pack)                                      | 内置   |
| UI 库    | [React](https://react.dev)                                                 | 19.2.6 |
| 语言     | TypeScript                                                                 | ^5     |
| 样式     | [Tailwind CSS](https://tailwindcss.com)                                    | ^4     |
| UI 组件  | [Radix UI](https://www.radix-ui.com)                                       | -      |
| 状态管理 | [Jotai](https://jotai.org)                                                 | ^2     |
| 数据请求 | [TanStack Query](https://tanstack.com/query)                               | ^5     |
| 图标     | [Lucide React](https://lucide.dev)                                         | -      |
| 错误监控 | [Sentry](https://sentry.io)                                                | ^9     |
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

| Variable              | When unset                  | Accepted values                                                                                           |
|-----------------------|-----------------------------|-----------------------------------------------------------------------------------------------------------|
| `UI_LANGUAGES`        | Offers both `en` and `zh`   | Comma-separated language codes that include `en`: `en` or `en,zh` (`zh,en` too); whitespace around a code is trimmed |
| `UI_DEFAULT_LANGUAGE` | Treated as `en`             | `en` or `zh`; must be in `UI_LANGUAGES` when that is set                                                  |

- `UI_LANGUAGES=en`: English only. Hides the language switch (desktop header, mobile menu, `/welcome` header), the other-language links in the footer and on legal pages, and the language bar (it does not write `catglish_language_bar_shown`). `/zh`, `/zh/pricing`, `/zh/privacy`, `/zh/terms`, `/zh/refund` and `/zh/data-sources` redirect with HTTP 307 to the unprefixed English URL, query string kept (a percent-encoded locale such as `/%7Ah` is matched too). `/welcome` renders English even with a `catglish_ui_language=zh` cookie. Canonical, hreflang and the sitemap list English URLs only.
- `UI_LANGUAGES` unset or `en,zh`: behaviour is unchanged. With `UI_LANGUAGES` unset, an unrecognised `UI_DEFAULT_LANGUAGE` still falls back to `en`.
- The explanation language (ADR-098) is a separate preference and is not affected.

### Invalid configuration

These make the production launcher print an error naming the variable and exit non-zero:

- `UI_LANGUAGES` set but empty (`UI_LANGUAGES=`) or with an empty entry (`en,,zh`, `en,`);
- `UI_LANGUAGES` with an unknown code (`fr`, `EN`) or without `en` (`zh`);
- with `UI_LANGUAGES` set, an unknown `UI_DEFAULT_LANGUAGE` (including the empty string) or one outside the offered languages (`UI_LANGUAGES=en` with `UI_DEFAULT_LANGUAGE=zh`).

### Where start-up validation runs

The production image is built by the Cloud Native Buildpack in `cnb/nextjs-standalone` (`bin/build`). It copies `scripts/launch.mjs` and `src/lib/uiLanguage.ts` into the image next to the standalone server, and the launcher validates the variables with that same resolver (Node runs the TypeScript directly) before starting the server. The `Containerfile` build copies the same two files. `next dev` and `next start` do not go through the launcher, so they skip this check; an invalid value throws on the first request instead. `scripts/smoke-runtime.sh` runs the same build artifact with the variable unset and with `UI_LANGUAGES=en`, and checks that each invalid configuration above stops the artifact at start-up. With `SMOKE_IMAGE` set it runs against the built image, which is how CI smoke-tests the CNB image.

