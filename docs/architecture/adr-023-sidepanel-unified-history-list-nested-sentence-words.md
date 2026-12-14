# ADR-023：侧边栏单词卡列表与句子翻译合并成一个统一有序历史列表，句子内点词/划词嵌套进该句子自己的子列表——不重排顶层顺序，修「回主窗口查词后历史句子消失」的问题

| 字段 | 值 |
| --- | --- |
| **状态** | Accepted — 2026-09-15；2026-11-16 Amended by adr-090（Decision 6：列表改存 `storage.session`；Decision 8：令牌计数器移入存储）；2026-11-17 新增 Decision 9（句子卡吸收窗口内所有同词正文查词卡），已实现（#980，`enx-chrome/src/lib/panelHistoryStore.ts`，2026-11-20）。已按方案实现（TDD）：`SidePanel.tsx` 的 `definitions`/`pendingContext`/`chinese`/`status` 收敛为单一 `entries: PanelEntry[]`（`PanelEntry = WordEntry \| SentenceEntry`），拆出 `SentenceBlock`/`WordCard` 组件，四个纯函数 `findCard`/`reorderOrInsertCard`/`patchCard`/`removeCard` 承载所有按 scope（top-level vs 某条 `SentenceEntry.words`）的读写。`mergePageWordLookup` 不再清空句子。`SidePanel.test.tsx` 全量迁移 + 新增「多句历史共存」「句子内查词不重排顶层」两个用例；code-review 后修：`seedAnchorWord`（ADR-014 锚点词自动查询）补回「已存在卡片则只回填、不重查」的守卫——它是在 `translateSentenceWithWord` 的 `.then()` 里跑的，若这期间用户手动点了同一个高亮锚点词，原实现会对同一个词重复触发 `getOneWord`（重复计入 Query Count）与 `translateWordInContext`（重复计费）；用 `entriesRef`（在 effect 里同步镜像 `entries`）替代该函数原本闭包住的、可能过期的 `entries`，修掉这个过期闭包读到旧值的问题。`pnpm jest`（184 passed）/ `tsc` / `pnpm build` 通过。用户随后反馈：整句翻译区域和它嵌套的单词卡之间缺一个共同的视觉边界，与正文点词产生的顶层独立单词卡用同一种卡片样式，分不清归属——补了一个视觉分组：`SentenceBlock` 根容器套一层浅灰底 + 边框的外框（`rounded-lg border bg-gray-50 p-3`），把「来源链接+原文+译文+嵌套单词卡」框成一个整体；`WordCard` 加 `bg-white` 使其在外框内和在顶层页面背景上都保持视觉对比。纯样式改动，未触及测试断言的 testid/结构，`pnpm jest`/`tsc`/`pnpm build` 复跑仍通过。 |
| **日期** | 2026-09-15 |
| **关联 Spec** | 配套 TASK-SPEC 留到编码阶段再写（同 ADR-008 / ADR-017 的做法） |
| **关联 ADR** | [`adr-006-page-word-lookup-in-sidepanel.md`](adr-006-page-word-lookup-in-sidepanel.md)（本 ADR 改动的 `definitions` 累积列表、newest-on-top 惯例的出处）、[`adr-007-drag-select-sentence-translation.md`](adr-007-drag-select-sentence-translation.md) / [`adr-008-phrase-selection-context-translation.md`](adr-008-phrase-selection-context-translation.md)（`pendingContext` 单槽位句子翻译、`PendingSentenceContext` 的出处；本 ADR 把这个单槽位改成历史列表里的一种 entry）、[`adr-014-sidepanel-clicked-word-and-token-billing.md`](adr-014-sidepanel-clicked-word-and-token-billing.md)（`LATEST_PAGE_WORD_STORAGE_KEY` 正文点词回传侧边栏的机制，本 ADR 不改这条链路的传输方式，只改它落地时对句子状态的副作用）、[`adr-017-sidepanel-sentence-drag-select-phrase-lookup.md`](adr-017-sidepanel-sentence-drag-select-phrase-lookup.md)（`handleSentenceSelection` 单词/短语分派、`upsertPhraseCard`，本 ADR 改这两者的落点） |

