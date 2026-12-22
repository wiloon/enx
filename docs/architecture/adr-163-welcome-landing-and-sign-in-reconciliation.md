# ADR-163：Welcome 原地确认设置状态

status: accepted

## 背景

ADR-047 Decision 1a 对安装来源的返回用户自动跳转到 /app，直接访问 Welcome 时则显示完成页。用户在 Welcome 示例文章中点击 Translate sentence 并登录后，扩展已经能够翻译，原 Welcome 标签页却仍显示创建账号步骤。刷新后自动进入 Dashboard，用户无法看到设置状态的变化（#2257、#2259）。

## 决定

Welcome 落点由账号的首次引导结果及既有查词记录决定，与进入来源无关。登录确认后，已完成引导或已有查词记录的用户在 Welcome 显示「You're all set」及实时的安装、固定和登录状态；首次引导未完成的用户继续实际未完成的步骤。旧账号的兼容判断、跳过与完成的记录规则沿用 [ADR-157](adr-157-onboarding-outcome-and-checklist-dismissal.md)，完成态的布局与固定图标规则沿用 [ADR-047](adr-047-first-run-onboarding.md)。

从扩展安装、账号入口或示例文章浮层登录返回时均留在 Welcome，登录后自动更新页面状态。用户通过「Go to your dashboard」主动进入 /app，也可以使用现有 Skip setup 或品牌链接退出。普通网页登录及 Home 自动引导规则继续沿用 ADR-047 和 ADR-157。

网站自身的认证提供者是 Welcome 登录状态的权威来源。另一标签页完成登录后，原页面接收同源通知并重新确认会话，重新获得焦点时补充确认。通知只触发认证状态检查，会话确认后更新原页面，无需刷新整页。

## 理由与影响

登录后的状态反馈让用户确认扩展已经连接，并继续当前的试读或引导。统一 Welcome 落点也让安装入口和 Check setup 保持一致。

本 ADR 接管 ADR-047 Decision 1a、ADR-107 Decision 3 与 ADR-157 中的 Welcome 落点概念。其余引导、账号状态和 Home 清单规则继续生效。实现见 #2260、#2261、#2262。
