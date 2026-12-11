---
status: accepted
date: 2026-12-11
related: adr-098（本 ADR 取代其决策 4）、adr-030（本 ADR 修订其许可证版本 3.0 → 4.0，沿用 Options G2 的分表隔离）、adr-130（数据源）、adr-131（数据文件）、#1234、#1764
---

# ADR-132：Wiktionary 的许可证是 CC BY-SA 4.0：署名放在「数据来源」页，数据和我们自己的数据分开存放

英英释义用 Wiktionary 的数据（ADR-130）。它的许可证是 CC BY-SA 4.0（外加 GFDL）；ADR-030 写的 3.0 已过时。许可证要求署名，并要求改编内容以相同方式共享，所以要定署名放哪、ShareAlike 的边界在哪。

## 决定 1：署名放在一个页面上

- 「数据来源」页（`/data-sources`）写明：释义来自 English Wiktionary、许可证 CC BY-SA 4.0（附许可证链接）、数据经过修改（筛选、格式转换），并致谢 Wiktextract / kaikki.org。服务条款、隐私政策和网站页脚链接到这一页。
- 查词浮层不逐词显示许可证或来源：CC BY-SA 4.0 第 3(a)(2) 条允许按媒介合理的方式署名，包括链接到一个载明署名信息的页面。
- 没有这一页，就不能把 Wiktionary 释义给用户看。

## 决定 2：Wiktionary 数据不和我们的数据混在一起

- ShareAlike 约束的是我们对外提供的改编内容：用户看到的释义，以及我们如果对外发布这个 SQLite 文件。我们自己的代码、`words` 和用户数据不受它约束，前提是不和 Wiktionary 数据混在一起。
- 所以 Wiktionary 数据只存在它自己的文件里（ADR-131），不写进 `words`，也不和 AI 释义、用户数据混表。表的隔离就是在划定 ShareAlike 的边界。