---

## Context

### 现状（`SidePanel.tsx`）

侧边栏today有两块**互相独立**的 state：

- `definitions: WordCardData[]`（`SidePanel.tsx:196`）：单词卡/短语卡的扁平列表，newest-on-top（ADR-006），append-only，只有点「Clear」才整体清空。
- `pendingContext` + `chinese`/`status`（`SidePanel.tsx` 多处）：当前句子翻译的**单槽位**，来自 ADR-007（划词整句）/ ADR-008（短语）经 `PendingSentenceContext` 传入，渲染在面板顶部，独立于 `definitions`。

`mergePageWordLookup`（`SidePanel.tsx:253-276`）在正文点词（`LATEST_PAGE_WORD_STORAGE_KEY` 变化，走 ADR-014 那条链路）时被调用，其中 `setPendingContext(null)` 等三行（`:256-259`）**会把当前显示的句子原文+译文清空**——原意是「新词不一定属于当前句子」，但代价是：用户翻译完一句话，回到正文随手点一个词查词，这句话和它的译文就从侧边栏消失，且不进入任何历史。

### 需求

用户希望：

1. 句子翻译（原文+译文）不再是易失的单槽位，而是并入 `definitions` 那样的历史列表，**newest-on-top**，和单词卡混排。
2. 在正文里点新词，正常置顶显示在列表最前——**不需要**判断这个词是否属于列表里某条历史句子。
3. 在侧边栏里对着某条**历史句子的原文**点词/划词查询时，查询结果挂在**这条句子自己下面**的一个子列表里，且**这条句子在顶层列表里的位置不变**（不因为句子内部查词而被重新置顶或跳动）。

### 为什么值得写 ADR

- **状态模型的形状会长期影响交互**：`definitions: WordCardData[]` 这个扁平列表已经被 ADR-006/008/017 三次复用/扩展；本次要把句子也塞进同一个列表并允许嵌套子项，是对这个核心数据结构的一次结构性改动，后续任何面板新交互都会长在这个形状上。
- **两条路径的判定逻辑容易混，需要白纸黑字定下来**：「正文点词」和「句子内点词」看起来都是「点一个词查词典」，但本 ADR 决定让它们走完全不同的落点（一个置顶顶层列表，一个不置顶只塞进句子子列表），且刻意不做「这个词属不属于某条历史句子」的语义判断——这个决定的理由值得记录，避免以后有人「优化」成统一逻辑又引入指代歧义。

---

## Options Considered

### A. 句子翻译要不要并入 `definitions` 同一个列表

| 方案 | 做法 | Pros | Cons |
| --- | --- | --- | --- |
| A1. 止血版：保留 `pendingContext` 单槽位，只删掉 `mergePageWordLookup` 里清空它的那三行 | 正文点词不再清空句子 | 改动极小，一行文件 diff | 句子依旧只有「当前」一条，翻译第二句会覆盖第一句，进不了历史；不满足需求 1 |
| **A2.（采用）合并成统一的 `entries: PanelEntry[]`**，`PanelEntry = WordEntry \| SentenceEntry`，`SentenceEntry` 自带 `words: WordCardData[]` | 句子和单词共享同一个顶层有序列表和 newest-on-top 规则 | 满足「句子进历史、和单词混排」的需求；`definitions`/`pendingContext` 两套并行状态收敛成一套，`mergePageWordLookup` 不再需要对句子做任何特殊处理 | 是一次真实的重构：渲染层从「单例句子块 + `definitions.map`」改成「`entries.map`，按 `kind` 分支渲染」；触及面比 A1 大 |

**采用 A2。** A1 只是把 bug 修掉，不满足「句子进历史」「跨句子分别嵌套查词结果」两个核心需求；这两个需求本质上要求句子和单词活在同一个有序结构里，A2 是唯一能同时满足三条需求的形状。

### B. 判定「点的词该归到哪条历史句子」的机制

