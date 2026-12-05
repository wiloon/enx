---
status: accepted
date: 2026-12-05
related: adr-099（合并由 baton 把关，UI 验收放在发版前，本 ADR 修订其决策 1、2）、adr-031（生产发布走 tag）、adr-064（main 合并后自动部署 HomeLab）、wiloon/baton ADR 0031、#1497
---

# ADR-110：未验证的检查项先合并再验证，未关闭的 `needs-verify` 挡住生产 tag

ADR-099 决策 1 规定，PR 的 `## Checks to verify` 没清零、截图 review 也没全部验证时，baton 不合并，打上 `ready-for-human` 交给所有者。baton 的 ADR 0031 已把这一步移到合并之后：这类检查项不再挡合并，合并后由 runner 为每个 PR 建一个 `needs-verify` issue，列出检查项和截图，形成所有者的待验证队列（#1483 就是这样来的）。enx 的 baton 已按 ADR 0031 运行，但 enx 自己没有记录这个变化，两边的规则对不上。合并不再等所有者，没验证过的改动就可能随下一个 tag 发到生产，所以发版前要能看见这个队列。

## 决策

### 1. enx 采用"先合并，未验证的检查项进 `needs-verify`"

修订 ADR-099 决策 1：`## Checks to verify` 里截图 review 验证不了的检查项，不再让 PR 交给所有者，PR 照常合并，检查项进 `needs-verify` issue。ADR-099 决策 1 的其他条件不变：review 通过、CI 绿、没改到只能由所有者审的路径。

### 2. 任何一个未关闭的 `needs-verify` 都挡住全部生产 tag

- `v*`（enx-api、enx-ui）和 `chrome-v*`（扩展）都算。不按组件区分：一个检查项常常跨 api、ui 和扩展，按组件筛要求每个 `needs-verify` 都标对组件，出错时就会漏放。
- 所有者看过列表、决定照样发版时，用 `FORCE=true` 明确放行。
- 查不到列表（没有 `gh`、没登录、网络或 API 出错）时不放行，`FORCE=true` 也不能放行；先修好查询再发。

这条修订 ADR-099 决策 2：发版前在 HomeLab 的集中 UI 验收，包括处理完 `needs-verify` 队列，或者由所有者决定带着哪些未验证项发版。

### 3. `chrome-v*` 由发版 task 自动检查，`v*` 暂时只靠文档

- `chrome-v*` 由 `task chrome:release` 打，检查放在这个 task 里，每次发版都会跑。
- `v*` 没有发版 task，手动 push tag 就会部署（ADR-031），所以检查只能写进发版文档：打 `v*` 之前先跑 `task release:check`。手推 tag 会绕过它，这个风险接受。
- **以后什么时候重新考虑：** 出现过一次绕过检查的 `v*` 发版，或者 `v*` 有了自己的发版 task，就把检查放进去。

## Considered Options

- **保持 ADR-099 决策 1，检查项没清零就交给所有者**：所有者又变回大部分 UI 改动的合并关口，ADR 0031 要解决的就是这个。不选。
- **按组件筛 `needs-verify`，只挡相关的 tag**：规则更细，但依赖每个 issue 都标对组件，标错就会让没验证的改动上线。现在 `needs-verify` 不多，全部挡住的代价小。不选。
- **现在就给 `v*` 加发版 task**：能让 `v*` 也自动检查，但要先定 `v*` 的发版流程（打哪几个镜像、谁来核对版本），超出这次的范围。不选。
