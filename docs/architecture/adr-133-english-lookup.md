---
status: accepted
date: 2026-12-11
related: adr-098（本 ADR 取代其决策 5 中关于查词路径的部分和决策 3 的音标规则）、adr-018（`Resolve` 是唯一查词入口）、adr-129（解释语言）、adr-131（数据文件和它的两张原形标记表）、adr-134（词的身份）、adr-135（英文 AI 兜底）、adr-008（多词划选的语境查询）、adr-029 / adr-079（查词配额）、#1234、#1295、#1318、#1241、#1764
---

# ADR-133：解释语言为英文时的查词：释义来自 Wiktionary，变形词跳回原形，绝不退回中文

解释语言（ADR-129）为英文时，点一个词要给出英文释义。英文释义在 Wiktionary 数据文件里（ADR-131），而原有的查词路径、`words` 表和 ECDICT 都是英→中的。需要决定英文查词走哪条路、查到变形词和查不到时怎么办。

## 决定 1：释义只来自 Wiktionary

- 解释语言为 `en` 时，`dictionary.Service.Resolve`（ADR-018）的释义来自 Wiktionary 文件，不用 `words` / ECDICT 的释义；它们只用来确定词的身份（ADR-134）。
- **不退回显示中文**：选了英文的用户可能看不懂中文。Wiktionary 查不到时走英文 AI 兜底（ADR-135），不可用时显示没有找到英文释义。
- 查词配额（ADR-029 / ADR-079）计数方式不变，英英查词和英中查词一样计一次。

## 决定 2：变形词

- 没有自己词条的变形词，或被记进 `lemma_preferred`（ADR-131）的词，跳回原形并注明：`was` 显示 `be` 的词条，标题下写 "past tense of be"；`ran` 写 "past tense of run"。跳转用第一条指向别的键的变形关系。
- 有自己词条的词显示它自己的词条，一般不加变形注记。只有记进 `lemma_also`（ADR-131）的词，在自己的词条上方注明 "also <关系> of <原形>"（`saw`："also past tense of see"，`left`："also past tense of leave"），原形和关系取 `lemma_also` 指定的那一条，义项仍是被点词形自己的。"also" 不能省：下面的义项是这个词自己的，写成 "past tense of see" 会被读成 see 的义项。
- 音标总是**被点词形自己的**：点 `went` 显示 `go` 的义项和 `went` 的音标；没有就不显示，不借原形的。英文模式用 Wiktionary 的 IPA，不用 ECDICT 的音标。

## 决定 3：短语仍走 AI

点击查词只接受单个词（`QUERY /api/dictionary/entries` 拒收带空格的条目）。划选多个词走 ADR-008 的语境查询，本来就由 AI 解释；英文模式下 AI 用简单英文解释（ADR-139）。让短语先查内置词典是另一件事（#1241）。
