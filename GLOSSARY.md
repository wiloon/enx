# ENX

AI 辅助英语阅读工具。用户在网页上阅读英文时，ENX 标注生词、点词查释义、划词翻译整句，并把查过的词沉淀到生词本与复习系统。仓库含 `enx-api`（后端）、`enx-ui`（Web 前端）、`enx-chrome`（浏览器扩展）。（P2P 同步 `enx-sync` 已于 2026-10-01 移出仓库并归档，见 `archive/enx-sync-final` tag 与 wiloon/enx-sync-archive。）移动端见下文「原生阅读视图」与 adr-042。

本文件只是术语表。实现决策见 `docs/architecture/adr-*.md`。

## Language

### 版本（跨组件）

**海外版（global edition）/ 国内版（cn edition）**：
ENX 的两个部署，跑同一份代码，差异只在部署配置：身份服务、收款、AI provider、托管、运营方都按版本配置。两个版本的账号和数据完全隔离，同一个人在两边是两个互不相关的账号。见 adr-035。
_Avoid_: 中国版、国际版、fork、分支版本

### 身份与账户（跨组件）

**本地用户身份（local user identity / `users.Id`）**：
ENX 自己的用户主键，UUID。生词本、复习、`stripe_customer` / `credit_accounts` / `subscriptions`、token 计费等所有业务数据都键在它上面。外部认证身份首次登录时由 `GetOrCreate` 派生并绑定。
_Avoid_: user id（单说时含糊）、账号、login id

**外部认证身份（external auth identity）**：
第三方身份服务里的用户标识：海外版是 Clerk 的 `user_xxx`（adr-015），国内版是自托管 Logto 的 `sub`（adr-036）。每个部署只有一个身份服务。ENX 只用它认出「登录的是谁」并映射到某个本地用户身份，不用它键任何业务数据。`users` 表存一列做这个映射。（更早是 Cognito 的 `sub`，见 adr-004。）
_Avoid_: sub、cognito sub、clerk id（口头）

**注销账号（account deletion）**：
删除一个本地用户身份及其全部数据，同时删除对应的外部认证身份。由用户自助发起，或由管理员发起。账本和试用发放记录保留。注销后用同一邮箱（国内版：同一微信）重新注册，得到的是一个新的本地用户身份。两个版本都由用户输入 `DELETE` 确认自助注销。见 adr-062、adr-036。
_Avoid_: 软删除、停用（那是禁用）

**账号注册（account registration）**：
用户主动开始并完成身份验证后创建一个 ENX 账号的动作。注销后重新注册会创建新的 ENX 账号。见 adr-173。

**注册方式（registration method）**：
创建该 ENX 账号的那次已验证身份交易所证明的方式。目前只有微信。没有这份证明时不记录，已有账号也不补记。见 adr-176。

**禁用账号（disabled account）**：
管理员让一个账号不能登录、不能调用任何接口，可以解除，数据不动。与撤销会话不同。见 adr-062。
_Avoid_: 封号、拉黑、ban（口头可以，代码里用 disabled）

**撤销会话（revoke sessions）**：
管理员让用户在所有设备下线。账号保持可用，用户可重新登录。国内版在撤销成功后立即拒绝旧访问令牌。见 adr-062、adr-172。

**试用发放记录（trial grant record）**：
某个试用身份键领取过试用积分的记录，按键的 HMAC 存储，不随账号注销而删除，用来保证同一个人只领一次试用；已有记录的人重新注册后认领邀请码，邀请人和被邀请人都不得奖励。试用身份键按版本取：海外版是邮箱，国内版是微信 `unionid`。见 adr-062、adr-036。
_Avoid_: trial claim（「认领」专指 adr-051 的邀请码认领）

**内测计划（beta program）**：
有名字的一期内测（私有内测或公开内测），有必填的结束日期。管理员创建；到结束日期自动结束，管理员可以延长或提前结束；结束时它的所有内测成员资格一起结束，它的邀请链接全部失效。见 adr-123。
_Avoid_: beta 活动、测试组

**内测邀请链接（beta invite link）**：
属于一个内测计划、带不可猜令牌的链接，设有领取上限，可以限定邮箱、设过期时间、撤销。用户点开后不登录也能看到产品介绍、计划和权益；登录后点「Join the beta」即加入，并得到入组积分。见 adr-123。
_Avoid_: 邀请码（那是 adr-051 的邀请积分）

**内测成员资格（beta membership）**：
一个本地用户在一个内测计划里的成员记录。加入开始首段有效时段，被移除或计划结束时停止；计划仍在进行时，管理员可恢复被移除的成员资格，开启下一段有效时段。有效期间显示 Beta Tester 徽章。用户和管理员能看到各段参与经历，注销时随成员资格删除。见 adr-123、adr-169。
_Avoid_: 内测用户（单说时分不清是否仍在组）

**内测参与者（beta participant）**：
有过内测成员资格、但目前已全部结束的用户；长期显示这个标记，以区别于仍在测试中、显示 Beta Tester 徽章的成员。见 adr-123。
_Avoid_: 前内测用户、Beta Tester（那只指成员资格仍有效的人）

**入组积分（beta join credits）**：
用户用内测邀请链接加入内测计划时自动得到的积分，数量和过期方式由管理员创建这一期计划时指定，同一期人人相同；永不过期的进充值积分池，加入后 N 天过期的进内测积分池。有效期和计划何时结束无关。每期计划每人一次。见 adr-123。
_Avoid_: 试用积分（那是注册时发的、会过期）、内测奖励（单说时分不清是入组积分还是反馈奖励）

