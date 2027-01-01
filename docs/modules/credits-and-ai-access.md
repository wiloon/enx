# Credits and AI access: current behaviour

How enx-api keeps a user's AI credits, who may use AI, what an AI call costs, and what enx-chrome shows when AI is refused, as the code on `main` does it today. This is a **module doc** ([what goes in one](../agents/domain.md#module-docs)): it says what the code does, not why or how it got here. It covers the three credit pools and the order they are spent in, the credit ledger and the credit history, the sign-up trial, referral credits, how AI calls are billed, the three gates that can refuse an AI call, and the credit line on the popup stats card. The reasons and the history are in the ADRs listed in the rules table. The code is the final authority; where this doc and the code disagree, the doc is the bug. A PR that changes a rule described here updates this doc in the same PR.

Not here: Stripe checkout, webhooks, refunds and the China payments (they appear below only where they grant or remove credits; see [ADR-049](../architecture/adr-049-admin-users-billing-and-stripe-refund-clawback.md) and [ADR-104](../architecture/adr-104-cn-edition-payments-alipay-wechat-topups.md)). The beta program is in [beta-program.md](beta-program.md) (rules in [ADR-123](../architecture/adr-123-beta-program-end-date-and-membership-history.md)); only the join credits are described here. The daily lookup quota is in [lookup-quota.md](lookup-quota.md). The language of an AI explanation is in [explanation-language.md](explanation-language.md).

## 1. What it does for the user

- Every account has **AI credits**, held in four pools: **trial credits** (granted once at sign-up, they expire), **beta credits** (a beta join grant that carries its own expiry), **subscription credits** (reset each paid period) and **top-up credits** (bought, or granted by an admin, a referral reward or a beta join without an expiry; they never expire). The server balance (`Ledger.Balance`, the 402 check) is the sum of the four, an expired pool counting as 0. The totals the web app shows include beta credits; the extension popup adds up all four pools.
- Each AI call costs credits, by the number of tokens the model used. Credits are taken from the trial first, then the beta pool, then the subscription, then the top-up.
- AI is used by three features: translating a sentence or a word in context, rephrasing to English, and the **AI word fallback** (an AI definition when the dictionary has none).
- A new account gets a **trial** once per trial identity. An eligible friend gets a **referral bonus** added to the trial after claiming an invite. The referrer can earn a **referral reward** after the friend's first payment.
- A user can read the credit **history**: every grant, charge, expiry and clawback, newest first, in enx-ui.
- When AI is refused the user sees why, by the status the server returns: not enough credit, a trial limit, too many AI lookups, or not allowed.
- When deployment policy enables the popup stats card, it shows one line about credits when there is something to say: the trial is about to expire, a subscriber is out of credits, or the balance is low. It links to the billing page.
- Not built yet: the daily free AI allowance ([ADR-125](../architecture/adr-125-daily-free-ai-allowance.md)) and the AI access status ([ADR-124](../architecture/adr-124-ai-access-status.md)). Nothing in the code counts a free daily allowance or reports a cooling-down state.

## 2. Main flows

**Spending credits.** `Ledger.Settle` runs in one transaction. It makes sure the account row exists, forfeits an expired trial and an expired beta pool (one `EXPIRE` row each, trial first), then does a single atomic `UPDATE` (`settleUpdate`). The cost is taken from the unexpired trial first, then from the unexpired beta pool, then from the subscription pool (never below 0), then from the top-up pool, which may go negative. The order is fixed, whichever of trial and beta expires first. A cost of 0 does nothing; a negative cost is an error.

**The trial write-off.** When any trial credit was drawn and the top-up pool is 0 or less, the part of the cost the trial, beta and subscription pools could not cover is **not** taken from the top-up: the top-up stays as it was and the unpaid rest is dropped. A user with a top-up above 0 pays the rest from it as usual.

**The SETTLE row.** After the update `Settle` writes one `SETTLE` ledger row for the feature. Its amount is the credits actually removed from the spendable total (stored as a negative number, so a write-off of a 5-credit call against 2 trial credits records -2, not -5), together with the balance and the total after.