| 方案 | 做法 | Pros | Cons |
| --- | --- | --- | --- |
| B1. 显式 `sentenceId` 跨上下文传递：正文点词也尝试匹配「这个词是否落在某条历史句子文本里」，匹配上就嵌套 | 理论上更「智能」 | 需要把 sentenceId/匹配逻辑打通 `content.tsx → background → chrome.storage.session → SidePanel`；正文页面本身并不知道侧边栏历史里有哪些句子，「一个词是否属于某条历史句子」在语义上就模糊（同一个词可能出现在好几条历史句子里，也可能哪条都不属于）；用户明确表示不需要 |
| **B2.（采用）只有侧边栏内、对着某条句子自己渲染出来的文本发起选择，才归入该句子**；正文点词永远走顶层置顶，不做归属判断 | 无需任何新的 id/匹配逻辑——句子内选词的处理函数本来就是绑定在那条句子自己的 `<p>` 上的闭包，天然知道自己是哪条 entry；正文点词路径（`mergePageWordLookup`）完全不用动匹配逻辑 | 两条路径行为不对称（正文点词永远不嵌套，哪怕这个词恰好在某条历史句子里），但这正是用户要的简化 |

**采用 B2。** 用户明确「正文点词不需要关心属于哪个句子」；B2 把「归属判定」这个最难的部分直接消掉，两条路径各自独立、互不感知，实现和心智都更简单。

### C. 句子内划短语（ADR-017 的确认浮标短语）要不要也嵌套

| 方案 | 做法 | Pros | Cons |
| --- | --- | --- | --- |
| C1. 短语仍进顶层 `entries`，与单词区别对待 | 维持 ADR-017 现有落点 | 改动更小 | 「从这条句子里选的东西」一部分嵌套（单词）一部分不嵌套（短语），行为不一致，用户在句子下面找短语卡会找不到 |
| **C2.（采用）短语按与单词相同的规则处理**：只要选择动作发生在某条句子自己渲染出来的文本容器里（`handleSentenceSelection` 命中的单词分支或短语确认浮标），结果都进这条句子的 `words` 子列表 | 「这条句子文本上选出来的东西都留在它下面」规则统一、好记；`upsertPhraseCard` 只需按调用方所在的 entry id 决定落点，逻辑复用 | 短语卡不再和单词卡共享同一份顶层去重（同一短语先后在两条不同历史句子里被选中，会分别出现在各自句子下面，而不是全局合一）——判为合理：短语的语境释义本来就依赖当时那句话，分属地正确 |

**采用 C2。** 延续 B2 的分界原则——判定标准是「选择动作发生的位置」（正文 vs 某条侧边栏历史句子），而不是「查的是单词还是短语」，避免规则打架。

---

## Decision

### 1. 统一数据模型（采用 A2）

```ts
type SentenceEntry = {
  kind: 'sentence'
  id: string                 // 由归一化后的句子决定，见 Decision 8
  sentence: string
  clickedWord?: string       // 对齐现有 ADR-007 的高亮
  chinese: string
  status: FetchStatus
  errorMessage?: string
  errorHttpStatus?: number
  words: WordCardData[]      // 本条句子自己的嵌套查词结果（单词 + 短语，见 Decision C2）
}
type PanelEntry = ({ kind: 'word' } & WordCardData) | SentenceEntry
```

`definitions: WordCardData[]` 与 `pendingContext`/`chinese`/`status`/`errorMessage`/`errorHttpStatus` 全部废弃，替换为单一 `entries: PanelEntry[]`。

### 2. 新句子翻译 = 新顶层 entry

`PendingSentenceContext` 触发的 effect（原 `SidePanel.tsx:323-373`）不再写单例状态，而是 prepend 一条新的 `SentenceEntry` 到 `entries` 最前面。

### 3. 渲染从单例槽位改成按 `entries` 遍历（采用 A2）

原顶部单独渲染的句子块（原 `SidePanel.tsx:699-757`）下沉为 `entries.map` 里 `kind === 'sentence'` 分支的渲染逻辑，每条句子各自持有自己的 `sentenceRef`/`onMouseUp`，互不干扰。`kind === 'word'` 分支复用现有单词卡渲染（原 `:759` 起）。