**内测积分池（beta credit pool）**：
存放会过期的入组积分的积分池，有自己的过期时间，到期清零；有效余额大于 0 时算付费档（过期后按 0 算）。永不过期的入组积分不进这里，进充值积分池。见 adr-123。
_Avoid_: 试用积分池（那是注册试用和邀请积分，不算付费档）

**反馈奖励（beta feedback reward）**：
所有者每月评审内测成员的反馈，对带来真实改进的反馈用管理员补发发放的积分，进充值积分池，永不过期，每人每月最多 300。见 adr-111。
_Avoid_: 内测奖励（单说时分不清是入组积分还是反馈奖励）

**体验订阅（trial subscription）**：
在 Stripe 建的 Pro 订阅，处在 Stripe 的体验期，不需要付款方式；到期没绑卡就取消、回到免费档，绑了卡就转成付费订阅。它的积分进订阅积分池，和试用积分无关。设计已留档，暂未启用。见 adr-100。
_Avoid_: 试用（试用专指试用积分）、赠送订阅、comp

**会话同步（session sync）**：
用户在 Catseye 网站登录后，打开浏览器扩展即为登录态、无需在扩展里再登一次。靠 `@clerk/chrome-extension` 的 `syncHost` 实现：它指向 Clerk 会话 cookie 所在的源（开发实例是网站域名，生产实例是 Clerk Frontend API 域名 `clerk.catglish.com`）；登录 tab 本身开在网站上。见 adr-015。登录动作的收尾（扩展打开网站登录 tab、登完关掉中转页 `/extension/connected` 并把用户切回原来在读的页面）见 adr-020。
_Avoid_: SSO、单点登录

**登录回跳页（`/extension/connected`）**：
enx-ui 的一个中转页。扩展发起的网站登录（`/sign-in?src=extension`）登录成功后落到这里；它经「网页→扩展」通道发 `enx:signed-in`，扩展据此关掉这个 tab、切回用户原来的标签页、发登录成功通知。普通 web 访客直接打开它无害（扩展不在场即 no-op）。见 adr-020。
_Avoid_: 登录成功页、callback 页

### 用量与防护（enx-api）

**每日查词配额（daily lookup quota）**：
一个用户一个 UTC 日内能用多少词典用量：每记一次查词算 1；读释义时，该用户没查过的词每个算 1，查过的词（生词本里查词次数大于 0 的，已认识的也算）不算，所以预取通常不占配额。分免费档和付费档两档。对大多数免费用户很宽、正常阅读碰不到；高频使用的免费用户偶尔撞到，兼作引导付费；对付费档用户是保护 API 的总量兜底。管总量，不管速度（速度是请求限流的事）。单独计数，不从查词事件推导。超出时返回 429，错误码 `lookup_quota_exceeded`。配额怎么用档位（上限、429 提示）见 adr-149。见 adr-029、adr-079、adr-080、adr-143、adr-149。
_Avoid_: 配额（单说时可能指 AI 积分）、限流、rate limit（那是下面的请求限流）；不要拿它当「今天查了几个词」

**付费档（paid quota tier）**：
按付费用户对待的那一档用户：每日查词配额对它用付费档上限，复习对它没有每日上限（adr-177）；能不能用 AI 不看它。此刻有生效中的已接受订阅，或充值积分池、内测积分池有效余额大于 0 的用户适用（内测积分池见 adr-123）；余额用完、透支、被扣回到 0 及以下或内测积分池过期，就回到免费档。充值积分池里的积分不分来源（购买、邀请人奖励、管理员补发、永不过期的入组积分）。试用积分池里的积分（注册试用、被邀请人的邀请积分）不算。三项都读到且都不成立是免费档；得出付费档之前有一项读取失败是读不到档位，既不算付费档也不算免费档，由各用法自己定。见 adr-143。
_Avoid_: 订阅档（只买过充值的用户也在这一档）、付费用户（单说时不清楚指付过钱还是现在付费）、订阅档位（那是 Pro / Pro+ / Max）

**AI 访问状态（AI access status）**：
一个用户此刻能不能用 AI，以及不能用时是等恢复还是要付费：用积分、用当日额度、冷却中、需付费，四者取一。所有 AI 功能都按它判断，不各自判断。见 adr-124。
_Avoid_: `CanUseAI`、有资格、AI 资格（旧说法，只分能与不能）；付费档（那管查词上限和复习上限，不管 AI）

**请求限流（request rate limit）**：
按用户限制已登录请求的**速度**，所有已登录接口共用一条宽松规则，不分套餐，只拦脚本、不拦正常阅读的人。超出时返回 429、`Retry-After`，错误码 `too_many_requests`。见 adr-060。
_Avoid_: 配额、quota（那是上面的每日查词配额）、throttling

**每日免费 AI 额度（daily free AI allowance）**：
账本里没有积分的用户每个 UTC 日可以花的一小份 AI 积分预算。单独计数，不发进账本，当天没用完的作废。它是 AI 访问状态「用当日额度」的来源；用完就是冷却中。见 adr-125。
_Avoid_: 免费积分、每日赠送积分（它不进账本，也不能攒）、试用（试用专指试用积分）、AI 配额

