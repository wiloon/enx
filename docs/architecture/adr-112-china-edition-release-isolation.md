---
status: superseded by ADR-151
date: 2026-12-05
related: adr-035（双部署，决定 2 两个版本完全隔离）、adr-104（国内版收款）、#1488
---

# ADR-112：国内版和海外版的生产发布互不阻塞

#1488 要把 enx-ui 镜像经阿里云 OSS 发到国内版主机。`deploy-prod.yml` 现在整份 workflow 共用一个并发组 `production`（`cancel-in-progress: false`）。国内版的 job 如果放进这份 workflow，上传或 SSH 卡住时，会让后面的海外版发布一直排队。ADR-035 决定 2 要求两个版本完全隔离，但没说发布流程是否也要隔离。所有者 2026-12-05 定：发布流程也隔离。

## 决定 1：国内版用单独的 workflow 和单独的并发组

- 国内版发布写成单独的 workflow，并发组和海外版的 `production` 分开（例如 `production-cn`），同样 `cancel-in-progress: false`。同一版本的多次国内版发布按顺序排队。
- 国内版的发布慢、失败或卡住，都不让海外版排队，也不回滚海外版；反过来也一样。

## 决定 2：同一个 tag 触发，用这个 tag 构建好的镜像

- 同一个 `v*` tag push 触发两份 workflow，保持 ADR-035「同一套镜像」：国内版不自己构建，而是使用这个 tag 在海外版 workflow 里构建并推到 ECR 的 enx-ui 镜像。
- 镜像还没构建好时，国内版要等它。等待和整个 job 都要有时限，超时就失败，不无限挂着。
- 具体怎么等（轮询 ECR 上的 tag、`workflow_run` 等）由实现决定。约束是：阿里云 OIDC 的信任条件绑定在 tag push 上，所以触发方式要保持 tag push 的 OIDC subject。

## 决定 3：失败后单独重跑

国内版失败时，只重跑国内版的 workflow，不重新构建，也不碰海外版。

## 没选的方案

- **国内版放在 `deploy-prod.yml` 里、共用 `production` 并发组：** 国内版的网络（跨境上传 OSS、SSH 到大陆主机）比海外版更不可控，最坏情况下会把海外版的发布拖住一个 job 超时的时间。海外版已经上线，不该为国内版承担这个风险。
- **国内版自己构建镜像：** 两个版本可能跑在不同的构建产物上，违背 ADR-035「同一套镜像」。