**Pricing a call.** `TokenPricing.Cost` is `ceil((prompt tokens × weight-in + completion tokens × weight-out) / divisor)`, at least 1. A feature is **priced** when its divisor is above 0 and one weight is not 0. The default is weight-in 1, weight-out 3, divisor 3000; the `translate`, `rephrase` and `define-word` blocks under `[stripe.costs]` replace the whole default for their feature and must set all three keys, otherwise the feature is unpriced. An unpriced translate or rephrase answers 502, and the AI word fallback does not run.

**An AI call, in order** (translate: `billedCall`; rephrase: its own handler with the same steps):

1. no provider, or an unpriced feature: 502 `internal_error` (`aifailure.Internal`).
2. read the balance; a read error is 502 `internal_error`; **a balance below 1 is 402**. Translate says "Insufficient credit. Please add credit or subscribe."; rephrase says "Insufficient credits. Top up or subscribe to continue."
3. the trial gate (below); over a trial limit is 429 with `trial_limit_day` or `trial_limit_minute`.
4. the model call.
5. on success, price the tokens and `Settle`; a failed settle is only logged.
6. on failure, bill what was used: with no tokens nothing is charged (`ai_call_failed_unbilled`, unless the client cancelled); with tokens the call is settled anyway (`ai_call_billed_on_failure`).

**The AI word fallback** (`dictionary.defineWithAI`): AI configured and the word valid; then **`CanUseAI`** (`ErrNotEntitled`, 403 `not_entitled`); then the lookup differs by language. On the Chinese path: a dictionary re-check, then the AI candidate definitions (a candidate hit is answered without a charge). On the English path (`defineWithAIEnglish`): a re-check of Wiktionary and the English AI table, with no candidate lookup. Then `gateAICall`: the fallback's own per-user call limiter (`[ai-word]`, 429 `rate_limited`), the balance check (below 1 is 402 `insufficient_credit`) and the trial gate (429); then the model call, which keeps running if the client leaves, and the settle. Unpriced: 503 `ai_unavailable`; an upstream failure: 502.

**The three gates.** They are separate checks with separate answers:

- **`CanUseAI`** (`entitlement.Service.Status`): a subscriber is allowed without reading any balance; otherwise a top-up above 0 is allowed; otherwise an effective beta balance above 0 is allowed (not `TrialOnly`); otherwise an effective trial above 0 is allowed and marks the user **`TrialOnly`**. It decides whether AI definitions are shown in `words`, whether the AI word fallback runs, and whether the `AIWordFallback` and `SentenceSpanPairs` preferences can be edited. It does not look at the balance as a whole: **a subscriber whose spendable balance is below 1 passes `CanUseAI` and is then refused the model call with 402.**
- **The balance check** before a model call: balance (trial and beta that have not expired, plus subscription, plus top-up) below 1 is refused with 402. It runs before the trial limits, so a user with no credit never uses a trial slot.
- **The trial limits** (`ailimit.TrialGate`): only a `TrialOnly` user is limited, per minute and per UTC day, by an in-memory counter. A refused call is not counted. A subscriber, a user with a top-up above 0, and a user whose status could not be read are not limited (fail open). A restart clears the counters. A limit of 0 means no ceiling.

**Granting the trial.** At account creation `TrialGrant.NewUser` grants the trial once per account and once per trial identity. The grant record and ledger write commit together. The grant requires a trial identity and a positive amount. A later verified WeChat claim can fill a missing association and qualify the account for a missed trial when it claims an invite. Deletion keeps the selected grant record unless an admin explicitly resets it.

**Expiring the trial and beta pools.** An expired trial or beta pool counts as 0 everywhere. The next ledger write (`LedgerWrite`) forfeits each with its own `EXPIRE` row (feature `trial` or `beta`, trial first); each row's `total_balance_after` is the previous total minus that pool's forfeit. The `ExpireTrials` sweep (started from `enx-api.go`) does the same for accounts nobody touches.

**Referral credits.** `GrantReferralBonus` adds the invitee's bonus to the **trial** pool, making up a missed trial first and keeping the later expiry. A claim with a missing trial identity or a grant record owned by another account still establishes the relationship with both rewards blocked. This decision persists through the first payment even if the association is filled later. Purchased credits follow the normal payment rules. `GrantReferralReward` adds the referrer's reward to the **top-up** pool. It never expires and is granted once per invitee.