### 4. 正文点词：不再清空句子，也不做归属判断（采用 B2）

`mergePageWordLookup` 删掉清空 `pendingContext` 的三行，只对 `entries` 做「已存在该词则前移，否则 prepend 新 `WordEntry`」——逻辑与今天对 `definitions` 的操作等价，只是操作对象换成 `entries`。

### 5. 句子内选词/选短语：落点改为所在句子的 `words`，顶层不重排（采用 B2 + C2）

`handleSentenceSelection`（ADR-017）的单词分支、以及短语确认浮标确认后的 `upsertPhraseCard`，都改为接收「当前所在的 `SentenceEntry.id`」，查询结果 upsert 进 `entries` 里该 id 对应条目的 `words` 数组（存在则前移/更新，不存在则 prepend），**不触碰 `entries` 顶层顺序**。

### 6. 不新增消息 / 存储链路

句子内选词全程仍是 `SidePanel.tsx` 组件内闭环（同 ADR-017 Decision 4），只是查询结果的落点从「prepend 到顶层 `definitions`」改成「upsert 进所在 `SentenceEntry.words`」。正文点词路径（ADR-014 的 `LATEST_PAGE_WORD_STORAGE_KEY`）的传输机制不变，只改 `mergePageWordLookup` 消费它之后的落点与副作用（Decision 4）。

### 7. 补充（2026-10-13）：整句翻译吸收紧挨着的同词顶层卡片

> 2026-11-17 起由 Decision 9 扩展：不再只看第一条，也不限于锚点词。下面的条件和 dictionary-first 做法仍适用于每张被吸收的卡。

**问题。** 侧边栏开着时，用户在正文点一个词，顶层多出一张只有词典释义的卡片（Decision 4）；接着在同一个浮层上点「整句翻译」，新的 `SentenceEntry` 又按 ADR-014 给锚点词建一张嵌套卡片，并重新 `getOneWord`。结果是同一个词的两张卡片挨在一起，词典也多查了一次（多计一次 Query Count）。嵌套卡片是顶层卡片的超集（词典释义 + 本句释义），顶层那张已经没有用处。

**决定。** 新建带锚点词的 `SentenceEntry` 时，如果顶层**第一条** entry 正好是这个词的正文查词卡片（`kind: 'word'`、同一个词、`dictionaryStatus: 'loaded'`、`contextStatus: 'none'`），就把它**挪进**这条句子的 `words`，不再留在顶层：

- 复用它的词典数据（释义、音标、Query Count），不再调 `getOneWord`；
- 只补调 `translateWordInContext`，带上这份词典释义（dictionary-first 不变）；
- 只看第一条 entry。中间隔着别的 entry 的同词卡片是另一段历史，保留不动，句子照常新建嵌套卡片；
- 不满足条件（不是这个词、还没加载完、出错、是短语卡）时，行为和以前一样，走 `seedAnchorWord`；
- 划词整句（ADR-007，没有锚点词）不受影响。

**与 Decision B2 的关系。** B2 拒绝的是「正文点的词归属于哪条**历史**句子」这种猜测。这里方向相反，而且没有歧义：句子本身就是从这个词的浮层发出来的，锚点词就是 `pendingContext.word`，顶层第一条就是刚才那次点击。所以 B2 依然成立：正文点词照样只进顶层，不去匹配历史句子。

实现在 `SidePanel.tsx` 的 `adjacentPageCard` 和建句子的 effect 里；测试见 `SidePanel.test.tsx` 的 `absorbing the page-lookup card just before it`。

### 8. 补充（2026-11-02，issue #589）：句子卡、短语卡不重复，靠卡片身份和请求令牌

**问题。** Decision 2 让每次发送句子都 prepend 一条新 `SentenceEntry`（id 含 `createdAt`），同一句话发两次就有两张卡、两次整句 AI 翻译。短语卡按原文字符串精确匹配：大小写或空白不同就重复建卡；顶层短语卡又只按短语文本匹配，同一短语在另一句话里选中时会复用前一张卡，拿到的是别的句子的语境释义。

**决定。**

