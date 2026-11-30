---
status: proposed（暂缓：产品稳定、进入公开内测或正式拉新阶段时再启用）
date: 2026-11-30
related: adr-099（内测计划；本 ADR 启用时替换它的入组积分）、adr-009（订阅积分）、adr-048（试用积分）、adr-062（注销）、adr-067（订阅接受与冲突、Portal 改档）、adr-093（付费档）、#1320、#1321
---

# ADR-100：体验订阅：入组时建 30 天 Pro 的 Stripe trial，不绑卡（暂缓）

这份设计原本是 ADR-099 的入组奖励（#1320，2026-11-29 定）。2026-11-30 所有者决定：现在是封闭内测（closed beta），产品还不稳定，要的是反馈，不是转付费，所以入组奖励先改成直接发积分（ADR-099），体验订阅留到产品稳定、进入公开内测或正式拉新阶段再用。本 ADR 把当时定下的设计留档，启用时从这里开工。

启用时，内测邀请链接、领取规则、成员资格、徽章和管理页都沿用 ADR-099，只把「领取时发积分」换成「领取时建体验订阅」。

## 决定 1：体验订阅是什么

**体验订阅（trial subscription）**：用户领取时 ENX 在 Stripe 建的 Pro 订阅。它处在 Stripe 的 `trialing` 状态，没有付款方式，到期没绑卡就取消，绑了卡就转成付费 Pro。它是一个真的订阅，积分进订阅池，和 ADR-048 的试用积分无关。

## 决定 2：谁拿体验订阅

- 领取时已经有**任何 live accepted 订阅**（ADR-067：会续费、已安排取消或正在 `trialing`）的用户不建体验订阅，按 ADR-099 发入组积分。
- 其余用户（Free、只有充值积分、订阅已结束）建体验订阅。
- 体验发放记录按「计划 + 试用身份键的 HMAC」每期一次，注销后保留，同 ADR-099 决定 4。

## 决定 3：怎么建

- 领取事务提交后，由**持久任务**建 Stripe 订阅（不在数据库事务里调用 Stripe）。成员资格的体验状态：`pending` → `created`，多次失败后进入 `needs_attention`，并走 ADR-067 的管理员可靠提醒。
- 建之前再查一次决定 2：这期间已经有了 live accepted 订阅的，改为 `not_needed`，不建。
- Stripe 调用：
  - 复用用户已有的 Stripe Customer（`stripe_customers`），没有就新建一个并记录归属。
  - 用 Subscriptions API 建 Pro 价格的订阅，参数为 `trial_period_days: 30`、`trial_settings.end_behavior.missing_payment_method: cancel`、`payment_settings.save_default_payment_method: on_subscription`、`metadata.enx_user_id`、`metadata.enx_beta_membership_id`。
  - 幂等键是 `beta-trial:<membership id>`。
- 归属和接受沿用 ADR-067：`metadata.enx_user_id` 是可信的归属证据；金额为 0 的 `subscription_create` 发票照常接受订阅、发 Pro 整个周期的积分。金额为 0 时不触发 ADR-051 的首付奖励。
- 30 天和 Pro 档做成配置项。

## 决定 4：前提：订阅结束时订阅池清零

体验到期没绑卡时，积分必须一起作废。所有者 2026-11-29 确认的通用规则是：已接受的订阅结束时，订阅池清零，并记一条 `EXPIRE` 流水。这条规则对所有订阅都成立，本身就是现有账单的漏洞，单独开 issue 先做，不等本 ADR。

## 决定 5：体验期内的账单行为

- **付费档：** `trialing` 算 ADR-093 的生效中已接受订阅，体验用户按付费用户对待（所有者 2026-11-30 确认）。
- **`/billing` 和 `/account`：** 显示 Pro 和「Trial ends <date>」，以及「Add a card to keep Pro」按钮，打开 Customer Portal。
- **Checkout：** 体验期用户不能再开新的订阅 Checkout，各档卡片走 Portal。`eligibility` 把 `trialing` 当作可以进 Portal 的状态。
- **Portal 绑卡：** 体验到期后自动转成付费 Pro。
- **Portal 改档：** 配置 `subscription_update.trial_update_behavior: end_trial`。体验期内一改档，体验就立即结束，按新档全价扣费，所以不会出现免费升 Max。这项配置由 w10n-config 的 OpenTofu 管理。
- **改档结束体验时的发票：** 先在 Stripe sandbox 实测，并存成测试数据。它的形状如果不符合 ADR-067 现有的 `subscription_update` 补差额形状，就按「新档的一个完整周期」分类，不能落进 `needs_attention`。

## 决定 6：结束计划、注销

- 结束内测计划时，进行中的体验订阅不动，照常跑到原定日期（所有者 2026-11-29 定）。移除成员也一样。
- 不做延长体验（所有者 2026-11-30 定），要继续体验就另开一期计划。
- 注销：没有付款方式、`missing_payment_method: cancel` 的体验订阅不会扣钱，不算 ADR-062 里「会续费、必须先取消」的订阅，注销时直接在 Stripe 取消。已绑卡的体验订阅和付费订阅一样，要用户先取消。

## 没选的方案

- **100% 优惠码做免费首月：** Checkout 可以不收卡，但第二个月没卡扣款会失败，订阅进入催款状态，不像 trial 那样到期干净取消。
- **体验期 Portal 只许绑卡、不许改档：** 想早点付费升档的人没有路。
- **结束计划时立即取消体验：** 违背「30 天」的承诺。

## 工作量估计（启用时）

1. 体验期的账单行为（决定 5）：enx-api 约 1–2 天，另加 w10n-config 的 Portal 配置。
2. 建体验订阅的持久任务和领取联动（决定 2、3、6）：enx-api 约 2 天。
3. enx-ui 的体验显示：约 1 天。

合计约 4–5 天，不含决定 4。
