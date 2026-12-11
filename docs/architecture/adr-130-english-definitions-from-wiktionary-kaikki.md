---
status: accepted
date: 2026-12-11
related: adr-098（本 ADR 取代其决策 2）、adr-030（查词 provider 链；本 ADR 推翻其 Options B1，并把决策 4 的 Wiktionary 从在线 API 改为离线文件）、adr-129（解释语言）、adr-131（数据文件）、adr-132（许可证）、#1103、#1764
---

# ADR-130：英英释义的数据源是 Wiktionary，取 kaikki.org 的 Wiktextract 数据

Catglish 的释义原来只有英→中。线上第一位真实用户（母语看起来既不是中文也不是英语）来信要英英释义：词义、词性和例句（#1103）。所有者决定支持：解释语言（ADR-129）为英文时，用英文解释英文，不出现中文。这推翻了 ADR-030 Options B1（当时认为给中文母语读者看英英释义是降级），现在由用户自己选。本 ADR 只定英文释义从哪里来。

## 决定

- 数据源是 English Wiktionary，输入用 kaikki.org 发布的 Wiktextract 解析结果 `raw-wiktextract-data.jsonl.gz`（含所有语言，压缩后约 3GB），流式筛出 `lang_code == "en"` 的词条。kaikki 单独打包的英语文件已标 deprecated，不用。
- 离线使用：整理成本地文件后查询（ADR-131），运行时不调任何在线接口。

## 否决的方案

- **Wikimedia 官方 XML dump**：内容是 wiki 源码和模板，要自己渲染。
- **Wiktionary REST API**：标着 experimental，RESTBase 在下线。ADR-030 决策 4 原计划从它起步。
- **第三方包装 API**：没有 SLA。
- **Open English WordNet**：抽样发现义项排序不适合学习者（`run` 第一个义项是棒球得分），没有 `selfie`、`binge-watch` 这类新词，只有 32% 的义项有例句。