- **归一化**：去首尾空白、连续空白合成一个空格、转小写。下面所有比较都用它。
- **句子卡 id** 只由归一化后的句子决定（可以取哈希），不含 `createdAt` 和 `sourceUrl`。句子卡在整个历史里按构造唯一。再次发送已有句子：把它移到顶层最前，保留翻译和嵌套卡，不再调 `translateSentence`；如果它处于出错状态则重试；如果还在加载则不发第二个请求。Decision 2 的「新句子翻译 = 新顶层 entry」只对历史里还没有的句子成立。
- **单词/短语卡的 key**：嵌套卡 = 归一化的词或短语；顶层正文查词卡 = 归一化的词（Decision 4 不变）；顶层短语卡 = 归一化短语 + 归一化 `contextSentence`。查找、前移、写回、重试、删除、展开状态和 React key 都按 `(sentenceId, key)`，不再按 `word` 文本。复用的卡保留创建时的原文拼写。于是同一短语在不同句子里各有一张卡（与 C2 的理由一致：语境释义依赖那句话），同一语境里只有一张。
- **单词卡的解释语言**（2026-11-27，#1235，ADR-138）：单词卡（顶层正文查词卡和嵌套单词卡）的身份是（作用域, 归一化的词, 解释语言）。同一个词的中、英两张卡可以并存，查找、前移、写回、重试、删除、展开状态和 React key 都区分语言。点击时用扩展 background 当前认定的解释语言找卡；拿到的释义是另一种语言时，卡片记下实际语言，同一身份的旧卡由这张新卡取代：旧卡按删除处理，它的令牌从此不再接受任何写入。在途请求不按发出时的 key（含当时认定的语言）找卡，而按（作用域, 归一化的词, 令牌）找：令牌是面板级计数器，按构造唯一，所以语言改变后，词典结果和随后的 `translateWordInContext` 仍写进这张卡。这条链上的每一道关卡都这样找卡：可见性检查（`whenVisible`，含 Clear 暂存列表里的查找）、发出语境请求前的核对（`markContextSent`）、语境结果和错误的写回；作用域和词可以参与匹配，发出时冻结的语言不参与。卡片被删除、被 Clear 后未 Undo、或被重建，链照旧终止；Undo 例外照旧适用。Decision 7、9 的吸收和锚点卡「已有则只回填」的守卫只匹配当前解释语言的卡。没记语言的已存卡片按 `zh-Hans`。句子卡和短语卡的身份不变（#1237）。
- **请求令牌**：每张句子卡、单词/短语卡记着它正在等的请求令牌（面板级计数器，新建、重试、吸收时各取一个新值）。响应只在找到的卡仍带着同一令牌时才写入，否则丢弃：句子卡和短语卡按 id/key 找，单词卡按（作用域, 归一化的词, 令牌）找（见上一条）。新的 pending context 或重排都不取消请求，原来 effect 里的 `cancelled` 删除。这样复用的加载中卡片能收到结果，而 Clear 之后再发同一句话时，上一轮的请求无论先回还是后回都写不到新卡上。单词卡的“先词典、后语境”查询（`fetchWordContext`）是**一次**请求、只取**一个**令牌：`getOneWord` 返回后，先核对卡片仍带着这个令牌，才写词典结果、才发起 `translateWordInContext`，语境请求沿用同一令牌、不另取新值。卡片在此期间被删除、被 Clear，或被删除后以同一 key 重建（新卡已取了新令牌），旧链就此终止：不写入、也不再发起付费的语境请求。
- **Clear 的 Undo 例外**（2026-11-05，#622，用户确认）：Clear 在现有的 5 秒撤销窗口内暂存原列表。已发出的整句、单词语境和短语请求，其成功或错误结果可写入暂存列表；Undo 恢复同一张卡、同一令牌和已有结果，不重复请求。单词的词典响应若在清空期间到达，保留响应但暂停后续处理，Undo 后才按原查询记录一次查词并继续语境请求；不会因 Undo 重查词典或重复计数。未发生 Undo 时不启动后续付费调用。窗口到期或新查询建立列表时，暂存和暂停的后续处理一起作废；旧响应不得复活卡片或覆盖同 key 的新令牌。响应到达不延长撤销窗口；Undo 后仍在途的请求照常写回，错误沿用原有错误/Retry 界面。此例外收窄上一条「Clear 后旧链终止」的范围，永久丢弃仍遵循该规则。
- **再次发送时的锚点词**（扩展 Decision 7）：锚点词成为这张卡的 `clickedWord`，然后按顺序：
  1. 句子已有这个词的嵌套卡：把它移到嵌套列表最前，不再调 `getOneWord` / `translateWordInContext`（出错状态则按它的 Retry 重试）。如果顶层第一条正好是 Decision 7 条件下的同词正文查词卡，把它从顶层删掉，不搬数据：嵌套卡已经覆盖它。
  2. 没有嵌套卡但有紧挨着的正文查词卡：照 Decision 7 吸收。
  3. 都没有：照常 `seedAnchorWord`。

