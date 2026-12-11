---
status: accepted
date: 2026-12-11
related: adr-098（本 ADR 取代其决策 3 中关于数据文件的部分）、adr-130（数据源）、adr-132（许可证）、adr-133（英英查词怎么读这个文件）、adr-043（词的规范化）、#1233、#1239、#1295、#1318、#1416、#1764
---

# ADR-131：Wiktionary 数据文件：用 Go 在本地构建，只读 SQLite，像 ECDICT 一样部署

英英释义的数据来自 kaikki 的 Wiktextract 文件（ADR-130），3GB 的 JSON 不能直接查。需要决定把它整理成什么、谁来整理、怎么送到各个环境。

## 决定 1：构建程序

- 用 **Go** 写（`enx-api/cmd/wiktionary-build/`，不进服务端镜像）：直接复用 `dictionary/wordform` 的规范化规则，文件里的查询键和服务端查词的键不会不一致（ADR-043）；用 Python 就得再抄一份这些规则。查询键的规则是 `wordform` 里的一个导出函数，构建程序和服务端调用同一个。
- **在本地（ser8 或 Mac）运行，不进 CI**：输入 3GB，没有必要每次 CI 都跑。

## 决定 2：文件里留什么

- 保留：词头、词性、义项释义、义项标签、例句、IPA（美式、英式各一个）、form-of / alt-of 关系（`was` → `be`）。丢掉：词源、各语种翻译、分类、同义词等关系、带出处的文学引文、残留的 wiki 标记。
- 专有名词（`pos = name`，约 20 万条）保留。
- 过滤带 `archaic`、`obsolete`、`historical` 标签的义项。
- 词性的先后顺序有 ECDICT 词性频率字段（`pos`）时按它排，没有时按 Wiktionary 原顺序。
- 例句只留真正的例句：除带出处的引文外，整条丢掉（不截短）以关系标签加冒号开头的（`Synonym(s)`、`Near-synonym(s)`、`Antonym(s)`、`Hypernym(s)`、`Hyponym(s)`、`Meronym(s)`、`Holonym(s)`、`Coordinate term(s)`、`Alternative form(s)`、`See also`、`Former name(s)`、`Pitch contour`）、以 `http(s)://` 开头的，以及以日期加逗号开头的（年份、年份区间、`c. 1851`、日月年）。

## 决定 3：ECDICT 只在构建时当信号用

中文不写进文件。ECDICT 在构建时回答两个问题：

- **这个词是不是只是变形**（`lemma_preferred` 表）：有自己词条、又是另一个词变形的键，如果它的 ECDICT `translation` 只含原形引用（`be的过去式`、`have的第三人称单数现在式` 这类，可带词性前缀；任何其他文字都算它自己的义项），就记进表里；ECDICT 没有这个词或 `translation` 为空时，自己的词条全是专有名词才记。
- **要不要同时注明原形**（`lemma_also` 表）：有自己词条且没记进 `lemma_preferred` 的键，把 ECDICT `exchange` 里的原形（`0:<原形>`）规范化后，和 `forms` 里指向其他键的关系匹配；匹配上就记下当前键和那条关系的 `lemma_key`。ECDICT 没记原形的不记，所以 `run`、`get` 不会出现 rin、git 这类冷门原形。关系用词取 Wiktionary 的变形标签，不取 ECDICT 的 `1:` 字段（它有误标，例如把 `rose` 标成过去分词）。

查词怎么用这两张表见 ADR-133。

## 决定 4：格式

- 社区没有 Wiktextract 的标准 SQLite 格式。我们的表沿用 Wiktextract 的字段名：`meta`（数据来源、日期、版本、许可证、计数）、`entries`、`senses`、`examples`、`forms`（变形 → 原形）、`form_ipa`（只有变形义项、没有自己词条的词的音标，如 `went`）、`lemma_preferred`、`lemma_also`。
- `schema_version` 是 1。读取方可以缺省的新增表不升版本号：服务端打开文件时检查一次有没有 `lemma_preferred` 和 `lemma_also`，没有就当作没有任何标记；旧版服务端忽略它们，回滚后仍能打开新文件。
- 文件**只读**：enx-api 以 `mode=ro` 打开，从不写入。

## 决定 5：部署和 ECDICT 一样半自动

- 文件在 ser8 上构建，通过自动检查（`task wiktionary:check`）和所有者抽查后，经 HomeLab NAS 的 S3 分发到 HomeLab 和本地开发环境；生产经阿里云 OSS 同步到 AWS S3，国内版和海外版共用同一份产物。步骤在 w10n-config `infra/homelab/k8s/enx/README.md` § Wiktionary。
- 文件名是 `wiktionary-<source_date>.db`（`YYYY-MM-DD`）；同一份数据重新构建时依次叫 `wiktionary-<source_date>_r2.db` 到 `_r9`，旧文件留着回滚。本地开发默认取 `~/.local/share/enx/wiktionary/` 里这两种名字按 `LC_ALL=C` 排序最后的一个。
- 不作为 GitHub release 附件发布。大约每季度更新一次。