**匿名查词（anonymous lookup）**：
未登录时的点击查词：只显示词典释义，不记查词次数，不产生单词高亮，不进生词本，也不调用 AI。只在从未登录过的浏览器上出现；登录过之后未登录就是「请登录」。有自己的每日额度，按设备标识和 IP 各算一层，与每日查词配额无关；不算活跃用户。见 adr-162。
_Avoid_: 游客模式、试用（试用专指试用积分）、免登录查词配额（它不是每日查词配额的一档）

**设备标识（device ID）**：
扩展随机生成、存在扩展本地的标识，重装即更换。匿名查词用它分设备的匿名额度；登录后的 AI 调用也带上它，只用来观察同一设备上的换号行为，不限制任何请求。服务端只存哈希。见 adr-127。
_Avoid_: 匿名设备标识（旧名，登录后也用）、设备指纹（它是随机数，不从设备特征推导）、匿名用户 ID

### Reader documents

**Reader document**: A user's saved passage in Reader. Editing continues the same document; New starts a separate document.

**Reader document version**: An ordered revision of one Reader document. A later revision supersedes earlier revisions; the version is separate from the document's retention period.

### 释义（跨组件）

**解释语言（explanation language）**：
用户选定的输出语言，适用于释义、语境释义和整句翻译。整句翻译的原文可以是英文、中文或夹杂两者，见 ADR-152。用英文解释英文词是英英释义。是每个登录用户一个的服务端偏好，第一次使用时按浏览器语言推断并保存；与界面语言（ADR-096）无关。定义见 adr-165；英英释义见 adr-133。
_Avoid_: 词典语言、翻译语言、界面语言（ADR-096 的另一件事）

**当前解释语言（current explanation language）**：
一次页面访问里实际使用的解释语言。页面打开时等于偏好，用户在浮层或侧边栏的 `中 / EN` 开关上切换后是最后一次的选择，页面重新加载后回到偏好；不保存。从页面发出的查词和送进侧边栏的请求都用它。见 adr-165。
_Avoid_: 页面语言（易与原文语言混淆）、访问语言、语言对

### 阅读辅助功能（enx-chrome）

**学习模式（learning mode）**：
用户在某个页面上启用 ENX 后的状态。由工具栏弹窗（popup）的「Read with Catglish」开启（发 `enxRun`），`enxStop` 关闭。启用后整篇取词、查词、并激活下面的交互。这是 **enx-chrome** 的概念；移动端见下文「原生阅读视图」。
_Avoid_: 阅读模式、reading mode（二者易与浏览器 Reader View 或移动端原生阅读视图混淆）

**选中子文档（selected child document）**：
这次启用学习模式时，解析器选中的那一个同源 HTTP(S) iframe 文档。顶层文档仍负责这个标签页的启停和徽标。换掉、藏起或不再选中它之后，这次启用对它不再有效；新文档要等用户再次从弹窗启用。见 ADR-154。
_Avoid_: 用 frame ID 或 URL 指代它（导航后 frame ID 会复用，两个相同 URL 的 frame 不是同一份文档）

**正文（article）**：
**enx-chrome only**: An area of a page explicitly chosen by the user or identified by automatic detection as the article. Click lookup, word highlighting and reading statistics apply inside the article. A whole page used when neither choice nor detection finds an article is not itself an article. See ADR-034 and ADR-073.
_Avoid_: equating an article with the whole page, or assuming every `main` element is an article

**点击查词（click-to-lookup）**：
点正文里任意一个英文词，显示该词释义。在扩展里是学习模式的核心交互（经查词浮层展示），只在正文里生效，正文以外的文字靠划词（拖选、双击）查词；不单独设开关——跟随学习模式开关，不依赖任何注入到正文的标记元素。在 iOS 上发生在**原生阅读视图**内（不在 WebView 内），见 adr-042；iOS 查词 UI **不称**查词浮层（命名待定）。
_Avoid_: 点词翻译、tap-to-translate

**查词浮层（word popover）**：
**仅 enx-chrome**：点击查词后紧贴该词弹出的浮层，显示音标、释义、复习档位，并带打开 Side Panel（整句+词义）的入口。由 content script 注入进正文，用 Popover API 渲染，一次只有一个、下次查词即被替换。代码：组件 `WordPopover`（`src/components/WordPopover.tsx`）、`showWordPopover()`；DOM 是 `#enx-anchored-overlay`（与划词提示浮层共用的定位脚手架 `createAnchoredOverlay`）。**不是** Chrome 的 action popup，也不是 Side Panel 里那种会累积的卡片，也不是 iOS 原生查词 UI。
_Avoid_: 弹窗、popup（专指下面工具栏那个）、单词卡 / word card（专指 Side Panel 列表里的卡，见下）、tooltip

**工具栏弹窗（popup）**：
左键点扩展工具栏图标弹出的小窗（`popup.html`，manifest 的 `action.default_popup`），承载登录态提示、学习模式开关。是 Chrome 的 action popup；右键图标走的是 Side Panel，是另一条路径。
_Avoid_: 查词浮层、扩展面板、side panel

**单词卡 / 短语卡 / 整句卡（word card / phrase card / sentence card）**：
Side Panel 里那条会累积的卡片列表的三种条目（`WordCardData`，见 adr-006、adr-008）。查词浮层里查过的词会被「镜像」成列表里的一张单词卡。是 Side Panel 的概念，不是正文里的浮层。列表按所属标签页一份，存在 `chrome.storage.session`（`enx-panel-history:<tabId>`），同一标签页的多个面板实例共享这一份（ADR-090）；不是只活在某个面板页面的内存里。
_Avoid_: 用「单词卡」指正文里的查词浮层

