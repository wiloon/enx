---
status: accepted (amended by ADR 110)
date: 2026-11-30
related: adr-031（生产部署拓扑：发布走 tag）、adr-064（main 合并后自动部署 homelab）、#1338、#1344、wiloon/baton#412
---

# ADR-099：合并只由 baton 把关，UI 验收放在发版前的 HomeLab

PR 合进 main 后会自动部署到 HomeLab（ADR-064），打 `v*` tag 就会发布生产（ADR-031）。合并这一步现在由 ser8 上的 baton 负责：review 通过、CI 绿、`## Checks to verify` 清零（或者截图 review 已全部验证）、没有改到只能由所有者审的路径，这几条都满足了，baton 才执行 `gh pr merge --merge`，否则打上 `ready-for-human` 交给所有者。下面有两个问题要定：要不要打开 GitHub 自带的 Auto Merge；改了 UI 的 PR 在哪一步验收。

## 决策

### 1. 合并只由 baton 把关，不打开 GitHub Auto Merge

- 仓库设置 `allow_auto_merge` 保持 `false`（2026-11-30 核实就是 `false`），任何 PR 都不开 GitHub Auto Merge（`gh pr merge --auto`）。
- baton 已经在按 PR 判断能不能合并：同时满足上面几条就合，否则交给所有者。GitHub Auto Merge 只会等分支规则里要求的检查，不知道 baton 的 review、截图 review 和所有者专属路径。只要它在仓库级被打开，有写权限的人或程序就能让一个 PR 在 review 通过之前被合并。
- main 的规则集现在只有禁止删除、禁止强推和必须走 PR，没有必需检查，要求的 approve 数为 0。在这种情况下打开 Auto Merge，它也没有条件可等。
- **以后什么时候重新考虑：** 需要合并队列（merge queue）了；或者有人类协作者，希望自己 approve 后点一下就能等 CI 合并。到那时把必需检查、approve 要求和 Auto Merge 一起配置，再写一份新的 ADR。

### 2. 改了 UI 的 PR 照常快速合并，整体的 UI 验收放在发版前的 HomeLab

- 每个 PR 的把关不变：代码 review 由 baton 做；PR 写了 `## Checks to verify`，就由截图 review 去验证，验证不了的检查项交给所有者。
- **不用长期存在的功能分支来攒一批 UI 改动再统一检查。** 分支活得越久，和 main 的冲突越多，集成也越晚，这正是 baton 目前在花力气处理的问题（wiloon/baton#364）。没做完的功能留在 main 里，用开关藏起来。
- 打 `v*` 或 `chrome-v*` 发布生产之前，所有者在 HomeLab 上集中做一次 UI 验收。HomeLab 跑的就是 main 的最新版本，"攒一批再检查"这件事放在发版这一步做。
- 页面在视觉上有没有被意外改动，打算以后交给视觉回归比对来拦，试用 Argos（#1344）。它把基准截图存在服务端，仓库里不放 PNG（2026-09-09 刚用 filter-repo 清理过历史里的二进制）。设计上好不好，仍然由截图 review 和所有者来判断。

## Considered Options

- **仓库级打开 Auto Merge，由 ser8 按 PR 决定开不开**：判断逻辑还是在 baton 里，只是把"等 CI 绿了就合"这一步交给了 GitHub，没有新能力，却多了一个能绕过 review 的入口。不选。
- **在功能分支上攒一批 PR，攒够了再做 UI 检查后合进 main**：PR 合并会快一些，但分支活得久，冲突和集成的成本会转嫁到合并回 main 的那一刻，而且 HomeLab 只部署 main，验收时看不到功能分支上的东西。不选。

## Consequences

- **生产修复的流程不在本 ADR 里。** 现在不考虑 hotfix：api、ui 和扩展都照常从 main 打 tag 发布。以后真要修生产 bug、又不能带上 main 上的新改动时，再另写 ADR。
- **baton 的提示词要对上。** agent 没有 GitHub 权限，fetch 由 runner 来做。提示词里要写明 runner 已经 fetch 过 `origin/main`，免得 reviewer 反复要求 agent 自己去 fetch，#1338 就是因为这个被交给了所有者（wiloon/baton#412）。这条不改 enx 的 AGENTS.md。

[ADR-110](adr-110-needs-verify-gates-production-tags.md) 修订决策 1 和 2 中关于未验证检查项的规则，规定其合并后的处理方式与生产发版门槛。
