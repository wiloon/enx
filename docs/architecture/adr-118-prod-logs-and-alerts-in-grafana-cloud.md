---
status: accepted
date: 2026-12-08
related: adr-040（服务指标，生产经 Alloy 推 Grafana Cloud；告警 v1 不做）、adr-117（Sentry 只收 enx-ui 和 enx-chrome）、adr-031（生产部署拓扑）、adr-076（页面地址只留 origin + path）、#1645
---

# ADR-118：生产日志经 Alloy 推到 Grafana Cloud，enx-api 的 5xx 和 panic 在 Grafana Cloud 告警

ADR-117 让 enx-api 不接 Sentry。生产（东京 EC2，ADR-031）上 enx-api 的 panic 和 5xx 现在只留在主机上的容器日志里，要 ssh 上去用 `nerdctl logs` 翻；出了事没有人被通知，ADR-040 决定 6 把告警推迟了。生产主机上已经有 Grafana Alloy 把指标推到 Grafana Cloud（ADR-040）。所有者 2026-12-08 决定把生产日志也送过去，并在那里告警（#1645）。

## 决定 1：用现有的 Alloy 把生产日志推到 Grafana Cloud Logs

- 收三路日志：enx-api 容器、enx-ui 容器（Next.js 服务端）、nginx 中 catglish 站点的访问日志和错误日志。同一主机上的其他服务（如 Vaultwarden）不收。
- 用生产主机上已有的 Alloy 采集，不另装 agent；配置在 `w10n-config`，由 Ansible 管理。
- 每条日志带 `service`（`enx-api` / `enx-ui` / `nginx`）标签，便于查询和告警。
- 只收生产。HomeLab 继续用自己的 Loki 和 Grafana，不占 Grafana Cloud 的免费额度。

## 决定 2：在 Grafana Cloud 对 enx-api 的 5xx 和 panic 告警

- **5xx 占比：** 由 ADR-040 已有的请求指标计算，10 分钟内 5xx 占比超过 5% 且请求数达到下限时告警；下限避免深夜一两个请求失败就报警。
- **panic：** 由日志查询，enx-api 出现任何一条 panic 记录即告警。
- 告警发邮件，之后可加 Telegram，不需要新 ADR。
- 阈值上线后按实际数据调整，调整记在实施 issue 里，不改本 ADR。
- ADR-040 决定 6 里的其他候选告警（查词 p95、AI 失败率等）不在本 ADR 范围内。

## 决定 3：日志离开主机前去掉个人信息

- enx-api 的请求日志已只记路由模板、状态、耗时和本地用户 ID，原样发送。
- nginx 访问日志发送前去掉客户端 IP 和查询参数，URL 只留路径（同 ADR-076 决定 3 的原则）。
- 任何日志都不带请求体、响应体、请求头、邮箱、IP。panic 记录只留错误和堆栈，不输出请求头。
- 不满足这些规则的日志行在 Alloy 里改写或丢弃，再发送。

## 决定 4：控制在免费额度内

- 只收上面三路日志，保留期用 Grafana Cloud 免费版的默认值，不额外付费。
- 用量接近免费额度时，先在 Alloy 里丢弃 nginx 的静态资源和健康检查访问记录，再考虑别的办法。

## 没选的方案

- **enx-api 接 Sentry（ADR-116 原方案）：** 有堆栈和分组，但占用 Sentry 有限的免费额度，被 ADR-117 否决。
- **AWS CloudWatch Logs：** EC2 上天然可用，但多一个要看的地方，超出免费额度后按量收费；指标和看板都已经在 Grafana Cloud。
- **只收 enx-api：** 体量最小，但 nginx 能看到 enx-api 没收到的请求（上游超时、502），enx-ui 服务端的日志能补充 Sentry 没抓到的启动和配置错误。
