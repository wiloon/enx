---
status: accepted
date: 2026-12-05
related: adr-036（国内版身份认证，本 ADR 修订其决定 3）、adr-035（双部署）、#1424
---

# ADR-113：国内版公开审核期可以不接登录服务（`AUTH_PROVIDER=none`）

国内版要先上一个公开站点给审核看（#1424），这时 Logto 还没上线。ADR-036 决定 3 规定「每个部署只配置一个 IdP」，`AUTH_PROVIDER` 只接受已实现的 provider，所以没有 IdP 的部署启动不了。所有者 2026-12-05 定：只为这个阶段开一个口子。

## 决定 1：新增 `AUTH_PROVIDER=none`，只限国内版

- enx-ui 的 `AUTH_PROVIDER` 新增取值 `none`：不渲染任何 IdP 的 provider，所有页面都是未登录状态，登录、注册以及需要登录的入口都关闭或不显示。
- `none` 只能和 `EDITION=cn` 一起用。`EDITION` 不是 `cn` 时设成 `none`，standalone 进程在启动 Next.js 前以非零状态退出，错误信息指出 `AUTH_PROVIDER`。这和 ADR-036 决定 3 对非法取值的处理一致。
- `AUTH_PROVIDER` 未设置时仍默认 Clerk，海外版不受影响。

## 决定 2：只用于 Logto 上线前的公开审核期

- `none` 是过渡配置，只用于 Logto 上线前的公开审核期。Logto 上线后，国内版切到 `AUTH_PROVIDER=logto`，部署配置里不再用 `none`。
- 这时是否删掉 `none` 的代码，留到 Logto 上线时再定。

## 修订 ADR-036 决定 3

ADR-036 决定 3「每个部署只配置一个 IdP」改为：每个部署最多配置一个 IdP；国内版在 Logto 上线前的公开审核期可以不配置 IdP（`AUTH_PROVIDER=none`）。决定 3 的其余内容不变。

## 没选的方案

- **国内版长期允许 `none`：** 没有登录就没有生词本、积分、收款，长期这样跑没有意义，还会让「哪些部署有登录」变得不确定。
- **审核期也接 Clerk：** Clerk 不在大陆境内，和 ADR-035 的数据不出境要求冲突。
- **等 Logto 上线再上公开站点：** 会拖住审核。