**更简单的近义词（simpler synonym）**：
在原句中可以替换被查单词或短语、且更常见、更易懂的英文表达。见 ADR-103 决策 3。

**吸收（absorb）**：
一句话发到 Side Panel 时，把它和上一张整句卡之间、这句话里出现过的词的单词卡，从顶层挪进这张整句卡的嵌套列表，并补上这些词在本句的释义。只在整句卡建立或再次发送时发生；正文点词本身从不归入任何整句卡。见 adr-023 Decision 9。
_Avoid_: 合并、归并、收纳

**单词高亮（word highlight）**：
给「值得复习」的生词在正文里加彩色下划线，颜色按复习档位分级。是一个**独立的、用户可开关**的功能（默认开，设置项 `enx-word-highlight-enabled`）。关掉后正文无下划线，但点击查词照常。
_Avoid_: 生词标注、划线、underline（作动词时）

**复习档位（review bucket）**：
一个生词按 `LoadCount`（被查过多少次 / 复习进度）落入的等级，决定单词高亮的颜色。少数几档（5–6），不是连续渐变。
_Avoid_: 熟练度、mastery level（`mastery` 在 IELTS 词表语境另有含义，见 adr-003）

**划词整句翻译（drag-select sentence translation）**：
选中一句话（或带句末标点、或超过短语长度的选区），把整句发到 Side Panel 翻译。见 adr-007。
_Avoid_: 选择翻译、划句翻译

**悬停整句翻译（hover sentence translation）**：
**仅 enx-chrome**：指针在正文某个词上停留片刻，该词所在句子的句尾出现翻译按钮，点它把整句发到 Side Panel 翻译。不查词、不计查词次数。用户可在设置里关闭。见 adr-150。
_Avoid_: 悬停翻译（易误解为悬停即翻译）、hover lookup

**书（book）/ 书标识（book key）**：
阅读位置和钉住的句子的归属单位。默认一个规范化后的页面地址就是一本书；站点适配器可以把同一本书的多个页面归为一本。Standard Ebooks 的整页版与章节版分别算一本书，章节版的各章节归为一本。见 adr-175。
_Avoid_: 文档、页面（指书时）

**阅读锚点（reading anchor）**：
正文里的一句话，以及在页面上找回它所需的信息（前后文、偏移、所在页面）。查词、翻译整句、钉住句子可以产生一个经过定位验证的有效锚点。对用户只显示句子原文。见 adr-175。
_Avoid_: 书签、bookmark（与浏览器书签混淆）、标记

**阅读位置（reading position）**：
一本书最近一次有效操作产生的阅读锚点，每本书只有一个，按操作发生时间决定先后。见 adr-175。
_Avoid_: 阅读进度、水位（那是 `readingProgress` 的阅读量统计）、上次位置

**钉住的句子（pinned sentence）**：
用户在侧边栏整句卡上主动钉住的阅读锚点，一本书可以有多条，取消钉住前不会被覆盖。见 adr-175。
_Avoid_: 收藏句子（「收藏」指收藏页面，见下文）、星标、书签

**短语查询（phrase lookup）**：
选中 2–5 个词、无句末标点的选区，走 AI 的「在上下文中解释这个短语」，而非词典查询（词典无短语条目）。见 adr-008。
_Avoid_: 词组翻译、idiom lookup

**整句+词义合并调用（sentence-with-words）**：
翻译或重试一张**吸收**了单词卡的句子卡时，用**一次** AI 调用（`POST /api/translate/sentence-with-words`）同时拿到整句译文和每个被吸收的词「在这句里的含义」。某个词的释义为空时，只对那个词单独再查一次词义。见 adr-023 Decision 9（思路源自 adr-014；adr-014 的单词版 `sentence-with-word` 已于 #1135 删除）。
_Avoid_: 合并翻译、combined translate

**Span pair (片段对应)**:
Two contiguous stretches of text that express the same meaning in a sentence card, one in the original and one in the translation or restatement. They can contain different numbers of words. See ADR-103 Decision 5.

**Credit ledger (积分账本)**:
The record of credit balances and movements across the trial, beta, subscription and top-up pools. In code, `billing/credit` implements operations on the ledger, `billing/creditledger` reads its history, and `referral/adapters.Ledger` adapts it for referral operations. See adr-009, adr-048, adr-063, adr-123.
_Avoid_: wallet; credit history 或积分历史 when you mean the balances too (history is only the movements)

**AI 翻译按 token 计费**：
`aitranslate` 的整句翻译 / 上下文词义 / 整句+词义合并三个功能都按 provider 返回的实际 prompt/completion token 用量扣费（`Balance` 预检 + `Settle` 实扣，公式同「地道表达」），不再是固定 1 积分/次。默认都按 `[stripe.costs.default]` 一组权重计价；某个功能把 `[stripe.costs.<功能>]` 三个键都配齐时，才改用它单独定价。见 adr-014「默认 token 价格与按功能覆盖」（推翻 adr-009 Decision 4 翻译部分、adr-012 Decision 1）。 只要真实调用了模型（拿到了 token 用量）就扣费，结果不可用也扣；模型报错、拿不到用量时不扣。见 adr-094。