**Beta join credits.** The claim that triggers the grant is in [beta-program.md](beta-program.md). `GrantBetaTx` adds a beta member's join credits once per membership, inside the claim transaction. Without an expiry they go to the **top-up** pool and never expire; with one they go to the **beta** pool, added to an unexpired, non-empty balance whose expiry becomes the later of the two (a spent pool takes the new grant's expiry). The `GRANT_BETA` row's balance is the destination pool's. `Store.Claim` in `enx-api/beta/adapters/store.go` passes the claim time plus the program's days for a `days` program and no expiry for a `never` one. They are not clawed back.

**Admin adjustments.** `GrantAdmin` adds to the top-up pool (at most 10,000 a grant, a reason is required); `DeductAdmin` takes from it, with no cap, and may drive it negative.

**Paid credits (for reference).** A paid invoice writes an `EXPIRE` row for any subscription credits left, then **resets** the subscription pool to the plan's grant (`GRANT_SUBSCRIPTION`); when the owner's current accepted subscription ends, any positive subscription pool belonging to it is zeroed with one `EXPIRE` row (`feature = "subscription"`) in the snapshot commit transaction; a top-up purchase adds to the top-up pool (`GRANT_TOPUP`); a refund writes a `CLAWBACK` row against the pool the grant went to.

**Admin user balances.** The admin user list and detail (`balances`) add the beta pool's effective value to `total` and return it as `beta` with `betaExpiresAt` (Unix seconds): the beta pool is 0 and `betaExpiresAt` null once it expired or while it is empty, before any sweep. An expired trial likewise adds nothing to `total` (its `trialExpiresAt` stays the stored date). `sort=balance` orders by that same total. Both use the ledger's `credit.EffectivePool` rule.

**Reading the credit history.** `GET /api/me/credits/transactions` returns the user's ledger rows, newest first, 50 by default and at most 200, with a cursor and an optional `in` or `out` direction. Each row carries `createdAt`, `type`, `feature`, `amount` and `totalBalanceAfter`, and a `note` only for admin rows (`GRANT_ADMIN`, `DEDUCT_ADMIN`). It has no source: the derived **source** (stripe, admin, refund, trial, beta, referral, ai, other) is attached in `creditledger.Page` and is returned only on the admin user timeline. `GET /api/billing/me` returns the subscription and the pools (the trial and beta pools as their effective values, with their expiries: `betaBalance` is 0 and `betaExpiresAt` null when the beta pool is expired or absent) and the low-balance threshold.

**What the clients show when AI is refused.**