**不变。** Decision B2（正文点词不归属历史句子）、C2（句子内选的短语只进该句子）、Decision 5（句子内选词不重排顶层）都不变。

### 9. 补充（2026-11-17）：句子卡吸收它与上一张句子卡之间所有同词的正文查词卡

**问题。** 用户读一句话时常先点几个词（比如第 1、3、5 个），最后点第 7 个词时才决定把整句发到侧边栏。Decision 7 只看顶层第一条，于是只有第 7 个词进了句子卡，第 1、3、5 个词的卡片仍散在顶层，和这句话分开显示，也没有本句释义。

**决定。** 扩展 Decision 7，取代其中「只看第一条」「必须是锚点词」两个限制：

- **吸收窗口**：从顶层第一条往后扫，遇到第一张句子卡（包括这句话自己在历史里的那张）或列表尽头就停。侧边栏刚打开时窗口是整个列表；之前翻译过句子时，窗口就是两张句子卡之间的那段。
- **吸收条件**：窗口里的正文查词卡（`kind: 'word'`、`dictionaryStatus: 'loaded'`、`contextStatus: 'none'`），其 key（`wordCardKey`）等于这句话里某个词的 key（切词规则与正文点词一致）。只按文字匹配，不管这张卡当初是在哪句话里点的。短语卡、已有本句释义的卡、窗口外的卡都不动。
- **适用所有句子**：浮层整句翻译（有锚点词）和划词整句（ADR-007，没有锚点词）都吸收。
- **顺序**：嵌套列表里锚点词在最前，其余按它们在顶层的原有先后排列。窗口里没被吸收的卡留在原位。
- **再次发送已有句子**（Decision 8）：同样扫窗口。句子里已有同 key 嵌套卡的，删掉顶层卡、不搬数据（把 Decision 8 第 1 条推广到每个被吸收的词）；其余搬进去。
- **一次 AI 调用**：新句子、再次发送出错的句子或点击整句 Retry 时，如有待随整句翻译的吸收卡，把这些词连同各自已有的词典释义带进同一个请求，一次返回整句译文和各词的本句释义（含 `why`），按 ADR-014 的 `translate_sentence_with_word` 结算一次实际 token 用量。没有待合并的词时，整句走 `translateSentence`。已查到词典的吸收卡适用本条，仍遵守 ADR-024 的词典先行。需要 `seedAnchorWord` 的锚点词继续走 `fetchWordContext`。
- **重试与降级**：合并请求失败时，整句和参与合并的词分别写入错误。词卡错误与整句相同时，界面只显示整句错误行。点击整句 Retry 或再次发送出错句子时，将本句语境出错、词典已加载的吸收卡随整句重试，也把这次新吸收的词纳入请求。整句 Retry 仍按原流程处理其他失败的嵌套卡，词典失败的卡走 `fetchWordContext`。词卡单独重试沿用现有流程，词典已加载时只调 `translateWordInContext`。再次发送已加载或仍在加载的句子时，新吸收的词分别走 `translateWordInContext`。合并结果中某个词的本句释义为空时，只给该词补一次 `translateWordInContext`。
- **请求令牌与 Clear**：整句和每张参与合并的词卡各领一个令牌。一次锁内事务分别核对整句令牌和各词卡的 `(sentenceId, key, token)`，将成功或错误写入当前列表或仍可 Undo 的暂存列表。事务只为令牌仍有效且缺少释义的词提交补查计划，沿用该词的令牌。可见的词卡在提交计划时重新记录 `startedAt`。暂存中的补查等 Undo 后在锁内复核令牌并重新记录 `startedAt` 才发送，撤销窗口到期或暂存被替换后就丢弃。面板只执行已提交的计划，沿用 Decision 8 和 ADR-090 Decisions 4、5、7。

