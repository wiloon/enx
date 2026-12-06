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

## 运行时配置：版本（EDITION）与认证（AUTH_PROVIDER）

同一个镜像通过运行时环境变量选择版本，不需要重新构建（ADR-031）。启动器 `scripts/launch.mjs` 在启动时校验，非法值会直接退出并在日志中指出变量名。

| 变量            | 取值                    | 说明                                                                 |
|-----------------|-------------------------|----------------------------------------------------------------------|
| `EDITION`       | 未设置 / `global` / `cn` | 默认 `global`。`cn` 为中国公开审查版站点外壳（#1424）；其他值启动失败。 |
| `AUTH_PROVIDER` | 未设置 / `clerk` / `none` | 默认 `clerk`。`none` 仅允许与 `EDITION=cn` 同时使用（ADR-113），否则启动失败。 |

`EDITION=cn AUTH_PROVIDER=none` 的行为：

- 不需要 Clerk 凭据，也不需要 enx-api：首页、定价（人民币充值预览）、隐私、条款、退款、数据来源页面直接渲染；浏览器请求全部同源，不加载 Sentry。
- 页脚显示 `星钺英语阅读 · © <年份> 星钺（大连）科技有限公司 · 辽ICP备2026029069号-1`（链接到 https://beian.miit.gov.cn/）；公安备案号目前为空，填写后自动显示备案链接。主体信息集中在 `src/lib/cnEdition.ts`。
- `/app`、登录/注册、`/welcome`、`/join/*`、`/invite/*`、`/extension/connected`、`/reader/sample`、`/help` 等需要账号的路由一律重定向到 `/`。
- 首页显示不可点击的“浏览器扩展即将上线”，演示区使用同源海报图（`public/landing/demo-poster.svg`，临时占位图，见 PR 说明），不加载视频。
- 站点地图和 robots 使用 `SITE_URL`，不包含帮助页。

`AUTH_PROVIDER=none` 只用于接入 Logto 之前的公开审查阶段（ADR-113 Decision 2）；中国版正式部署时改为 `AUTH_PROVIDER=logto`。

`UI_DEFAULT_LANGUAGE`（`en` 或 `zh`，默认 `en`）是独立的运行时配置，与 `EDITION` 分开读取：`EDITION=cn` 不会改变默认语言，需要中文默认时显式设置 `UI_DEFAULT_LANGUAGE=zh`。

审查环境推荐配置：`EDITION=cn AUTH_PROVIDER=none UI_DEFAULT_LANGUAGE=zh SITE_URL=https://catglish.net`。`API_BASE_URL` 保持未设置；ADR-108 的上线过渡语言配置（限定只提供某一种界面语言）也保持未设置，中英文两种界面都提供。

本地验证：`pnpm exec playwright test --project=chromium-cn`（`e2e/cn-edition.spec.ts`，使用独立端口 3002 与 `.next-cn` 构建目录），以及 `task test:ui:smoke`（启动器的失败与成功用例）。
