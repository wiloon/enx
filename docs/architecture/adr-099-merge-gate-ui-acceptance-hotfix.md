---
status: proposed
date: 2026-11-30
related: adr-031（生产部署拓扑：发布走 tag）、adr-064（main 合并后自动部署 homelab）、#1338、#1344、wiloon/baton#412
---

# ADR-099：合并只由 baton 把关、UI 验收放在发版前的 HomeLab、生产修复从 tag 拉 release 分支

PR 合进 main 后会自动部署到 HomeLab（ADR-064），打 `v*` tag 就会发布生产（ADR-031）。合并这一步现在由 ser8 上的 baton 负责：review 通过、CI 绿、`## Checks to verify` 清零（或者截图 review 已全部验证）、没有改到只能由所有者审的路径，这几条都满足了，baton 才执行 `gh pr merge --merge`，否则打上 `ready-for-human` 交给所有者。生产已经发布了 `v0.16.0`，main 还在不断合入新功能。下面有三个问题要定：要不要打开 GitHub 自带的 Auto Merge；改了 UI 的 PR 在哪一步验收；生产出了 bug，修复怎么发出去。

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

### 3. 生产修复：先修 main，再从生产 tag 拉 release 分支发 patch

按 GitLab Flow 的 "upstream first"：

1. **修复先合进 main**，走正常的 PR 流程，修复和测试都留在 main 上。只有一种例外：main 上的相关代码已经改写，这个 bug 在 main 上不存在了，这时修复只做在 release 分支上，并在 PR 里说明原因。
2. **需要发修复时才拉 release 分支**：`git switch -c release/0.16 v0.16.0`。分支名用 `release/<major>.<minor>`，同一个 minor 版本以后的修复都复用这个分支。平时不建 release 分支，也不维护。
3. 把 main 上的修复提交 cherry-pick 到 release 分支（用 `git cherry-pick -x`，记下原来的提交），在 release 分支上打 patch tag，比如 `v0.16.1`。版本号照现有规则：修 bug 升 patch。
4. `deploy-prod.yml` 由 `v*` tag 触发，不检查 tag 在哪个分支上，所以 release 分支上的 tag 照常发布。生产拿到的只有这个修复，main 上还没验收的功能和数据库迁移都不会带上去。
5. hotfix 由所有者会话来做。baton 只看 main 和 `ready-for-agent` 的 issue，不碰 release 分支。

## Considered Options

- **仓库级打开 Auto Merge，由 ser8 按 PR 决定开不开**：判断逻辑还是在 baton 里，只是把"等 CI 绿了就合"这一步交给了 GitHub，没有新能力，却多了一个能绕过 review 的入口。不选。
- **在功能分支上攒一批 PR，攒够了再做 UI 检查后合进 main**：PR 合并会快一些，但分支活得久，冲突和集成的成本会转嫁到合并回 main 的那一刻，而且 HomeLab 只部署 main，验收时看不到功能分支上的东西。不选。
- **生产 bug 直接修在 main 上，从 main 发新版本**：最简单。可是 main 上有还没验收的功能和迁移，修一个 bug 就要把它们一起带上生产。main 只是"每次合并都能部署到 HomeLab"，并不等于"每次合并都能发生产"，所以不选。

## Consequences

- **扩展的 hotfix 还发不了。** `enx-chrome/scripts/release.mjs`（`task chrome:release`）只给 `origin/main` 打 `chrome-v*` tag。扩展要从 release 分支发修复，得先让这个脚本能接受一个 release 分支（或者指定的提交），这件事单独开 issue。api 和 ui 的 `v*` tag 是手动打的，不受影响。
- **release 分支没有保护。** main 的规则集不覆盖 `release/*`。第一次建 release 分支时，给 `release/*` 加上禁止删除、禁止强推。仓库规则由 w10n-config 的 OpenTofu 管理，这一步在 w10n-config 里另开 issue 做。
- **修复带有迁移时要小心。** 如果修复本身需要数据库迁移，同一个迁移要同时出现在 main 和 release 分支上，并且排在 main 上更早的、还没发布的迁移之前也能正常执行。能不带迁移就不带。
- **baton 的提示词要对上。** agent 没有 GitHub 权限，fetch 由 runner 来做。提示词里要写明 runner 已经 fetch 过 `origin/main`，免得 reviewer 反复要求 agent 自己去 fetch，#1338 就是因为这个被交给了所有者（wiloon/baton#412）。这条不改 enx 的 AGENTS.md。
