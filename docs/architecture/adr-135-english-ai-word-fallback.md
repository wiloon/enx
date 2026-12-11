---
status: accepted
date: 2026-12-11
related: adr-098（本 ADR 取代其决策 5 中关于 AI 兜底的部分）、adr-045（AI 单词兜底；本 ADR 给它加英文路径）、adr-091（中文 AI 候选释义，另一张表）、adr-124（AI 访问状态）、adr-044（`aiWordFallback` 偏好）、adr-133（英英查词）、adr-134（词的身份）、adr-136（例句）、#1236、#1231、#1764
---

# ADR-135：英文 AI 单词兜底：Wiktionary 查不到时由 AI 写英英释义，存进一张共享的表

解释语言为英文时，Wiktionary 查不到的词不能退回中文（ADR-133）。中文模式下已有 AI 单词兜底（ADR-045），需要决定英文模式下怎么做、生成的释义存哪里、谁能看到。

## 决定

- **查不到时走 AI 兜底**，AI 输出英英释义和例句。谁能用、自动还是手动，和中文兜底一样：看 AI 访问状态（ADR-124）和 `aiWordFallback` 偏好（ADR-044）。不能用 AI 的用户看到「没有找到英文释义」和升级入口。
- **存进我们自己的一张表**（`ai_english_definitions`），用 `word_id` 关联 `words.id`（ADR-134）。不进 `words`，不进 Wiktionary 文件，和 ADR-091 的中文候选表分开。
- **对所有能用 AI 的用户共享，不论质量分**。质量分和提示词版本留给管理员复核（#1231）。所以英文路径不设 `MinQuality`，也不受 ADR-045 决策 8 的每用户每日写入上限约束；调用次数上限照旧。
- **读取**：Wiktionary 未命中时，第一次查词（`Resolve`）就读这张表，只对能用 AI 的用户返回，规则同 ADR-045 决策 6。Wiktionary 命中优先于表里的 AI 释义。