**站点适配器（SiteAdapter）**：
把「某个网站与默认行为的差异」（正文选择器、最小文本长度阈值、哪个匹配节点才是正文、页面是否在支持范围内、点击监听绑定方式、内容易变程度等）收在一处的对象。默认适配器逐字段等于历史行为。见 adr-010、adr-011。
_Avoid_: site config、网站配置

**平台信号（platform signal）**：
**仅 enx-chrome**：说明这页由某个 CMS 或文档生成器产出的页面特征：`meta[name="generator"]` 的内容包含该平台的名字（不分大小写的子串），或者一个只有该平台才放的元素（例如 Sphinx 的 `documentation_options.js` 脚本）。只重复一个通用正文 selector 的东西不算平台信号。见 adr-072 决定 2。
_Avoid_: 用「平台信号」指站点适配器按域名的匹配

**平台级 selector（platform selector）**：
**仅 enx-chrome**：一条平台规则里的正文 selector，只在该平台的平台信号出现时才试，位置在站点适配器之后、内置 selector 之前；有 `contentSelector` 的适配器不走这一层。沿用宽泛内置 selector 的规则（长度阈值、去嵌套、取最长）。命中时 `LookupArea.platform` 记下规则名（如 `sphinx`）。代码：`src/lib/platformSelectors.ts`。见 adr-072 决定 2。
_Avoid_: 内置 selector（不看信号、对所有站点都试的那一层）

**内容易变程度（contentVolatility）**：
站点适配器的一个字段，取 `static` / `spa` / `streaming`，描述正文在学习模式开启后会不会被替换，决定单词高亮要挂哪些 observer 来在 DOM 变化后重建。见 adr-011 F 节。

**安装态（extension presence）**：
就当前这个页面而言，这个浏览器是否装了 Catglish，以及 Catglish 是否已登录。页面只展示它。点击查词仍只发生在学习模式里。见 adr-033。
_Avoid_: enx:ping（那是 enx-ui Reader 的消息通道，见 adr-019）

**RSSX 阅读区（RSSX reading pane）**：
RSSX Reader 右侧当前打开的那一篇 Article。在 RSSX 上，学习模式的作用范围是这一篇的正文，不是订阅列表，也不是文章列表。见 adr-033。
_Avoid_: RSSX 首页、整页

### 收藏与用户反馈（跨组件）

**收藏（saved page）**：
用户主动收藏的一个页面：URL（规范化：去掉 fragment、凭据与跟踪参数）+ 标题，**仅本人可见**，永久保存直到本人删除或账号注销。**不含正文、不含译文**——这是版权与隐私边界，不是待补的功能。英文代码与 UI 用 saved（表 `saved_pages`，接口 `/api/saved-pages`）。**已落地入口**：扩展工具栏弹窗的「Save this page」。**尚未落地**：enx-ui Saved 页（adr-032 Decision 4）。iOS Phase 1：**不做**系统分享等移动端写入口（收窄 adr-032 Decision 4）；主路径是「桌面扩展收藏 → App 只读列表打开」，见 adr-032、adr-042。
_Avoid_: 已保存页面、保存文章（存的是地址不是文章）、稍后读 / read-later、书签 / bookmark（与浏览器书签混淆）、favorites（有「点赞」含义）

**用户反馈（feedback）**：
用户交给维护者的一条记录，用来发现和处理问题。关联用户账号，不自动过期，管理员处理后标记为已解决。分四种**反馈类型**：文字反馈、页面上报、正文选择、释义反馈。见 adr-076。
_Avoid_: issue（那是 GitHub issue）、工单 / ticket、bug report、意见

**文字反馈（text feedback）**：
用户在扩展弹窗或 enx-ui 里点「Send feedback」，写一段描述后发送的反馈，附带清洗后的页面地址和场景信息。见 adr-076。
_Avoid_: 留言、评论 / comment

**正文选择回传（shared article choice）**：
用户同意分享后，每次确认的正文选择作为一条反馈发给我们：页面地址、生成的 selector、自动识别当时的结果。默认关闭。见 adr-073、adr-076。
_Avoid_: 规则（它只是规则的候选）、上报

**页面上报（page report）**：
学习模式因**页面结构**处理失败（取不到正文、取不到词、处理报错等）后，用户在工具栏弹窗里点「Send report」确认，把**脱敏后的页面地址**交给管理员（强脱敏：只留 origin + path，疑似标识符的路径段替换为 `:redacted`），用来改进站点适配。是用户反馈的一种类型，不自动过期。与「收藏」是两回事：收藏属于用户、仅本人可见；上报交给维护者，用于修页面支持。见 adr-010 Decision 8、adr-076。
_Avoid_: bug report、issue、错误报告 / crash report（那是 Sentry）、释义反馈（那是另一类）

**释义反馈（definition feedback）**：
用户认为某次查词显示的释义有问题（释义不对、缺义项、释义语言不对），从查词浮层主动提交，附带词、释义来源、释义语言和当时显示的释义快照，不带原句，供管理员排查词典或 AI。是用户反馈的一种类型。见 adr-076 决定 9、adr-026。
_Avoid_: 页面上报、查词反馈（含糊）、word report

### 外观（跨组件）

**主题偏好（theme preference）**：
用户为 ENX 界面选的配色：浅色、暗色或跟随系统，默认跟随系统。网站和扩展在同一个浏览器里共用一个，只存在这个浏览器里。决定 enx-ui 全部页面和扩展自己的界面（弹窗、侧边栏、选项页、查词浮层）用哪种主题，不决定宿主网页上下划线的颜色（那看网页深浅）。见 adr-087、adr-086。
_Avoid_: 深色模式开关（它有三个值）、皮肤、theme（单说时分不清偏好和最终用的主题）