- enx-chrome's word popover (`lookupWithAi`): 402 is "Not enough credit for an AI lookup." and 403 is "AI lookup is available with a subscription or a credit balance." (both offer a link to the billing page); 429 shows the server's message (or "Too many AI lookups. Try again in a moment."); anything else, including 502, is "AI lookup isn't available right now." (the server's message is kept for 502). The last two offer the lookup button again.
- The side panel shows "Not enough AI translation credit" for a 402 on a sentence or word translation; every other status shows the server's message.
- enx-ui's rephrase page runs the error through `apiErrorMessage` (`enx-ui/src/lib/apiErrors.ts`). 402 and 429 (and other statuses below 500 except 401) show the server's `message` as returned. A 401 is replaced with a session or sign-in string ("Your session has expired…" when enx-api says `token expired`, otherwise "We couldn't verify your sign-in…"). A 5xx keeps the server `message` and appends "If this keeps happening, contact support@catglish.com." (so a 502 "Rephrase service unavailable." is shown with that hint); a 5xx with no `message` gets a generic "Something went wrong on our end…" text.
- **Popup stats policy (ADR-167).** The signed-in extension popup mounts the stats card only while the configured website origin's public `GET /popup-policy` grants a valid lease with HTTP 200 and `popupStatsEnabled: true`. The worker requests it without credentials or caching, times out after five seconds, and makes at most one attempt per minute. A lease lasts one minute from the attempt start and is invalidated on worker startup. An open popup removes the card on revocation or expiry. With the card hidden, the remaining controls move up and the popup skips the card's summary request.
- **Rollout.** Deploy the website policy provider before releasing the extension consumer. HomeLab and production default to off. Set the website runtime variable `ENX_POPUP_STATS_ENABLED=true` to enable the card for every account on that deployment without rebuilding the extension. Older servers that lack the endpoint leave the card hidden in updated extensions. Older store extensions continue working and need an update to honor the setting.
- **The enabled popup stats card** reads `/api/billing/me` together with the day's stats and shows at most one line (`creditNotice`). The balance B is the sum of the four pools, trial and beta at their effective values (0 once expired; a missing beta value from an older API is 0). In order: a user whose trial ends within 48 hours and whose every other pool, beta included, is 0 ("Trial credits expire in N hours" or "...tomorrow"); an active or past-due subscriber whose balance is 0 or less ("Out of AI credits · Get more"); a balance above 0 and at most the low-balance threshold ("Only N AI credits left · Get more"). Otherwise no line. The card has no line for a cooling-down state or a free allowance.

## 3. Data and state

| Item | Where | Notes |
| --- | --- | --- |
| `credit_accounts` | one row per user | `trial_balance`, `trial_expires_at`, `beta_balance`, `beta_expires_at`, `subscription_balance`, `topup_balance`. Created on first use. |
| Credit ledger | `repo.CreditLedger` | One row per change: type, feature, amount, balance after, total after, note, an idempotency key. Types: `CONSUME`, `REFUND`, `SETTLE`, `EXPIRE`, `GRANT_TRIAL`, `GRANT_BETA`, `GRANT_REFERRAL_BONUS`, `GRANT_ADMIN`, `DEDUCT_ADMIN`, plus the paid types. |
| `trial_grants` | one row per email HMAC | Keeps a trial from being granted twice to one email. |
| `wechat_trial_grants` | one row per WeChat UnionID HMAC | Keeps a trial from being granted twice to one WeChat identity. |
| Idempotency keys | ledger | `trial:<user>`, `referral-bonus:<user>`, `referral-reward:<invitee>`, `beta:<membership>`. A repeat grant is a no-op. |
| Balance | `Ledger.Balance` | Subscription + top-up + effective trial + effective beta; can be negative; no row means 0. Callers refuse below 1. |
| Trial limit counters | `ailimit.MemoryLimiter` | In memory, per user. Lost on restart. |
| AI word limiter | `[ai-word]` limiter | In memory, per user. |

Configuration (`enx-api/config.toml`, defaults as shipped):

- `account.trial-identity-mode` (`ACCOUNT_TRIAL_IDENTITY_MODE`) defaults to `email` for Clerk and `wechat` for Logto. Use `development-email` only with Logto and `ENX_DEV_MODE=true` on isolated HomeLab data. Email modes hash trimmed, lower-cased email addresses and backfill legacy email records at startup. WeChat mode uses the HMAC of the opaque `wechat_unionid` from a verified Logto token and skips email backfill. The claim producer must omit the claim when WeChat only supplies an OpenID.
- `account.email-hmac-key` (`ACCOUNT_EMAIL_HMAC_KEY`) supplies the stable HMAC-SHA256 secret for trial identities and for Logto admission records. WeChat mode requires it at startup. Back up the secret in the deployment's secret store and never rotate it. Existing trial identities and deleted-subject digests would stop matching. The admission contract is in [Account registration attempts](account-registration.md).
- `[credits.trial]`: `amount` 100, `ttl-days` 30, `calls-per-minute` 5, `calls-per-day` 30. 0 means off (amount) or no ceiling (calls).
- `[credits.referral]`: `invitee-bonus` 100, `invitee-ttl-days` 30, `referrer-reward-subscription` 300, `referrer-reward-topup-percent` 20, `reward-delay-days`, `claim-window-hours`.
- `credits.low-balance-threshold`: 20; 0 turns the popup low-balance line off.
- `[stripe.costs]`: the per-feature token prices described above.
- `[stripe.credits]`: subscription grants (pro 500, pro-plus 1500, max 4000) and top-up sizes (small 300, medium 750, large 1500).
- `[ai-word]`: `min-quality` 8, `calls-per-minute` 6, `calls-per-day` 200, `cache-writes-per-day` 50, `call-timeout` 45s.

## 4. Rules

| Rule | ADR | Code |
| --- | --- | --- |
| Credits live in four pools: trial, beta, subscription, top-up | [ADR-048](../architecture/adr-048-free-trial-ai-credits.md) (Decision 4), ADR-123 (Decision 4) | `enx-api/billing/credit/settle.go` |
| Spend order is trial, then beta, then subscription (none below 0), then top-up (may go negative) | ADR-048 (Decision 4), ADR-123 (Decision 4) | `settleUpdate` in `enx-api/billing/credit/settle.go` |
| Trial write-off: trial drawn and top-up 0 or less leaves the top-up unchanged | ADR-048 (Decision 4) | `settleUpdate` |
| The `SETTLE` row records the credits actually removed | ADR-048 (Decision 4) | `Ledger.Settle` in `enx-api/billing/credit/settle.go` |
| An expired trial or beta pool counts as 0 and is forfeited with one `EXPIRE` row each, on the next ledger write or by the sweep | [ADR-063](../architecture/adr-063-user-credit-history.md) (Decisions 7, 9, 10), ADR-123 (Decision 4) | `LedgerWrite`, `ExpireTrials` in `enx-api/billing/credit/total.go` |
| One trial per account and per trial identity | ADR-048 (Decision 3), [ADR-062](../architecture/adr-062-account-deletion-and-disable.md) (Decision 3), ADR-036 (Decision 7) | `GrantIdentityTrialTx` in `enx-api/billing/credit/trial.go` |
| `CanUseAI`: subscriber, or top-up above 0, or effective beta above 0, or effective trial above 0 | convention, no ADR; ADR-123 (Decision 4) for beta | `Status` in `enx-api/entitlement/entitlement.go` |
| A call is refused with 402 when the balance is below 1, before any trial limit | ADR-048 (Decision 7) | `billedCall` in `enx-api/aitranslate/handler.go`, `gateAICall` in `enx-api/dictionary/ai.go` |
| Only a trial-only user is rate limited, per minute and per UTC day; unreadable status allows | ADR-048 (Decision 7) | `TrialGate.Check` in `enx-api/ailimit/trial.go`, `MemoryLimiter` in `enx-api/ailimit/limiter.go` |
| The AI word fallback needs `CanUseAI` and is shown only to such users | convention, no ADR | `defineWithAI` in `enx-api/dictionary/ai.go`, `AIPolicy.Fallback` in `enx-api/dictionary/adapters/adapters.go` |
| An AI call costs `ceil(tokens weighted / divisor)`, at least 1, priced per feature | [ADR-014](../architecture/adr-014-sidepanel-clicked-word-and-token-billing.md) | `TokenPricing` in `enx-api/billing/credit/pricing.go` |
| A call that reached the model is billed even when it fails; none with zero tokens | [ADR-094](../architecture/adr-094-bill-ai-calls-that-reached-the-model.md) | `settleFailedCall` in `enx-api/aitranslate/handler.go`, `settleFailedAICall` in `enx-api/dictionary/ai.go` |
| An invitee's bonus goes to the trial pool, the referrer's reward to top-up | [ADR-051](../architecture/adr-051-referral-credits.md) (Decisions 4, 5) | `enx-api/billing/credit/referral.go` |
| Admin grant is capped at 10,000 with a reason; deduct is uncapped | ADR-049 | `enx-api/billing/credit/admin.go` |
| Beta join credits go to the top-up pool, or with an expiry to the beta pool, once per membership | ADR-123 (Decision 4) | `GrantBetaTx` in `enx-api/billing/credit/beta.go` |
| The user's credit history lists their own ledger rows without a source; notes only for admin rows (the derived source is on the admin timeline) | [ADR-063](../architecture/adr-063-user-credit-history.md) | `enx-api/billing/creditledger/ledger.go`, `enx-api/handlers/credit_history.go` |
| The popup stats card shows one credit line: trial expiring, subscriber out, low balance | [ADR-167](../architecture/adr-167-popup-stats-policy.md) | `creditNotice` in `enx-chrome/src/lib/creditNotice.ts` |
| The preferences `AIWordFallback` and `SentenceSpanPairs` are editable only when `CanUseAI` | convention, no ADR | `enx-api/preferences/preferences.go` |

## 5. Code map and tests

| Part | Code | Tests |
| --- | --- | --- |
| Spend, write-off, `SETTLE` row | `enx-api/billing/credit/settle.go` | `TestSettleDrawsFromSubscriptionPoolFirst`, `TestSettleSpillsRemainderToTopupPool`, `TestSettleDrivesTopupPoolNegativeWhenOverBudget`, `TestSettleWritesOffTrialOnlyOverrun`, `TestSettleOverrunSpillsFromTrialThroughToTopup`, `TestSettleConcurrentNoLostWrites` |
| Trial grant and expiry | `enx-api/billing/credit/trial.go`, `enx-api/billing/credit/total.go`, `enx-api/billing/trial.go` | `TestGrantTrialOnlyOncePerAccount`, `TestGrantTrialRecordsTheEmailAndSkipsItForAnotherAccount`, `TestSettleAfterExpiryForfeitsTrialAndRecordsExpire`, `TestExpireTrialsForfeitsOnlyExpiredTrialsWithCreditsLeft` |
| Balance and pools | `enx-api/billing/credit/balance.go`, `enx-api/billing/credit/pools.go`, `enx-api/billing/handler.go` | `TestBalanceIgnoresExpiredTrial` |
| Token pricing | `enx-api/billing/credit/pricing.go`, `enx-api/server/router.go` | `TestTokenPricingPriced`, `TestTokenPricingCost` |
| Referral credits | `enx-api/billing/credit/referral.go`, `enx-api/referral/adapters/adapters.go` | `TestGrantReferralBonusAddsToTrialAndExtendsExpiry`, `TestGrantReferralRewardAddsToTopupWithoutAPaymentIntent` |
| Beta join credits | `enx-api/billing/credit/beta.go`, `enx-api/beta/adapters/store.go` | `TestClaimWritesCountMembershipRecordAndGrant`, `TestE2E_BetaClaimGrantsProgramJoinCreditsWithoutProCredits` |
| Admin adjustments | `enx-api/billing/credit/admin.go`, `enx-api/billing/admin.go` | `TestGrantAdminCapsOneGrantAtMaxAdminGrantAmount`, `TestDeductAdminTakesFromTopupPoolAndMayGoNegative` |
| `CanUseAI` | `enx-api/entitlement/entitlement.go` | `TestStatus`, `TestCanUseAI` |
| Trial limits | `enx-api/ailimit/trial.go`, `enx-api/ailimit/limiter.go`, `enx-api/ailimit/message.go` | `TestTrialGateLimitsTrialOnlyUsers`, `TestTrialGateAllowsWhenStatusUnreadable`, `TestMemoryLimiterARefusedCallIsNotCounted` |
| Translate and rephrase billing | `enx-api/aitranslate/handler.go`, `enx-api/aitranslate/rephrase_handler.go` | `TestHandlerInsufficientBalanceReturns402`, `TestHandlerTrialLimitReturns429`, `TestHandlerBrokeUserGets402WithoutUsingTrialSlot`, `TestRephraseHandlerNegativeBalanceIsBlocked` |
| AI word fallback | `enx-api/dictionary/ai.go`, `enx-api/dictionary/adapters/adapters.go`, `enx-api/translate/ai_word.go` | `TestDefineWithAIReturnsAnEntitlementError`, `TestDefineWithAINeedsCredit`, `TestDefineWithAIBrokeUserDoesNotUseTrialSlot`, `TestAIPolicyFallback`, `TestE2E_AIWordFallback` |
| Gated preferences | `enx-api/preferences/preferences.go` | `TestAIWordFallbackDefaults`, `TestSentenceSpanPairsIsOffUntilAnAIUserTurnsItOn` |
| Credit history | `enx-api/billing/creditledger/ledger.go`, `enx-api/handlers/credit_history.go`, `enx-ui/src/components/app/CreditTimeline.tsx` | `TestSourceOfBetaGrant`, `TestForUserKeepsOnlyAnAdminRowsNote`, `TestCreditHistoryShowsEachRowWithTheUsersFieldsOnly` |
| Popup credit line | `enx-chrome/src/lib/creditNotice.ts`, `enx-chrome/src/components/PopupStatsCard.tsx` | `enx-chrome/src/lib/__tests__/creditNotice.test.ts`, `enx-chrome/src/components/__tests__/PopupStatsCard.test.tsx` |
| AI refusal in the popover | `enx-chrome/src/lib/aiLookup.ts`, `enx-chrome/src/components/AiLookup.tsx` | `enx-chrome/src/lib/__tests__/aiLookup.test.ts` |

## 6. Work in progress

- [#1777](https://github.com/wiloon/enx/issues/1777): module docs for the large modules (ADR-142).
