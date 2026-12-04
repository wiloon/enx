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

## 运行时界面语言配置

界面语言（UI language）由两个运行时环境变量决定，每次请求读取，同一个镜像可在不同环境使用（ADR-108）。

| 变量                          | 未设置时                       | 可接受的值                                             |
|-------------------------------|--------------------------------|--------------------------------------------------------|
| `UI_LANGUAGES`                | 同时提供 `en` 和 `zh`          | 逗号分隔的语言代码，必须包含 `en`：`en` 或 `en,zh`（含 `zh,en`）；代码两侧的空白会被去掉 |
| `UI_DEFAULT_LANGUAGE`         | 视为 `en`                      | `en` 或 `zh`；设置了 `UI_LANGUAGES` 时必须在其列表内   |

- `UI_LANGUAGES=en`：只提供英文。隐藏语言切换（桌面页头、移动端菜单、`/welcome` 页头）、页脚和法律页的另一语言链接以及语言提示条（不写入 `catglish_language_bar_shown`）；`/zh`、`/zh/pricing`、`/zh/privacy`、`/zh/terms`、`/zh/refund`、`/zh/data-sources` 以 HTTP 307 跳转到对应的无前缀英文 URL 并保留查询串；`/welcome` 即使带 `catglish_ui_language=zh` 也渲染英文；canonical、hreflang 和 sitemap 只含英文 URL。
- `UI_LANGUAGES` 未设置或为 `en,zh`：行为与之前一致。未设置 `UI_LANGUAGES` 时，无法识别的 `UI_DEFAULT_LANGUAGE` 仍回退为 `en`。
- 说明语言（ADR-098）是独立的偏好，不受这两个变量影响。

### 无效配置

下列配置会让生产启动器报错并以非零状态退出，错误信息会指出出错的变量：

- `UI_LANGUAGES` 已设置但为空（`UI_LANGUAGES=`）、列表中有空项（如 `en,,zh`、`en,`）；
- `UI_LANGUAGES` 含未知代码（如 `fr`、`EN`），或不含 `en`（如 `zh`）；
- 设置了 `UI_LANGUAGES` 后，`UI_DEFAULT_LANGUAGE` 未知（含空字符串）或不在提供的语言列表内（如 `UI_LANGUAGES=en` 配 `UI_DEFAULT_LANGUAGE=zh`）。

### 启动校验在哪里执行

生产镜像的入口 `scripts/launch.mjs` 在启动 standalone 服务器之前，用 `src/lib/uiLanguage.ts` 中的同一个解析函数校验这些变量（Node 直接运行 TypeScript，`Containerfile` 复制了该文件）。`next dev` 和 `next start` 不经过启动器，因此跳过此启动校验；无效配置会在第一次请求时抛错。`scripts/smoke-runtime.sh` 对同一个构建产物分别在未设置和 `UI_LANGUAGES=en` 下运行，并检查上述无效配置会让产物在启动时失败。