**与 Decision B2 的关系。** B2 拒绝的是正文点词那一刻去猜它属于哪条**历史**句子。这里方向相反：句子进侧边栏时，只往回看它前面那一段还没归属的卡片，按文字匹配。按文字匹配会吸进在别的句子里点的同一个词；用户接受这一点（2026-11-17）：窗口很短，误吸收的代价只是卡片换了位置，而且它拿到的是这句话里的释义。B2 依然成立：正文点词照样只进顶层。

---

## Rationale

- **A2 而非 A1**：需求本质要求「多条句子历史」+「每条句子有自己的查词子历史」，这两点单槽位状态无法表达，必须有一个能装多条、且允许嵌套的结构。
- **B2 而非 B1**：把「一个词属于哪条历史句子」的判定丢给正文点词路径，在语义上没有唯一答案（同一个词可能出现在好几条历史句子里），且用户明确不需要这个判断。B2 利用了一个既有事实——句子内选词的处理函数本来就是绑定在那条句子自己 DOM 上的闭包，「它属于哪条句子」这个信息在调用点上是免费的，不需要额外传递任何 id 跨 content.tsx/background/storage。
- **C2 而非 C1**：判定标准统一成「选择动作发生的位置」而不是「查的是词还是短语」，两条规则打架的空间最小，用户心智上「这条句子里选出来的东西都在它下面」是一句话能说清的规则。

---

## Consequences

### Positive

- 句子翻译不再因为回主窗口点词而消失，成为可回溯的历史（需求核心诉求）。
- 正文点词路径的实现反而更简单：不再需要清空句子、不需要任何归属判断。
- 句子内查词结果不重排顶层列表，视觉上不跳动（需求诉求 3）。
- `definitions` + `pendingContext` 两套并行状态收敛成一套，减少了以后新交互要同时考虑两套状态的心智负担。

### Negative

- 是一次真实重构，触及渲染层（单例句子块 → per-entry 渲染）、两条既有点击路径（`mergePageWordLookup`、`handleSentenceSelection`/`upsertPhraseCard`）和 ADR-006/007/008/017 定下的部分实现细节；不是一行 diff。
- 短语卡不再跨句子全局去重（Decision C2 的取舍）：同一短语在两条不同历史句子里分别选中，会在各自句子下面各出现一次，而不是全局合一成一张卡。
- 正文点词与句子内选词现在是两条完全不对称的路径（一个永远置顶顶层，一个永远只进所在句子），需要在代码里用清晰命名/注释体现这是刻意分界，避免以后被误「统一」。

### Mitigation

- 建议实现顺序（每步可独立验证）：
  1. 定义 `PanelEntry`/`SentenceEntry` 类型 + 把 `entries` 迁移进来替换 `definitions`（先不改 `pendingContext`，行为等价于今天）。
  2. 把 `pendingContext`/`chinese`/`status` 收进 `entries` 里的 `SentenceEntry`，渲染改 per-entry；此步交付「句子进历史列表」。
  3. `mergePageWordLookup` 删清空逻辑；此步修掉「句子消失」的 bug。
  4. `handleSentenceSelection`/`upsertPhraseCard` 改成接收 entry id、落点改成对应句子的 `words`；此步交付「句子内查词不跳动」。
- 测试沿用 ADR-017 的 seam 划分（`SidePanel.tsx` 组件 RTL 测试），新增：多条句子历史共存、正文点词不清空任何句子、句子内点词只改该句子的 `words` 且顶层顺序不变。