**界面语言（UI language）**：
ENX 界面自己的文字用哪种语言：英文或简体中文，英文是基准。管导航、按钮、提示、报错、页面正文和邮件；不管学习内容（词典释义、AI 的解释和翻译、地道表达的说明、示例文章）。公开页面的界面语言由网址决定；其它页面跟随访客最后看的公开页面的语言或最后一次语言切换，都没有时用部署的默认语言。见 adr-096、adr-106。
_Avoid_: 语言（单说时分不清界面语言和用户在学的语言）、locale、国际化、中文模式

### 界面功能（enx-ui）

**生词本（Word List）**：
一个用户查过的所有词（阅读中点词查词，或在 enx-ui `/lookup` 提交查词），含已标记认识的，每个词带查词次数与是否认识。词查一次就进生词本；enx-ui 的 `/words` 页展示它。
_Avoid_: 词汇表、vocabulary（Home 上的词汇量只是它的计数）、单词本、word book

**标记认识 vs 移出生词本（mark as known vs remove from Word List）**：
标记认识：词留在生词本里、算作已掌握，只是不再有单词高亮。移出生词本：这个词回到从没查过的状态，查词次数清零、不再计入词汇量，以后再查它会重新进来。已发生的阅读统计不回改。
_Avoid_: 删除单词（像是删了词典里的词）、忘记、ignore

**地道表达（idiomatic rephrasing）**：
输入一段中文 / 中英混杂 / 不地道的英文，返回地道的职场美式英语说法（面向跟美国同事发消息、邮件、协作沟通时的措辞优化），附 1–2 个不同语域的备选和中文学习注解。后端是 `aitranslate` 包内与英译中方向相反、按实际 token 计费的 `Rephraser` 能力。见 adr-012。
_Avoid_: 翻译、直译、提示词生成、prompt generation

**粘贴文本阅读器（Reader）**：
enx-ui 的一个页面（`/reader`）。用户粘贴一段英文纯文本、提交后 enx-ui 把它渲染成一个普通文章页；点词查词等阅读辅助**全部交给 enx-chrome**（跟在 InfoQ 上阅读一样），enx-ui 侧不实现查词。提交后 enx-ui 主动发消息让扩展在本标签页启用学习模式。提交的文本存为用户自己的 Reader 文档，保留 7 天。见 adr-019、adr-022。
_Avoid_: 文章导入、reader mode（浏览器自带阅读模式）、粘贴翻译、article import

**示例文章（sample article）**：
enx-ui 内置的唯一一篇英文短文，在 `/reader/sample` 以 Reader 的阅读态展示，不登录也能看。它不是任何用户的 Reader 文档，不保存、不过期。同一篇正文也嵌在首次使用引导 `/welcome` 页内，在那里不自动启用学习模式、由用户自己点图标启用；`/reader/sample` 也是本地开发验证扩展时的固定页面。见 adr-047 Decision 2、8。
_Avoid_: 演示文章、demo article、测试页（它面向真实用户）、sample text（那是旧的预填文本）

### 查词计量（跨组件）

**复习词表（review list）**：
生词本里查词次数大于 0、还没标记认识的词，每个词带查词次数。决定正文里哪些词有单词高亮。见 adr-069。
_Avoid_: 词表、生词表

**查词次数（query count）**：
某个用户一共查过某个词几次。决定这个词的复习档位，生词本按它排序。只在一次查词（扩展里的点击查词，或 enx-ui `/lookup` 的一次提交）拿到释义之后加一；已认识的词再被查一次时回到复习，次数照常累加、不清零。见 adr-059。
_Avoid_: 查询次数（含糊，可能指配额）、load count、复习次数

**复习（review）**：
enx-ui 复习页上的一组卡片：先出词，用户回想后看释义，按想起来的难易程度回答四档之一，下次什么时候再出这个词由复习状态决定。标记认识的词不在复习范围内。见 adr-097。
_Avoid_: 背单词、闪卡练习、review list（那是复习词表）

**每日复习上限（daily review limit）**：
免费档用户一个 UTC 日内能在复习页上回答多少张卡。付费档没有这个上限；阅读中的查词不算。见 adr-177。
_Avoid_: 复习次数（那是一个词复习过几次）、复习配额、每日查词配额（那管查词）

**复习状态（review state）**：
一个用户对一个词的记忆排期：多久后该再复习，以及复习过几次、遗忘过几次。复习页上的回答和阅读中的查词都会更新它。见 adr-097。
_Avoid_: 熟练度、复习档位（那是下划线颜色的等级）

**遗忘（lapse）**：
一个已标记认识的词又被查了一次，说明用户以为会了，其实没记住。见 adr-097。
_Avoid_: 回退、重新学习

**原句复习（original-sentence review）**：
复习时把词放在用户当初查它的那一句原文里显示。只在用户打开账号开关后、在没有被排除的站点上保存句子；复习卡只对付费档用户显示句子（adr-177）。见 adr-097。
_Avoid_: 例句（例句指词典给的句子）、钉住的句子（见 adr-175）

**保留的句子（kept sentence）**：
原句复习里用户主动保留的一句，不会被同一个词后来查词时的新句子挤掉。见 adr-097。
_Avoid_: 钉住（见 adr-175）、收藏（那是收藏页面）

