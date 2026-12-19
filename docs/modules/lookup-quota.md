# Lookup quota and lookup limits: current behaviour

How enx-api counts and limits word lookups, and what enx-chrome and enx-ui show when a limit refuses, as the code on `main` does it today. This is a **module doc** ([what goes in one](../agents/domain.md#module-docs)): it says what the code does, not why or how it got here. It covers what counts as a lookup and how it is recorded, the daily lookup quota and its two tiers, which reads are free, the anonymous lookup limits, and the per-user request rate limit. The definitions are the glossary entries in `GLOSSARY.md` section 用量与防护 (每日查词配额, 付费档, 请求限流, 匿名查词, 设备标识); the reasons and the history are in the ADRs listed in the rules table. The code is the final authority; where this doc and the code disagree, the doc is the bug. A PR that changes a rule described here updates this doc in the same PR.

Who may use AI, and what AI calls cost, is not here: see [credits-and-ai-access.md](credits-and-ai-access.md). How a word's definition is resolved is in [word-lookup.md](word-lookup.md). The language of an anonymous lookup's answer is in [explanation-language.md](explanation-language.md).

## 1. What it does for the user

- Every signed-in user has a **daily lookup quota** per UTC day. Clicking a word to look it up costs 1. The first click on a word the user has never looked up costs 2: 1 for reading its definition and 1 for recording the click. Reading the definition of a word the user has already looked up (known words included) costs nothing, so prefetching the page's highlighted words does not use the quota.
- There are two tiers. A user is on the **paid tier** with an active accepted subscription, a top-up credit balance above 0 or an unexpired beta credit balance above 0, and on the **free tier** otherwise. Production defaults are 2000 a day for the free tier and 20000 for the paid tier.
- When the quota is used up, a lookup is refused with HTTP 429 and the code `lookup_quota_exceeded`. A confirmed free user is also offered an upgrade; a paid user is told to contact support; a user whose tier could not be read gets a neutral message with no upgrade.
- Separately, every signed-in request passes a **request rate limit** that stops scripts and never meets a person reading. A refused request gets 429 with `Retry-After` and the code `too_many_requests`. It is not the daily quota and clients show it differently.
- A reader with no account can look up words (dictionary definitions only) within two daily limits, one per device and one per IP, plus a request rate per IP. Nothing is recorded per user.
- The signed-out pricing page shows the free tier's daily limit, read from the server.

## 2. Main flows

**Recording a click-to-lookup (signed in).** The extension sends `POST /api/me/word-lookups` once per click, whether the definition came from the server or from its local cache. `WordLookups.Record` checks the word id exists (unknown: 404, not charged), charges 1 to the quota, asks the review system to raise the user's query count and schedule the word, and writes one lookup event: who, when (UTC) and the caller's UTC offset from `X-Enx-Tz-Offset`, never the word or the page. An over-quota click is 429 with no count and no event. A count that fails after the charge leaves the charge standing and writes no event; a failed event write is only logged. The request is not idempotent and has no retry policy of its own: only a gateway 503 is replayed (after 500 ms and again after 1500 ms); a network failure or any other HTTP error is not, so a lost one leaves the count one short. It is the only writer of lookup events and query counts.

**Reading definitions in a batch (signed in).** `QUERY /api/dictionary/entries` (and its `POST …/query` fallback) normalizes and de-duplicates the words, asks which of them the user has already looked up (a positive query count, deleted words excluded, matched without case) and charges the quota for the rest only, all or nothing, before resolving any. A batch whose words are all looked up skips the quota, so it still answers when the day's quota is used up. If the looked-up words cannot be read, the whole batch is charged. Over-quota is 429 and nothing is resolved. No lookup event and no query count come from a read.

**The legacy reads.** `GET /api/translate?word=` and `GET /api/word/:word` charge 1 for the one word before resolving it and write no event; they still return the query count and known flag without raising them. They answer Chinese only and refuse before the quota when the user's preference is not `zh-Hans`.

**Charging the quota.** `QuotaMeter.Charge` takes the UTC day, finds the user's ceiling by tier and asks the counter to add `n` to the day's used count only if the total stays within the ceiling; otherwise it adds `n` to the day's rejected count and refuses. The decision and the write are one atomic statement, so concurrent charges never pass the ceiling. When the counter cannot be written the charge is allowed and a warning is logged (fail open). When the tier cannot be read the paid ceiling applies, so a database blip never turns a paying user into a 429.

**Deciding the tier.** `QuotaTierOf` reads the subscription first; an active accepted subscription is paid and the top-up balance is not read. Otherwise a top-up balance above 0 is paid; otherwise an effective beta balance above 0 (0 once the beta pool has expired, before any sweep) is paid, whatever the top-up holds. 0 or less on both (the top-up can be negative) is free. The trial credit pool does not count. A failed read is `TierUnknown`.

**Refusing a signed-in lookup.** The three charging handlers answer through `RespondQuotaExceeded`: status 429, `success: false`, the code `lookup_quota_exceeded` and a message by tier; `upgrade: true` only for a confirmed free user.

**Request rate limit.** `middleware.RateLimit` sits on the `/api` group right after the sign-in check. It takes one token from the caller's own bucket (keyed on the local user id): the bucket holds `burst` tokens and refills `requests-per-second` a second. A refused request takes no token, never reaches the handler (so no quota, no count, no event), is counted per route template in metrics, is marked `rate_limited=true` on its request-log line, and gets `Retry-After` in whole seconds, at least 1. A request with no user id passes. A rate of 0 switches the limit off.

**Anonymous lookup.** `POST /api/anonymous/dictionary/entry` sits outside the `/api` group. `AnonymousLookups.Lookup` checks in order: the on/off switch, the device id (a plain UUID in `X-Enx-Device-Id`), the word (at most 64 characters, one word), the IP request rate, the IP's daily count, then the device's daily count. Only a lookup that passes every check adds to the daily counts, so a device past its limit cannot use up a shared IP's allowance. It then resolves the word as no user in the request's explanation language (see [explanation-language.md](explanation-language.md); a request counts once whatever its language), and never offers AI. A failed device store is logged and the lookup is served; the IP layers are the defence. The client IP comes from the header named in `anonymous-lookup.client-ip-header`, or the connection's address when that is empty; a missing or non-IP value falls into one shared bucket whose limits still apply. An IPv4 address is its own key and an IPv6 address is keyed by its /64 prefix.

**What each client shows.** Clients tell the 429s apart by `code`, not by status.

- enx-chrome, signed in: a lookup 429 with `lookup_quota_exceeded` (or with no code, from an older server) shows the server's message, or "Daily dictionary lookup limit reached." when it came with none. When the answer says `upgrade: true`, the word popover and the side-panel card show "You've used up today's free lookups" with an Upgrade link to billing. `too_many_requests` is not treated as a quota refusal and offers no upgrade; background callers (stats upload, review list) wait for `Retry-After` before trying again.
- enx-chrome, anonymous: `anonymous_lookup_limit_exceeded` shows the server's message (a fallback text when it has none) as the popover's notice; a 403 (switched off) shows the signed-out prompt; any other failure shows the server's `message` when the body has one, and a generic error only when it has none. `too_many_requests` from the IP rate is a failure with its message.
- enx-ui Word Lookup (`/lookup`): shows the server's message. The global edition adds a plans link when the code is `lookup_quota_exceeded` and `upgrade` is true. The China edition shows the message alone.

## 3. Data and state

| What | Where | Notes |
| --- | --- | --- |
| Quota counter | table `dictionary_quota_usage`, one row per user and UTC day | `used` (charged) and `rejected` (refused) counts. Separate from lookup events. Rows older than the lookup-event retention are deleted by the hourly stats job. Deleted with the account. |
| Lookup events | table `lookup_events` | User, time, UTC offset, outcome. Only `allowed` is written: an over-quota lookup writes none. Kept `stats.lookup-events.retention-days` days (default 90, allowed 31–100), after finished days are rolled up into the daily active-user table. Deleted with the account. |
| Query count and known flag | the review system's per-user word rows | Raised only by `POST /api/me/word-lookups`; its "looked up" test is what makes a read free. |
| Anonymous device usage | table `anonymous_device_usage`, one row per device hash and UTC day | Only the SHA-256 of the device id is stored. Finished days are rolled up into `anonymous_lookups_daily` (devices, lookups) and the device rows deleted. |
| Anonymous IP counts | process memory (`MemoryIPDailyCounter`) | Only the current UTC day; a restart clears them. IPs never reach disk or logs. |
| Request-rate buckets | process memory, one per user (signed in) or per IP key (anonymous) | A restart gives everyone a full bucket. Idle buckets are pruned. The anonymous limiter is a separate instance with the same configured rate and burst. |

| Config key | Default | Meaning |
| --- | --- | --- |
| `stripe.quota.dictionary-lookup-daily-free` | 2000 | Free-tier daily ceiling; must be positive. |
| `stripe.quota.dictionary-lookup-daily-subscribed` | 20000 | Paid-tier daily ceiling (the key name predates the tier's current definition); must be positive. |
| `rate-limit.requests-per-second`, `rate-limit.burst` | 5, 60 | Request rate limit; 0 requests per second switches it off and the burst is not checked; above 0, the burst must be positive. |
| `anonymous-lookup.enabled` | true | Off: every anonymous lookup is refused with 403 `anonymous_lookup_disabled`. |
| `anonymous-lookup.device-daily-limit`, `anonymous-lookup.ip-daily-limit` | 100, 1000 | Served anonymous lookups per UTC day; both must be positive. |
| `anonymous-lookup.client-ip-header` | empty | Header holding the client IP; empty uses the connection's address. |

Error responses:

| Refusal | Status | `code` | Extra |
| --- | --- | --- | --- |
| Daily lookup quota used up | 429 | `lookup_quota_exceeded` | `upgrade: true` for a confirmed free user only. No `Retry-After`. |
| Request rate limit (signed in or anonymous IP rate) | 429 | `too_many_requests` | `Retry-After`. |
| Anonymous daily limit (IP or device) | 429 | `anonymous_lookup_limit_exceeded` | `Retry-After` is the seconds to the next UTC midnight. |
| Anonymous lookup switched off | 403 | `anonymous_lookup_disabled` | |
| Bad device id or word (anonymous) | 400 | none | |
| Unsupported `explanationLanguage` (anonymous) | 400 | `invalid_value` | Answered before any count is taken. |

## 4. Rules

| Rule | ADR | Code |
| --- | --- | --- |
| One click-to-lookup is one charge, one query count and one lookup event, written in that order by `POST /api/me/word-lookups`, which is the only writer of events and counts; a word that does not exist is 404 and not charged | [ADR-059](../architecture/adr-059-lookup-event-log-and-get-post-split.md) (Decisions 1, 3), [ADR-079](../architecture/adr-079-batch-definitions-prefetch-and-separate-quota-counter.md) (Decisions 1, 6) | `Record` in `enx-api/dictionary/word_lookup.go`, `Record` in `enx-api/handlers/word_lookup.go` |
| An over-quota lookup is refused with no count and no event; lookup events hold the outcome `allowed` only | ADR-079 (Decision 6) | `OutcomeAllowed` in `enx-api/dictionary/lookup.go`, `Record` in `enx-api/dictionary/word_lookup.go` |
| A lookup event holds user, time and the caller's UTC offset, never the word or the page | ADR-059 (Decision 1) | `LookupEvent` in `enx-api/dictionary/lookup.go` |
| Lookup events are kept `stats.lookup-events.retention-days` days (31–100, default 90) and rolled up before they expire | ADR-059 (Decision 4), [ADR-058](../architecture/adr-058-active-users-definition-and-metrics.md) | `runStatsJobs` in `enx-api/enx-api.go`, `MinLookupEventRetentionDays` in `enx-api/config/config.go` |
| The daily lookup quota is counted per user and UTC day in its own table, not derived from lookup events | ADR-079 (Decision 5), [ADR-029](../architecture/adr-029-lookup-quota-tiered-limits-and-count-gate-split.md) | `QuotaMeter` in `enx-api/dictionary/lookup.go`, `Charge` in `enx-api/dictionary/adapters/quota_usage.go` |
| A charge of `n` is all or nothing and atomic; a refused charge adds `n` to the day's rejected count | ADR-079 (Decision 5), ADR-029 (D) | `Charge` in `enx-api/dictionary/adapters/quota_usage.go` |
| A counter that cannot be written allows the charge (fail open) | ADR-018 (Decision 5), ADR-029 (G) | `Charge` in `enx-api/dictionary/lookup.go` |
| Callers charge before they resolve; `ErrQuotaExceeded` is the only error that refuses | [ADR-018](../architecture/adr-018-dictionary-lookup-single-metered-seam.md), ADR-079 (Decision 5) | `Meter` in `enx-api/dictionary/resolve.go`, `Lookup` in `enx-api/dictionary/entries.go` |
| There are two tiers with a positive ceiling each; paid is an active accepted subscription, a top-up balance above 0 or an effective beta balance above 0, judged on the current state; the trial pool does not count | [ADR-143](../architecture/adr-143-paid-quota-tier-includes-beta-pool.md) (Decisions 1, 2, 3) | `QuotaTierOf` in `enx-api/dictionary/quota_tier.go`, `limit` in `enx-api/dictionary/lookup.go`, `validate` checks in `enx-api/config/config.go` |
| A tier that cannot be read gets the paid ceiling | ADR-149 | `limit` in `enx-api/dictionary/lookup.go` |
| The quota 429 carries `lookup_quota_exceeded`; `upgrade: true` goes to a confirmed free user only; the paid message does not mention a subscription; an unknown tier gets a neutral message | [ADR-029](../architecture/adr-029-lookup-quota-tiered-limits-and-count-gate-split.md) (Decision 5); #1955 changes it to ADR-149, [ADR-060](../architecture/adr-060-per-user-request-rate-limit.md) (Decision 4) | `RespondQuotaExceeded` in `enx-api/dictionary/httpapi/respond.go` |
| In a batch read, words the user has already looked up (query count above 0, known words included, matched without case) are free; the others cost 1 each; an all-looked-up batch never calls the meter; an unreadable looked-up set charges the whole batch | [ADR-080](../architecture/adr-080-looked-up-word-definition-reads-are-free.md) (Decisions 1, 2) | `Lookup` in `enx-api/dictionary/entries.go`, `enx-api/dictionary/adapters/looked_up_words.go` |
| The legacy word reads charge 1 and write no event | ADR-079 (Decision 7) | `translateWord` in `enx-api/translate/service.go` |
| The signed-out pricing page reads the free ceiling from the server | ADR-029, ADR-080 (Consequences) | `FreeDailyLookupLimit` in `enx-api/dictionary/httpapi/free_daily_lookup_limit.go`, `loadFreeDailyLookupLimit` in `enx-ui/src/lib/freeDailyLookupLimit.ts` |
| Every signed-in `/api` route shares one request rate limit, per user, not by plan; a refused request takes no token and never reaches the handler; the answer is 429, `Retry-After` and `too_many_requests` | ADR-060 (Decisions 1–4) | `RateLimit` in `enx-api/middleware/ratelimit.go`, `Allow` in `enx-api/ratelimit/limiter.go`, `enx-api/server/router.go` |
| A request rate of 0 switches the limit off; buckets live in memory and idle ones are pruned | ADR-060 (Decisions 3, 5) | `Allow` and `prune` in `enx-api/ratelimit/limiter.go` |
| Refused requests are counted per route template and marked `rate_limited` on the request-log line | ADR-060 (Decision 6) | `RateLimitedKey` in `enx-api/middleware/ratelimit.go`, `enx-api/middleware/request_log.go` |
| Clients tell 429s apart by `code`; a 429 with no code still means the daily quota | ADR-060 (Decision 4) | `enx-chrome/src/lib/rateLimit.ts`, `mapApiRequestFailure` in `enx-chrome/src/lib/apiRequestFailure.ts`, `offersPlans` in `enx-ui/src/lib/lookupAnswer.ts` |
| Background callers wait for `Retry-After` before retrying a `too_many_requests`; the recording POST is replayed only on a gateway 503 (after 500 ms and again after 1500 ms), never on a network failure or other HTTP error. The client replays that 503 although ADR-059 (Decision 3) and ADR-060 (Decision 4) say the POST is not retried, `too_many_requests` included | ADR-060 (Decision 4) for the `Retry-After` clause | `enx-chrome/src/background/statsReporter.ts`, `enx-chrome/src/lib/reviewList.ts`, `enx-chrome/src/lib/apiRequestRetry.ts` |
| Anonymous lookup returns a dictionary definition only, resolved as no user, never an AI offer, and writes nothing per user | [ADR-095](../architecture/adr-095-anonymous-lookup.md) (Decisions 1, 7) | `Lookup` in `enx-api/dictionary/anonymous.go`, `Entry` in `enx-api/dictionary/httpapi/anonymous.go` |
| Anonymous lookup has a per-device and a per-IP daily limit (both positive, per UTC day), a per-IP request rate, and an on/off switch; the checks run in the order switch, request, IP rate, IP daily, device daily; only a served lookup counts | ADR-095 (Decision 5) | `Lookup` in `enx-api/dictionary/anonymous.go`, `AnonymousLimits` in `enx-api/dictionary/anonymous.go`, `AnonymousLookup` in `enx-api/config/config.go` |
| The device id is a random UUID in `X-Enx-Device-Id`; the server stores only its SHA-256 | [ADR-127](../architecture/adr-127-device-id.md) (Decisions 1, 3) | `hashDeviceID` in `enx-api/dictionary/anonymous.go`, `Take` in `enx-api/dictionary/adapters/anonymous_device_usage.go`, `DeviceIDHeader` in `enx-api/dictionary/httpapi/anonymous.go` |
| Device usage rows are rolled up per finished UTC day and deleted; IP counts stay in memory only | ADR-095 (Decisions 5, 8), ADR-127 (Decision 3) | `Rollup` in `enx-api/dictionary/adapters/anonymous_device_usage.go`, `MemoryIPDailyCounter` in `enx-api/dictionary/anonymous.go` |
| A device store failure serves the lookup; a device refusal gives back the IP's reservation | ADR-095 (Decision 5) | `Lookup` in `enx-api/dictionary/anonymous.go` |
| The client IP comes from a configured header or the connection; a missing one shares one bucket whose limits still apply; IPv6 counts by /64 | ADR-095 (Decision 6) | `ClientKey` in `enx-api/dictionary/anonymous.go`, `clientIP` in `enx-api/dictionary/httpapi/anonymous.go` |
| An anonymous refusal is 429 with `Retry-After`: the rate layer answers `too_many_requests`, the daily layers `anonymous_lookup_limit_exceeded` with a message pointing to sign-in; a switched-off lookup is 403 | ADR-095 (Decisions 5, 6) | `respondAnonymousRefused` in `enx-api/dictionary/httpapi/anonymous.go`, `lookUpAnonymously` in `enx-chrome/src/lib/anonymousLookup.ts` |
| Anonymous lookups are not active users and do not touch the quota; they are counted only by the allowed and refused metrics and the daily rollup | ADR-095 (Decision 8) | `ObserveAnonymousLookupAllowed` in `enx-api/dictionary/anonymous.go`, `anonymous_lookups_daily` in `enx-api/dictionary/adapters/anonymous_device_usage.go` |
| An active user on a UTC day is one with at least one lookup event that day | ADR-058 (Decision 1), ADR-059 (Decision 2) | `ActiveUsers` in `enx-api/userstats/service.go` |
| Only the three charging callers use the meter; every other read and the AI calls never touch it | ADR-079 (Decision 5) | `NewQuotaMeter` in `enx-api/server/router.go` |

## 5. Code map and tests

| Part | Code | Tests |
| --- | --- | --- |
| Quota meter, tiers | `enx-api/dictionary/lookup.go`, `enx-api/dictionary/quota_tier.go` | `enx-api/dictionary/lookup_test.go` (`TestQuotaMeterPicksTheLimitByTier`, `TestQuotaMeterFailsOpenWhenTheStoreFails`), `enx-api/dictionary/quota_tier_test.go` (`TestQuotaTierOf`) |
| Quota counter | `enx-api/dictionary/adapters/quota_usage.go` | `enx-api/dictionary/adapters/quota_usage_test.go` (`TestQuotaMeterSimultaneousChargesNeverPassTheLimit`, `TestQuotaUsageDeleteOutsideRetentionKeepsTheWindow`) |
| Recording a lookup | `enx-api/dictionary/word_lookup.go`, `enx-api/handlers/word_lookup.go` | `enx-api/dictionary/word_lookup_test.go` (`TestWordLookupOverQuotaLeavesTheCountAndWritesNoEvent`, `TestWordLookupFailsOpenWhenTheMeterErrors`), `enx-api/handlers/word_lookup_test.go` (`TestWordLookupOverQuotaIs429WithoutACountOrAnEvent`) |
| Batch reads and free reads | `enx-api/dictionary/entries.go`, `enx-api/dictionary/httpapi/entries.go`, `enx-api/dictionary/adapters/looked_up_words.go` | `enx-api/dictionary/entries_test.go` (`TestEntriesLookedUpWordsAreFreeEvenOverQuota`, `TestEntriesLookedUpWordsReadErrorChargesTheWholeBatch`), `enx-api/dictionary/httpapi/entries_test.go` (`TestEntriesOverQuotaAnswersTheLookupQuota429`), `enx-api/dictionary/adapters/looked_up_words_test.go` |
| Legacy reads | `enx-api/translate/service.go` | `enx-api/translate/service_quota_test.go` (`TestTranslateWordChargesOneAndAnswers429AtTheLimitWithoutEvents`, `TestTranslateSentenceIsNotCharged`) |
| Quota 429 | `enx-api/dictionary/httpapi/respond.go`, `enx-api/dictionary/httpapi/free_daily_lookup_limit.go` | `enx-api/dictionary/httpapi/entries_test.go` (`TestQuotaRefusalByTopupBalance`, `TestQuotaRefusalWithAnUnknownTierDoesNotUpsell`), `enx-api/server/router_test.go` |
| Request rate limit | `enx-api/middleware/ratelimit.go`, `enx-api/ratelimit/limiter.go` | `enx-api/middleware/ratelimit_test.go` (`TestRateLimitAnswers429WithRetryAfterAndItsOwnCode`, `TestRateLimitedRequestIsMarkedOnTheRequestLogLine`), `enx-api/ratelimit/limiter_test.go` (`TestARefusedRequestDoesNotUseAToken`, `TestZeroRateMeansNoLimit`) |
| Anonymous lookup | `enx-api/dictionary/anonymous.go`, `enx-api/dictionary/httpapi/anonymous.go` | `enx-api/dictionary/anonymous_test.go` (`TestAnonymousLookupDeviceRefusalDoesNotCountAgainstTheIP`, `TestAnonymousLookupIPv6AddressesInOne64ShareTheCountAndTheBucket`, `TestClientKey`), `enx-api/server/anonymous_lookup_e2e_test.go` |
| Anonymous device counter | `enx-api/dictionary/adapters/anonymous_device_usage.go` | `enx-api/dictionary/adapters/anonymous_device_usage_test.go` (`TestAnonymousDeviceUsageConcurrentTakesNeverPassTheLimit`), `enx-api/dictionary/adapters/anonymous_lookup_rollup_test.go` |
| Configuration | `enx-api/config/config.go` | `enx-api/config/config_test.go` |
| Wiring | `enx-api/server/router.go`, `enx-api/enx-api.go` | `enx-api/server/router_test.go` |
| Active users from events | `enx-api/userstats/service.go` | `enx-api/userstats/service_test.go` |
| enx-chrome: telling the 429s apart | `enx-chrome/src/lib/rateLimit.ts`, `enx-chrome/src/lib/apiRequestFailure.ts`, `enx-chrome/src/components/WordPopover.tsx`, `enx-chrome/src/sidepanel/SidePanel.tsx` | `enx-chrome/src/lib/__tests__/rateLimit.test.ts`, `enx-chrome/src/lib/__tests__/apiRequestFailure.test.ts` |
| enx-chrome: anonymous lookup | `enx-chrome/src/lib/anonymousLookup.ts` | `enx-chrome/src/lib/__tests__/anonymousLookup.test.ts` |
| enx-ui: Word Lookup and pricing | `enx-ui/src/lib/lookupAnswer.ts`, `enx-ui/src/lib/freeDailyLookupLimit.ts`, `enx-ui/src/app/(default)/(app)/lookup/page.tsx` | `enx-ui/src/lib/__tests__/lookupAnswer.test.ts`, `enx-ui/src/lib/__tests__/freeDailyLookupLimit.test.ts` |

## 6. Work in progress

- [#1777](https://github.com/wiloon/enx/issues/1777): module docs for the large modules (ADR-142).