---

## Out of Scope（本次不做）

- 正文点词与历史句子的归属匹配（Decision B1 的方向），如用户以后反馈需要，见 Revisit。
- 句子历史的持久化（跨会话保留）：`entries` 沿用现有惯例（同 ADR-006 注释）purely local，不写 `chrome.storage`；如需持久化是另一个 ADR。
- 历史列表的容量上限/清理策略（目前沿用「Clear 按钮整体清空」，不做单条删除或自动裁剪）。

---

## Revisit Trigger

- **用户反馈想知道正文点的词是否出现在某条历史句子里**：重新评估 Decision B（B1 方向），届时需要设计「一个词匹配多条候选句子」时的消歧 UI。
- **短语卡不跨句子去重让用户困惑**（同一短语在不同句子下面反复出现）：重新评估 Decision C2，可能需要引入「全局短语卡 + 句子内引用」两层结构。
- **历史列表长到需要清理/持久化**：另立 ADR 讨论容量策略与是否持久化。

---

## 修订记录

- 2026-11-02，issue #589：新增 Decision 8。同一句子只保留一张句子卡（id 由归一化句子决定，再次发送只前移、不重新翻译），短语卡按作用域 + 归一化短语（顶层再加语境句）去重，异步结果按卡片 key 和请求令牌写回，并规定再次发送句子时已有嵌套锚点卡优先于 Decision 7 的吸收。原因：重复卡片和重复的整句 AI 调用（用户付费）。
- 2026-11-02，issue #589（spec 评审第 2 轮）：Decision 8 的请求令牌补充一条：单词卡“先词典、后语境”的整条查询共用一个令牌，词典响应返回后先核对令牌再发起语境请求。原因：否则卡片被删除或 Clear 后重建时，旧的词典响应仍会发起一次付费的语境 AI 调用，甚至覆盖新卡的结果。

- 2026-11-05，issue #622：Decision 8 补充 Clear 的 Undo 例外。保留在途结果、Undo 后恢复词典优先链，避免恢复出永久加载的卡片，同时保持清空期间不启动后续付费请求。
- 2026-11-17：新增 Decision 9，取代 Decision 7 的「只看顶层第一条、只吸收锚点词」。句子卡吸收它与上一张句子卡之间所有同词的正文查词卡，按文字匹配；被吸收词的本句释义随整句翻译一次 AI 调用返回。原因：用户发送整句前通常已在这句话里点过好几个词，这些卡片应归到句子下面。
- 2026-11-19，issue #980（spec 评审第 1 轮）：明确 Decision 9 的整句重试、计费标识与缺词补查的事务和 Undo 规则，并补上加载中再次发送的处理。原因：整句错误行会合并显示相同的词卡错误，重试须避免逐词重复发起付费请求，清空期间的补查也须遵守共享历史的请求令牌和撤销窗口。
- 2026-11-27，issue #1235：Decision 8 的单词卡身份加上解释语言，Decision 7、9 的吸收只匹配同语言的卡。原因：所有者决定历史卡片保持查词时的语言，只按拼写识别会把中文卡改写成英文，或点词时复用另一种语言的旧卡。
- 2026-11-27，issue #1235（第 2 轮评审）：Decision 8 的单词卡在释义语言与点击时认定的不同时，在途请求按令牌找卡，被取代的旧卡令牌作废。原因：身份里带了语言后，按发出时的 key 找卡会在语言改变后丢掉词典结果和语境请求。
- 2026-12-14，issue #1892，ADR-146：Decision 8 的顶层短语卡身份也带上解释语言（作用域内的短语 key 加语言），同一短语在另一种语言下选中会新增一张卡；嵌套短语卡仍用裸 key。原因：页面的划选请求现在带访问语言，卡片要按语言区分。
- 2026-11-27，issue #1235（第 3 轮评审）：Decision 8 的按令牌找卡扩到 `whenVisible`、`markContextSent` 和语境结果写回，请求令牌一条不再要求单词卡按发出时的 key 找。原因：只改写回时，可见性检查和发送前核对仍按旧 key 落空，语境请求根本不会发出。