**忽略的词（ignored word）**：
用户不想再看到的词，只对这个用户隐藏：不画下划线、不在生词本默认视图里、不进复习，查词照样能查、照样计数。不是删除，删除词只有管理员能做。见 #1213。
_Avoid_: 删除、屏蔽、拉黑

**AI 候选释义（AI candidate definition）**：
AI 兜底给出、但没有写进 `words` 的释义（分数不够，或用户当天的写入次数用完）。所有有资格使用 AI 兜底的用户都能看到，不进生词本，等管理员审核：通过后成为 `words` 里经管理员审阅的 AI 释义（对所有用户可见），拒绝后再查这个词回答没有释义。见 adr-091。
_Avoid_: 待审核词、临时释义、低质量词

**查词事件（lookup event）**：
一次成功记下的查词本身：谁、什么时候、当时的时区。不含查的是哪个词、在哪个页面。只由记查词的那一步写（同时查词次数加一）；只读释义、预取、被每日查词配额拒绝的都不写。阅读统计里的查词数、活跃用户从它推导；明细只保留有限天数。见 adr-059、adr-079。
_Avoid_: 查词日志、查词记录（像是在记查了哪个词）

**查词来源（lookup source / `Source`）**：
一次服务端查词实际命中的位置或未获释义的原因：`local` 指服务端 `words` 表，`ecdict` 指本次从 ECDICT 取得，`miss` / `timeout` / `error` 分别指未收录、超时、失败。它不同于释义最初的来源（`Origin`：ECDICT 或 AI），也不同于扩展的本地词典缓存；`local` 不表示浏览器缓存。见 adr-040、#278。
_Avoid_: 本地来源（未说明是服务端还是浏览器）、用 Source 指释义最初的来源

**本地词典缓存（local dictionary cache）**：
扩展在浏览器本地（IndexedDB）留的一份查过的词的词典释义（词、音标、中文释义），所有网站共用，过期后重新从服务端取。只含词典本身，对所有用户都一样；查词次数、是否认识等用户状态不在里面。命中它的点击查词照样算一次查词（计配额、写查词事件、加查词次数）。除点击查词外，打开页面时的预取也会写它。见 adr-061、adr-079。
_Avoid_: 单词缓存（含糊，可能指用户状态）、word cache（是 content script 里另一个内存结构）、离线词典

**真人发音录音（human pronunciation recording）**：
真人朗读特定英语词形的录音，具有来源、作者、许可证及可用的口音和读音证据。见 [adr-168](docs/architecture/adr-168-default-pronunciation-recordings.md)。

**本地发音缓存（local pronunciation cache）**：
浏览器中供再次播放使用的已取得发音录音及其归属信息的有界副本，区别于保存释义的本地词典缓存。见 [adr-168](docs/architecture/adr-168-default-pronunciation-recordings.md)。

**预取（definition prefetch）**：
**仅 enx-chrome**：打开页面、画完单词高亮后，把正文里有单词高亮、本地词典缓存里没有可用释义的词一次取回，写进本地词典缓存，好让之后点它们时立刻出释义。不算查词：不写查词事件、不加查词次数，失败也不提示；取的都是查过的词，不占每日查词配额。见 adr-079、adr-080。
_Avoid_: 预加载（易误解为加载页面）、按页预取

**活跃用户（active user）**：
某个 UTC 日内至少有一条查词事件的用户（只被每日查词配额拒绝、没有一次成功查词的不算）。DAU / WAU / MAU 是截至某天（含当天）最近 1 / 7 / 30 个 UTC 日内的去重活跃用户数。只登录、只打开弹窗、只读文章不查词的不算。见 adr-058、adr-059。
_Avoid_: 在线用户、登录用户（`last_login_time` 不是活跃口径）

### 用户漏斗（enx-api / enx-ui）

**漏斗（funnel）**：
一串从注册到首次付费的步骤，每一步数出一个注册周里走到过它的人数，用来看新用户在哪一步流失最多。每一步单独判定，不要求走过前面的步骤。管理员账号和已注销的账号不计。
_Avoid_: 转化率报表、留存表（留存只是其中几步）

**注册周（sign-up cohort）**：
在同一个 UTC 周（周一起）内注册的用户。
_Avoid_: 同期群、批次、cohort week（单说时指人还是指日期不清）

**查词日（lookup day）**：
某个用户至少有一次成功查词的一个本地日期；只被每日查词配额拒绝的那天不算。按用户本地日期算，与按 UTC 日算的活跃用户不同。
_Avoid_: 活跃日、登录日

### 收款（enx-api / enx-ui）

**收款渠道（payment channel）**：
用户付钱的通道：Stripe、支付宝、微信支付。每个部署用配置开关决定启用哪些渠道，海外版是 Stripe，国内版是支付宝和微信支付。见 adr-104。
_Avoid_: 支付方式（那是渠道内的形态，如扫码、手机网站支付）、provider（与 AI provider 混淆）

**充值订单（top-up order）**：
国内版收款渠道上的一次积分购买：本地先建、键是发给渠道的商户订单号，状态从 `pending` 到 `paid` 只转换一次，转换时发放充值积分。海外版的充值走 Stripe Checkout，没有充值订单。见 adr-104。
_Avoid_: 支付记录、交易（单说时不清楚指本地订单还是渠道侧交易）

### Subscription acceptance (enx-api)

**Accepted subscription**:
A Stripe subscription ENX has accepted for a local user identity. At most one is current and live for that user; a formerly accepted subscription remains part of the billing history after a normal replacement. See ADR-067.
_Avoid_: winning subscription, primary subscription

**Subscription conflict**:
A different live Stripe subscription rejected because it competes with a user's accepted live subscription. It still belongs to that user, grants no credits, and stays rejected after manual resolution; an unresolved conflict prevents account deletion and new subscription checkout. A resolved conflict that remains billable still blocks a new checkout; resolution does not mean Stripe billing has stopped. See ADR-067.
_Avoid_: duplicate payment, failed webhook, orphan subscription (these do not define the classification)

**Stripe webhook delivery**:
One receipt of a Stripe event by ENX, including repeated receipts of the same event. The complete receipt history is retained as financial evidence after account deletion. See ADR-067.
_Avoid_: event (a distinct event can be delivered more than once)

**Stripe webhook event**:
A distinct Stripe notification ENX has durably received and tracks through processing. Repeated deliveries refer to the same event; missing subscription attribution can be temporary rather than a subscription conflict. See ADR-067.
_Avoid_: subscription (one subscription produces many events), payment (not every event describes a payment)

**Subscription tier (订阅档位)**:
A set of service entitlements ENX offers, such as Pro, Pro+ or Max. Paying for the same tier monthly or annually changes its billing interval, not the tier.
_Avoid_: price (what a tier costs), plan (ambiguous between tier and price)

**Plan change (改档)**:
Moving a continuing subscription from one subscription tier to another, keeping the same subscription. The customer makes it in Stripe's Customer Portal; ENX only reacts to what Stripe reports. An upgrade takes effect once its prorated charge is paid; a downgrade takes effect at the next billing period. See ADR-067.
_Avoid_: repurchase (a new subscription after the previous one ended), plan-change operation (ENX keeps no such record)

**Upgrade top-up credits (升档补差积分)**:
The subscription credits added once when a paid upgrade takes effect: the difference between the two tiers' per-period credits, scaled by the share of the billing period still left. Balance and credit expiry are otherwise unchanged. See ADR-067.
_Avoid_: top-up (a one-time credit purchase), full-period grant (only a new billing period grants that)

### 邀请（enx-api / enx-ui）

**邀请人 / 被邀请人（referrer / invitee）**：
邀请人是分享自己邀请链接的用户；被邀请人是通过邀请链接注册、并认领了邀请码的新用户。一个被邀请人只属于一个邀请人。见 adr-051。
_Avoid_: 推荐人、上线 / 下线、inviter

**认领（claim）**：
被邀请人注册之后，由 enx-ui 把邀请码提交给 enx-api，建立邀请关系、发被邀请人奖励。只在注册后的认领窗口内有效，每个账号一生一次。注册时并不带邀请码。见 adr-051。
_Avoid_: 绑定、兑换（像是兑换码）

**冷静期 / 作废（cooling-off / forfeited）**：
The cooling-off period is the wait between the invitee’s first payment and the referrer’s reward. An unpaid reward is forfeited if the payment is refunded or disputed, or the referrer’s local user identity has been deleted. Forfeiture is a reward state: the reward is not paid. It differs from clawback of credits already granted. See adr-051 and adr-062.
_Avoid_: 扣回、clawback（那是 adr-049 对已发放积分的操作）

### 移动端（enx-ios，Phase 1）

**原生阅读视图（native reader view）**：
iOS App 在 WKWebView 打开目标页之后，由用户点击按钮触发本机只读抽正文，再用 **UIKit `UITextView` + TextKit 2**（经 `UIViewRepresentable` 嵌在 SwiftUI 里）展示正文的界面。高亮与**点击查词**在原生层完成，不在 WebView 内完成；不以本地 WebView 渲染抽出的正文。与桌面扩展的「学习模式」不是同一概念；也不等同于 Safari 等系统 Reader View 产品。见 adr-042 Decision 11。
_Avoid_: 学习模式（那是 enx-chrome 术语）、阅读模式（口语；指的就是本词条，文档里不用）、reader mode、查词浮层（那是扩展组件）、点词翻译（应说点击查词）

### 项目文档（仓库）

**模块文档（module doc）**：
`docs/modules/` 下描述一个**模块**今天行为的文档：做什么、代码在哪、哪些测试钉住它，每条规则链接拥有它的 ADR。只描述，不做决定；与代码不一致时以代码为准。见 adr-142。
_Avoid_: 设计文档（`docs/*_DESIGN.md` 那种写完不再更新的）、规格、current-state doc（旧称，指的就是本词条）

**模块（module）**：
一个用户看得见的能力，有自己的入口和代码区域，有大约 5 份以上 ADR 或跨不止一个子项目；一个**模块文档**只描述一个模块。横切维度（如**解释语言**）只在一条术语装不下时才单独成文。见 adr-142。
_Avoid_: 子项目（enx-api / enx-ui / enx-chrome 是子项目，不是模块）、Go 包


### 首次使用引导（enx-ui）

**首次引导结果（onboarding outcome）**：账号的首次使用引导状态，区分未设置、已跳过与已完成。见 adr-157。

**Welcome 落点（Welcome landing）**：Welcome 根据账号引导结果和查词记录确定的当前引导或设置完成状态。见 adr-163。

**Home 引导清单关闭（Home onboarding checklist dismissal）**：用户按账号持久化的关闭 Home 引导清单的选择。见 adr-157。
