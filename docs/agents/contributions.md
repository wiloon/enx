# AI Contributions History

## 2027-01-01 — Daily review limit (#2707)

**Agent** — Codex

**Lesson** — Take the UTC-day timestamp after SQLite admits the answer transaction. Use it for both the usage window and the log so a request waiting for the writer at midnight uses the day it can actually write.

## 2026-12-31 — Registration evidence redemption (#2555)

**Agent** — Codex

**Lesson** — Check the current provider and scope before any account lookup, including retries. Share SQLite’s writer transaction across redemption, consumption and account deletion so retry cannot race past the removal of verified identity data.

## 2026-12-31 — Registration attempt persistence (#2671)

**Agent** — Codex

**Lesson** — Wrap the registration store's SQLite handle with `WithoutLoggedValues` before opening transactions. Both successful updates and writes that SQLite rejects can trace SQL with bound data unless the store filters it.

## 2026-12-30 — Selected iframe picker and explanation language (#2608)

**Agent** — Codex

**Lesson** — Keep the resolver watch running during the picker pause. A target can become hidden and visible again before Escape. The Side Panel needs an authority notice on same-tab changes because tab activation and page load listeners cannot observe them.

## 2026-12-29 — Sentence pins from extension history (#2502)

**Agent** — Codex

**Lesson** — Commit the pin request to the card under the tab's history lock before posting. Keep its request ID and payload with the source claim and login binding so another panel can explicitly retry an uncertain save.

## 2026-12-29 — Automatic reading-position writes (#2586)

**Agent** — Codex

**Lesson** — Keep the confirmed reading-position binding in Chrome session storage and validate it against the provider after a cold worker wake. Clerk cookie refreshes keep the same binding when the session ID matches. Logto session-change notifications rotate the binding, including when the account stays the same.

## 2026-12-29 — Pinned Sentences library (#856)

**Agent** — Codex

**Lesson** — Check cancellation immediately after token acquisition, before sending an account-scoped write. Keep the same signal through response handling so a late completion cannot update the next account's library.

## 2026-12-29 — Reading positions in ENX UI (#2549)

**Agent** — Codex

**Lesson** — Key the reading-position query by auth subject and pass its abort signal to the API client. Use the server's row order and each anchor's chapter URL, since timestamps and grouped book keys describe different things.

## 2026-12-29 — Authenticated pinned sentences (#2569)

**Agent** — Codex

**Lesson** — Check account deletion state and the per-book cap in the same SQLite write transaction as pin creation. A request that authenticated before deletion can still reach the writer after the purge commits.

## 2027-01-01 — Tomeshelf excerpt acknowledgement (#2501)

**Agent** — Codex

**Lesson** — Keep admitted pins scoped to the verified login binding and re-verify it before dispatch and after the reader acknowledgement wait. A routine Clerk token refresh can arrive during either save without changing the login.

## 2026-12-28 — Side panel reading positions and pins (#2522)

**Agent** — Codex

**Lesson** — Resolve the book from the live content document before reading saved rows. A retained sentence card still pins to its captured book, even after the tab starts displaying a different book.

## 2026-12-28 — Pinned sentences (#2521)

**Agent** — Codex

**Lesson** — Keep the captured book and anchor on the card. Date the pin at the click, then confirm the same account at the serialized storage commit.

## 2026-12-28 — Learning-mode publication (#2256)

**Agent** — Codex

**Lesson** — Keep the browser document ID when local evidence is unavailable. After dispatch, validate the action receipt against the current run owner and navigation, then check worker ordering again before returning publication eligibility.

## 2026-12-28 — WeChat trial identity (#2078)

**Agent** — Codex

**Lesson** — Separate the association retry from the referral decision. Fail a real association write during claim, retry it on sign-in, and then apply a payment effect to prove the original reward decision survives while purchased credits are applied.

## 2026-12-27 — Tomeshelf history Locate (#2280)

**Agent** — Codex

**Lesson** — For reader-owned temporary navigation, gate every reveal write on the current render and revoke it at input capture. Let the reader process the input before sending cancellation so a matched cancel cannot restore over a reader-owned turn.

## 2026-12-26 — Account welcome email (#2474)

**Agent** — Codex

**Lesson** — To test savepoint isolation, inject a SQLite failure after a hook has written. Verify both that the failed hook's writes disappear and that the other hook still commits and runs its callback.

## 2026-12-26 — Welcome delivery (#2473)

**Agent** — Codex

**Lesson** — After a lost response, test the provider request and local state separately. A restarted worker can receive confirmation for the original request only if it reuses the persisted key and payload within the provider window.

## 2026-12-21 — Popup auth sessions (#2149)

**Agent** — Codex

**Lesson** — Subscribe to worker session notifications before querying. A confirmed account change remounts account-scoped popup state and invalidates late actions, while profile refreshes for the same subject preserve it.

## 2026-12-20 — Worker session notifications (#2146)

**Agent** — Codex

**Lesson** — Announce a pending session observation synchronously so requests can wait before capturing account scope. When notifications can overlap independently, both successful and failed superseded observations must join the newest one.

## 2026-12-19 — Learning-mode session ownership (#2130)

**Agent** — Codex

**Lesson** — Authorize learning-mode work before waiting for eligibility or saved choices. Carry the authorization through persistence and status responses so replacement and cancellation invalidate pending work as well as attached listeners.

## 2026-12-18 — Tomeshelf current-sentence highlights (#2081)

**Agent** — Codex

**Lesson** — Reading-position offsets advance past whitespace. Capture the normalized start and derive the exclusive end from the Range text, then verify the round trip at both DOM boundaries. A pending paint refresh must consult the current highlight ownership after a host keypress.

## 2026-12-17 — Tomeshelf paginated underlines (#2033)

**Agent** — Codex

**Lesson** — Check a fragmented paragraph's registered word ranges and rendered pixels independently. A range can be registered far outside the paint window, and registry membership alone cannot show whether the visible occurrence is underlined.

## 2026-12-16 — Mixed-source sentence translation (#1992)

**Agent** — Codex

**Lesson** — Test Chinese gloss and `why` rejection in independent requests. Include a dictionary definition or numbered senses in the `why` case so the parser retains the field for validation. Cover the standalone fallback too. An English alignment may keep verbatim Han source excerpts, so test the original and translated sides independently.

## 2026-12-07: Baseline of existing duplication at 5 lines / 50 tokens — issue #1533

**Agent**: Claude
**Solution**: Measured raw jscpd 5.1.1 `duplicates` entries on a clean checkout of main (`0ba9e069`) with the check's own flags and no baseline ref: 779 entries. The largest are `enx-ui/src/types/index.ts` against itself, then test files copied between enx-chrome and enx-ui.

**Lesson (measure the raw report)**: The check only reports copies a change adds, so existing duplication stays invisible until you run jscpd without `--baseline-from-ref` and count `jscpd-report.json` entries yourself.

## 2026-11-30: 中 / EN switch on `/lookup` — issue #1362

**Agent**: Claude
**Solution**: The entries read takes an optional `explanationLanguage` that skips the preference. `enx-ui/src/lib/lookupFlow.ts` keeps one page visit's rules (submission, switch, Clear) behind injected reads, so one submission records at most one lookup.

**Lesson (recording outlives the read)**: The recording response belongs to the submission, not to the definition on screen. Keep it with the submission and merge it into whichever language is shown; otherwise a language switch loses the count, known state or quota refusal, or records twice.

## 2026-11-27: Wiktionary file builder — issue #1233

**Agent**: Claude
**Solution**: `enx-api/cmd/wiktionary-build` streams kaikki's Wiktextract data into a read-only SQLite file; rules that need every entry (duplicates, missing lemmas, rank) run in SQL after the load, so memory stays bounded.

**Lesson (real input beats the field table)**: The input writes `etymology_number` as a string on some English lines, which small hand-written fixtures never showed. Decode only `lang_code` before skipping a line, and run the builder on the real file after changing the input shape it reads.

## 2026-11-09: Local dictionary cache — issue #216

**Agent**: Codex
**Solution**: The extension worker shares an IndexedDB dictionary cache across tabs, with a fixed 30-day TTL and transactional eviction at 5,000 entries. Page and Side Panel lookups use one plain decision flow: cached definitions appear before the metering POST, whose response supplies user state. Read-only cards reuse the carried page count; explicit sign-out clears definitions.

**Lesson (dictionary data versus user state)**: Cache only dictionary fields. Do not infer a count or change underlines while the POST is pending or refused. Keep quota notices below cached definitions, recover stale ids with one fresh GET and an unmetered POST, and scope late counts separately from popover rendering. Keep the Side Panel's Clear/Undo request lifetime around the shared flow. Browser tests must exercise the worker's real IndexedDB across page reloads.

## 2026-11-09: Labelled offline article evaluation — issue #714

**Agent**: Codex
**Solution**: A pinned Zyte loader caches labels and compressed snapshots outside the repository. The shared page probe runs on isolated snapshots at their original URLs; both extractors are scored against the human label with separate report summaries.

**Lesson (snapshot isolation)**: Aborting resource requests alone still allows inline scripts to mutate a snapshot. Disable page scripts with a response CSP, inject the measurement probe through DevTools evaluation, block service workers, and fulfil only the initial main-frame navigation. Hand-written browser fixtures verify isolation and a case where Readability misses labelled text.

## 2026-11-08: Local user-picked article areas — issue #715

**Agent**: Codex
**Solution**: A framework-free choice core owns remembered/page-only choices and learning-mode transitions. The browser controller supplies selector matching, local storage and picker rendering; content-script messages stay thin. A pick runs before every eligible automatic detector, while X, Reader and RSSX keep their existing areas.

**Lesson (node identity versus persistence)**: A node can be usable now without having a reliable selector. Treat those as separate facts: use the node on the current page, remove a superseded hostname rule, and explain the reload behaviour. Persist only a selector that uniquely selects that node; later zero/multiple matches fall back without deleting the rule. Keep the previous choice until confirmation so Esc can restore it. In browser tests, release the mouse at its existing point after keyboard expansion: moving it for a coordinate click selects the element under the new pointer position again.

## 2026-11-06: Decide locally when no session token can be minted — issue #688

**Agent**: Cursor
**Solution**: enx-chrome never sends an API request without a Clerk token. `src/lib/sessionSync.ts` classifies a sync as present, absent or unconfirmed. Only `absent` ends the session. Everything else returns "Couldn't reach the sign-in service" and leaves the account session alone. A session whose mints all fail gets one shared reset-and-sync, then one fresh mint. A load that came back empty is confirmed signed out only by one read of the client that the instance's `__internal_onAfterResponse` hook sees answered 2xx with no signed-in session (`background/clerkSessionSync.ts`).

**Lesson (Clerk's silent load)**: clerk-js 6 swallows a failed Frontend API request when it cannot see an online navigator. That happens offline in an MV3 worker, and always in Node, which has no `WorkerGlobalScope`. The load then resolves `status: 'ready'` with no session and no error. Neither `clerk.client` nor `clerk.status` tells this apart from a real signed-out load. `background/__tests__/clerkSessionSync.test.ts` drives the installed SDK in the node environment with `fetch` scripted. It needs fake timers, because clerk-js retries a GET up to 11 times. It also needs an inert `BroadcastChannel`, or Node keeps the process alive.

## 2026-11-05: Fail closed on indeterminate billing eligibility — issue #347

**Agent**: Codex
**Solution**: Resolved conflicts whose live status is neither billable nor ended return a retryable error unless a known conflict already blocks. Tier and Portal rules also reject an empty accepted status; Checkout and Portal propagate those errors. Shared eligibility fixtures and the healthy-status definition stay in one place.

**Lesson (live billing observations)**: A successful Stripe request can still return state the rule cannot interpret. Test both failed reads and indeterminate returned values through the eligibility rules and their callers. A known blocker keeps precedence over indeterminate conflicts. Proving a period-end cancellation from `cancel_at` requires the subscription item's period end; missing timing must preserve the conservative deletion check.

## 2026-11-05: Preserve pending Side Panel results through Clear/Undo — issue #622

**Agent**: Codex
**Solution**: A framework-free history session keeps the visible list and one Undo snapshot. In-flight translations patch either list by the original request token. Dictionary results wait while cleared; Undo resumes the original query and its paid continuation once. Expiry or a new lookup discards paused work. The timer follows the Clear generation, so response patches cannot renew it.

**Lesson (temporary removal and request lifetime)**: Keeping response fields is insufficient for a dictionary-first query: its continuation and lookup-count side effects also need a lifetime policy. Defer those effects until the card is restored, recheck its token before starting AI, and release paused work when Undo becomes unavailable. Component tests should exercise both response/Undo orderings and verify external request counts as well as rendered results.

## 2026-11-05: Public installation help — issue #559

**Agent**: Codex
**Solution**: Public Help guides cover store installation, manual ZIP installation and first use. Both site and app navigation expose them; Welcome links directly to the manual route alongside the store action. Screenshot placeholders and a capture manifest let the owner add images later.

**Lesson (renameable installation docs)**: Derive repository links and archive examples from site configuration. Existing release archives may still use the product name, so document that fallback separately from the repository-derived example. Store search instructions assume the owner's planned Public listing; the direct listing link remains available. Verify browser runs against the worktree's own server.

## 2026-11-05: Send new users to Welcome after authentication — issue #641

**Agent**: Codex
**Solution**: Home reuses Welcome’s account-based onboarding rule before showing its checklist. Welcome exposes checking and installed states, and installation links default to the published store item. Explicit billing and extension sign-in destinations keep their existing routes.

**Lesson (onboarding entry points)**: An installation checklist behind a sample-article button does not clearly tell new users to install the extension. Check both the authentication destination and the visible first action. Browser tests in a worktree must target that worktree’s server; an existing server on the default port can silently exercise main instead.

## 2026-11-05: Isolate Reader documents and order saves — issue #575

**Agent**: Codex
**Solution**: Reader assigns each new document a client UUID and sends increasing versions. A framework-free save policy applies ownership, ordering and retry rules inside a serialized SQLite transaction. The page accepts status changes only for the current document and submission; history carries the stored version. Existing documents migrate to version 0.

**Lesson (identity and persistence)**: A document ID identifies the article before its first save; it does not prove the row exists. Compare versions on the server as well as fencing responses in the UI. Identical retries must not refresh retention or evict documents. Same-version edits with different content need an explicit conflict, and a stale success returning a newer server version must not mark the local content saved.

## 2026-11-05: Invalidate account-owned review lists — issue #606

**Agent**: Codex
**Solution**: Account changes and confirmed session expiry invalidate every tab, including stopped learning-mode pages. The worker remembers the external auth identity in session storage, checks it again after a cold start and on Clerk cookie changes, and discards responses from a superseded account. Pages remain off until the user enables learning mode again.

**Lesson (cookie permissions and pending requests)**: A port-specific sync-host permission lets Clerk read a cookie by URL but misses cookie-change events on localhost; declare the cookie host without its web server port. Verify website sign-out in Chromium as well as popup sign-out. Fence both background API responses and content-script lookup responses; clearing the review list alone cannot prevent an older lookup from filling it again. A same-account lookup still counts if its popover was closed before the answer arrived.

## 2026-10-30: Fresh-user onboarding E2E — issue #467

**Agent**: Codex
**Solution**: A reusable Clerk development-user fixture keeps new accounts free of seeded vocabulary and deletes them in `finally`, verifying removal by external auth identity. Browser tests check the configured trial grant and the sample-article guide through completion, persisted preference reads and returning-user routing.

**Lesson (test identity prerequisites)**: A social-login-only Clerk development instance rejects email-based Backend API user creation. Enable email sign-up only in the development instance; keep production Google/GitHub-only. Official test sign-in tickets do not require email-code sign-in. A fresh user's first lookup also needs the real read-only ECDICT file: shared-user vocabulary seeds can hide that missing test-environment dependency. Shared fixtures must seed the identity returned by authenticated `/api/me`, rather than assume the database contains only one user.

## 2026-10-30: Shared deterministic AI provider — issue #466

**Agent**: Codex
**Solution**: A root-level dependency-free HTTP fixture service runs both in the local Playwright stack and as a HomeLab container. Existing DeepSeek configuration selects it; normal Clerk sign-in grants trial credits, and a browser test checks side-panel translation and the Billing balance decrease.

**Lesson (container build context)**: Projected Kubernetes ConfigMap files are symlinks. Materialize them with `cp -L` before using that directory as Kaniko's build context, or the image can contain dangling `..data/` links. Validate the deployed HTTP endpoint and an authenticated API call; source-level tests alone cannot catch image packaging errors. Preserve the persistent deployment's HMAC key; fixed test keys belong only in disposable local databases.

This document records significant contributions made with AI assistance.

## 2026-10-29: Restore local E2E billing startup — issue #552

**Agent**: Codex
**Solution**: Route the Stripe SDK through a configurable HTTP endpoint and start a local read-only adapter with fixed fixture credentials before the E2E API.

**Lesson (required startup dependencies)**: When an optional subsystem becomes mandatory, update the process-level test stack as well as injected unit fixtures. Verify both HTTP readiness and a real outbound request reaching the local adapter; preserve startup validation and real Clerk authentication.

## 2026-10-29: Remove legacy billing runtime — issue #483

**Agent**: Codex
**Solution**: Billing always uses the durable receiver, accepted-subscription readers and deletion coordination. Fresh databases initialize the current schema; unsupported existing schemas fail before application writes or workers. Legacy billing conversion and Stripe provenance backfill are removed.

**Lesson (retiring a switch)**: Remove reader defaults and worker dependency gates along with the top-level branch. Keep current-schema fixtures and mounted durable refund tests; synchronous webhook tests do not verify an asynchronous receiver. Tests for historical non-billing table repairs should exercise that operation independently of production startup validation.

## 2026-10-29: Mount billing plan changes and conflict support — issue #482

**Agent**: Codex
**Solution**: Billing tier cards use the existing action policy and mount plan changes and keyed conflict support forms.

**Lesson (conflict hand-off)**: Pass the server-returned blocking conflict ID from either Checkout or plan change; an ended accepted subscription does not remove the blocker. Exercise the mounted page and shared API parsing, and reset the form identity when the conflict changes.

## 2026-10-29: Checkout assessment behind billing cutover — issue #486

**Agent**: Codex
**Solution**: Both Checkout modes use the injected ownership reader and live accepted subscription state to select a Customer. Subscription Checkout additionally checks deletion, deterministic conflict blocking and tier eligibility before creating a session.

**Lesson (Checkout reads)**: A stored terminal accepted snapshot cannot substitute for a required live read. Resolve all potentially billable resolved conflicts before choosing the smallest actual blocker; an unknown conflict does not outrank a known blocker. Mounted routes on migrated and legacy schemas verify switch assembly and outgoing Stripe Customer parameters.

## 2026-10-29: Coordinate all grants with account deletion — issue #532

**Agent**: Codex
**Solution**: Cutover credit writers check the deletion gate and local user inside their balance/ledger transaction under SQLite writer serialization. Blocked admin grants return retryable 503; referral rewards remain pending until safe abort or follow deleted-referrer forfeiture. Invoice classification also rechecks the gate.

**Lesson (grant races)**: A caller's earlier target lookup is insufficient. Recheck in the writer, and reconcile committed replay keys before checking deletion. Invitee-bonus replays must read the existing balance without creating one. Production-route tests establish the gates and race grants, receipt/worker processing, and referral settlement against durable deletion outcomes. Cutover remains disabled pending ADR-067's full prerequisites.

## 2026-10-29: Durable account deletion and recovery — issue #532 (partial)

**Agent**: Codex
**Solution**: Both cutover deletion routes acquire a persisted lease and gate, revalidate the billing revision, then commit trial-record work and the irreversible phase before Clerk. Administrator retries recover with the original trial-reset intent; local deletion and the retained deleted gate commit together.

**Lesson (fencing)**: Lease expiry does not stop a suspended caller. Check its ownership on preparation, release and completion. A potentially invoked Clerk deletion must retain the gate even when its response is lost. Integration tests pause external clients and replace the owner to verify these cases through the production routes. Grant-writer coordination and payment-worker races remain in #532; keep cutover disabled.

## 2026-10-18: Refund end-to-end tests — ADR-049 / issue #209

**Agent**: Claude Code
**Task**: Drive top-up → consume → partial → full refund, and a subscription refund, through the real router; ledger, balances and admin totals agree after every step.

**Solution**: `enx-api/refund_e2e_test.go`. Stripe events go to `/billing/webhook` signed with `webhook.GenerateTestSignedPayload`; consumption is a real `/api/dictionary/ai-word` call against `fakeDeepSeek`; state is read back from the three `/api/admin/users` endpoints. The Stripe API is a local fake handed in through `setupRouterWithStripe`; `setupRouter` still builds the client from the secret key.

**Lesson (ledger)**: `balance_after` means different things by row type. GRANT and CLAWBACK rows record their own pool, SETTLE records the spendable total (`settle.go`). That only shows once a user holds two pools, so a test with only a top-up pool won't catch it.

## 2026-10-18: Referral credits — ADR-051 / issue #198

**Agent**: Claude Code
**Task**: Invite links: the invitee's claim bonus in the trial pool, the referrer's reward for the invitee's first payment after a cooling-off period.

**Solution**: Domain package `enx-api/referral/` (claim rules, first-payment recording, `PayDueRewards`) on injected interfaces; SQL in `repo/referral.go`; ledger writes `credit.GrantReferralBonus` / `credit.GrantReferralReward` in `billing/credit`; Stripe check in `billing/stripe/charge.go`; wiring in `referral/adapters` and `main` (hourly `runReferralRewards`). enx-ui keeps its rules in `src/lib/referral.ts`; `ReferralClaimer` in the root layout makes the claim.

**Lesson (enx-api layering)**: a domain package that `repo/` imports cannot hold its own gin handler if that handler imports `middleware`: `middleware` → `enx` → `repo` → the domain package is a cycle. `adminuser/handler.go` gets away with it because it never touches `middleware`. Put such a handler in `handlers/` behind a small service interface, as `handlers/referral.go` and `handlers/preferences.go` do.

## 2026-10-14: Turn on the current page when "Always enable on this site" is granted

**Agent**: Claude Code
**Task**: Chrome's permission dialog closes the popup, so after granting a site the user had to reopen the popup to press "Read with Catglish".

**Solution**: `permissions.onAdded` in the background now also calls `enableOnNewlyGrantedSite` (`enx-chrome/src/background/autoEnable.ts`): for the active tab of each window on the newly granted site, if signed in and learning mode is off, it runs the same `enableLearningModeOnTab` as the popup button. Recorded in ADR-039 Decision 4.

**Lesson (dev tooling)**: the first manual tests "failed" because the dev Chromium ran a stale background bundle. Chromium caches the extension's service worker in the profile (`Default/Service Worker/ScriptCache`); while `manifest.json`'s version stays the same it keeps running the cached bundle after a rebuild, even though `service-worker-loader.js` on disk points at the new one. `dev-chrome.mjs` now deletes that directory before launch. When a background change seems to do nothing in the dev browser, check which `background.ts-*.js` the worker actually executed (CDP `Debugger.scriptParsed` on the service_worker target) before debugging the code. A previously granted optional origin is re-granted with no dialog after `permissions.remove`, which makes the grant path scriptable: call `chrome.permissions.request` from an extension page via CDP `Runtime.evaluate` with `userGesture: true`.

## 2026-10-12: Archive and remove enx-api-java

**Agent**: Claude Code
**Task**: Remove the Java/Spring Boot learning backend (`enx-api-java/`, out of routing since the Clerk cutover, ADR-015) without losing it. Decision recorded in ADR-057.

**Solution**: Tagged the last main commit containing the directory as `archive/enx-api-java-final`, extracted it with history (`git filter-repo --subdirectory-filter`) into the public repo wiloon/enx-api-java and archived that repo. Then `git rm -r enx-api-java`, dropped the root `Taskfile.yml` `java:*`/`tekton:build:java-api` tasks and README entries, and marked `TASK-SPEC-enx-api-java.md` Superseded and `TASK-SPEC-enx-api-gateway-v1.md` Shelved. The Tekton pipeline/task and homelab Taskfile task were removed from w10n-config in a separate PR. Historical ADRs, handoffs and weekly notes were left as written.

**Restore**: `git checkout archive/enx-api-java-final -- enx-api-java`, or browse wiloon/enx-api-java.

## 2026-10-01: Archive and remove enx-sync

**Agent**: Claude Code
**Task**: Remove the suspended P2P sync service (`enx-sync/`, suspended 2026-09-17) from the repo without losing its design and code.

**Solution**: Extracted `enx-sync/` with its history into a standalone repo (`git filter-repo --subdirectory-filter`), marked it a read-only archive, and tagged the last enx commit that still contains the directory as `archive/enx-sync-final`. Then `git rm -r enx-sync` and dropped its references (root `Taskfile.yml` sync/data tasks, `.gitignore`, README, GLOSSARY.md, `.ai/instructions.md`, `docs/agents/domain.md`). Historical ADRs that mention enx-sync were left as written.

**Restore**: `git checkout archive/enx-sync-final -- enx-sync`, or browse the archive repo.

## 2026-09-24: Dependency upgrades for enx-api, enx-ui, enx-chrome

**Agent**: Claude Code
**Task**: Upgrade dependencies to recent versions without changing behavior; add the unit tests the upgrades need.

**Solution**:
- `enx-api`: `go get -u ./...` (minor/patch only). Notable: aws-sdk-go-v2 1.47, stripe-go v86.4.2, x/crypto 0.57, modernc.org/sqlite 1.23 -> 1.59. New `TestInitAppliesDSNPragmas` checks the driver still honors the `_pragma=` DSN (WAL, busy_timeout, synchronous).
- `enx-ui`: next 15.4.4 -> 15.5.26 (latest 15.x), react 19.3, lucide-react 1.x, the rest to latest within major (pnpm 9.15.9, the Containerfile's version, wrote the lockfile). New `src/__tests__/middleware.test.ts` covers the `/api` relay rewrite, the 500 when `API_BASE_URL` is unset, and the Clerk hand-off.
- `enx-chrome`: React 18 -> 19, @sentry/react 7 -> 10 (dropped unused `@sentry/tracing`), jest 30, @testing-library/react 16, @types/chrome 0.3 (explicit `chrome.storage.local.get<T>` result types).
- Deliberately NOT upgraded (breaking majors, need their own change): next 16, @sentry/nextjs 10+, vite 8 / @crxjs 3, eslint 10, typescript 7, jotai 3.

**Verification**: enx-api `go test ./...` green; enx-ui 182 jest tests, tsc, `next build`, and `scripts/smoke-runtime.sh` green; enx-chrome 253 jest tests, tsc, and `vite build` (production/homelab/development) green. Lint counts unchanged. Chrome Playwright E2E gives the same results as main in the sandbox (most specs need a signed-in Clerk session). `go test -tags=integration` has one failure, `TestSaveDuplicateEnglish_UniqueConstraintPreventsDuplicate`, which also fails on main.

## 2026-09-18: Gemini Flash provider for aitranslate

**Agent**: Cursor Grok
**Task**: Add a `gemini` provider so Catglish can trial Gemini 2.5 Flash while Bedrock Anthropic is blocked.

**Solution**: New `enx-api/aitranslate/gemini` package against Google's OpenAI-compatible Chat Completions endpoint (`generativelanguage.googleapis.com/v1beta/openai`). Default model is `gemini-3.6-flash` (2.5-flash 404s for new API keys). Same Translator + Rephraser surface as kimi/deepseek. Wired through `factory.go`, `GEMINI_API_KEY` / model / base-url env bindings, `config.toml`, and the EC2 prod env template. Production `legal.ts` AI_PROVIDER is still Bedrock until a real cutover.

**Verification**: `go test ./aitranslate/...` green (gemini package + factory missing-key case).

## 2026-09-01: Rewrite Playwright E2E for the CSS Custom Highlight API — ADR-011 / issue #14

**Agent**: Claude Code (Sonnet)
**Task**: The `e2e/` specs still drove the removed `<u class="enx-word">` elements
(issue #11 switched highlighting to the CSS Custom Highlight API, so the DOM has no
marker nodes). Rewrite them against the new model so a homelab E2E run stops masking
real regressions.

**Solution**:
- `e2e/helpers.ts`: one page-side range collector, `getHighlightedWords(page, {
  scrollIndexIntoView? })` — every `enx-hl-*` range in document order with each word's
  viewport-relative click point; it scrolls a target word in only when it is off-screen,
  so viewport-edge tests keep their word where it was. `getHighlightedWordsCount` sums
  `Highlight.size`; `getHighlightNames` lists the `enx-hl-*` buckets; `isWordHighlighted`
  and `clickHighlightedWord` (real `page.mouse.click` at the word centre) build on the
  collector. `clickWordAndWaitForPopup` delegates to `clickHighlightedWord`.
  `waitForContentScript` now waits on the injected `style[data-enx-highlight-styles]`
  **and** a non-empty `enx-hl-*` registry (a real paint), removing the reliance on
  `enableLearningMode`'s fixed 2s sleep. Removed the `TODO(ADR-011 issue #11)` block.
- `content-highlighting.spec.ts`: `'should add enx-word class…'` → `'should register
  highlighted words in the CSS Highlight API'` (asserts `getHighlightNames` non-empty +
  count > 0).
- `content-translation.spec.ts`: the underline-thickness test is **removed** with a note
  — it guarded an inline-style drift bug that cannot exist under the Highlight API, and
  `getComputedStyle` can't read a custom-highlight pseudo; paint-stability is covered by
  the Mark Known and toggle specs.
- `content-popup-shadow-dom.spec.ts`: every `page.locator('.enx-word')` → coordinate
  clicks; the Mark Known test now asserts the word's Range drops out of every bucket
  (`isWordHighlighted` false, count decreases) — was: underline turns `rgb(255,255,255)`.
- New `e2e/word-highlight-toggle.spec.ts` (issue #13 flow): toggling the preference via
  the options page clears / repopulates `CSS.highlights` with no reload, and
  click-to-lookup still works while the paint is off.
- New `e2e/homelab-x-tweet-rebuild.spec.ts` (issue #12): a real spec in the homelab lane
  (`playwright.homelab.config.ts`), `test.skip` unless `ENX_HOMELAB=1` + `ENX_ACCESS_TOKEN`
  + `ENX_X_TWEET_URL`. Opens a tweet permalink, highlights it, clicks through to another
  status (History-API route change, no reload), asserts the rebuild, then `goBack()` and
  asserts the re-highlight. The SPA adapter only engages on a real `x.com` document so it
  can't run in the local lane; jest (`src/content/__tests__/spaRebuild.test.ts`) covers
  the pure rebuild logic.

**Files**: modified `e2e/helpers.ts`, `e2e/content-highlighting.spec.ts`,
`e2e/content-translation.spec.ts`, `e2e/content-popup-shadow-dom.spec.ts`; added
`e2e/word-highlight-toggle.spec.ts`, `e2e/homelab-x-tweet-rebuild.spec.ts`.

**Verification**: `eslint` clean on all touched e2e files (the pre-existing baseline
`e2e/helpers.ts:_password` warning is untouched); `playwright test --list` compiles the
local lane (26 tests, was 24: +3 toggle, −1 removed underline test) and the homelab
lane (+1 x-tweet spec). The suite was **not executed** — it needs non-headless
Chrome + the Go backend + homelab — so the new specs' "fails without the change"
property is unverified and `pnpm test:e2e` / `test:e2e:homelab` are pending a homelab
run. Jest still 139/139.

## 2026-09-01: "Highlight vocabulary while reading" toggle — ADR-011 / issue #13

**Agent**: Claude Code (Sonnet)
**Task**: Make the word-highlight underline a toggle (default on) reachable from the
options page and the popup; turning it off clears the underlines immediately without a
reload, and click-to-lookup keeps working on any word.

**Solution**:
- New `src/config/preferences.ts` — `getWordHighlightEnabled` / `setWordHighlightEnabled`
  over `chrome.storage.local` key `enx-word-highlight-enabled` (absent = on), modelled
  on `config/env.ts`'s `getApiBaseUrl` / `setApiBaseUrl` (try/catch, `[ENX Config]`
  prefix), plus `onWordHighlightEnabledChange` for the live/cross-surface sync.
- New `src/hooks/useWordHighlightEnabled.ts` — load + `onChanged` sync + optimistic
  persisting setter, shared by the options page and popup.
- `content.tsx`: `processArticleContent` reads the preference *after* the `getWords`
  round trip and gates only `buildHighlightRanges` + `applyHighlights` (word-data lookup
  always runs). `refreshHighlights` is async: paints when on, `clearHighlights()` when
  off. A top-level `onWordHighlightEnabledChange` listener calls `refreshHighlights()`
  while learning mode is on -- no reload, no re-fetch. Click-to-lookup is never gated.
- `Options.tsx`: a "Highlight vocabulary while reading" checkbox (default checked).
  `Popup.tsx`: a "阅读时高亮生词" toggle. Both bound to the same key via the hook.

**Files**: added `config/preferences.ts` + `config/__tests__/preferences.test.ts` (9),
`hooks/useWordHighlightEnabled.ts` + `hooks/__tests__/useWordHighlightEnabled.test.tsx`
(4); modified `content.tsx`, `options/Options.tsx`, `popup/Popup.tsx`.

**Follow-up**: E2E coverage of the toggle flow rides on the pending Playwright rewrite
(from #11).

## 2026-09-01: X in-page tweet-switch auto-rebuild — ADR-011 / issue #12

**Agent**: Claude Code (Sonnet)
**Task**: On X (`contentVolatility: 'spa'`), re-run learning mode automatically when the
user switches tweets in-page, so it survives a reply / quote-tweet click / browser back
without a manual re-enable.

**Solution**:
- New `src/content/spaRebuild.ts`:
  - `createSpaRebuilder(deps)` — pure orchestration factory. `onRouteChange(url)`: bump a
    generation counter, `teardown()`, silently stop if the URL is out of scope, else
    `waitForContentReady()` then `rebuild()`, abandoning at each await if a newer route
    change landed. Also `start(navigation)` / `stop()` (manage the `navigate` listener)
    and `makeIsCurrent()` (so the initial non-navigate run rides the same counter).
  - `isSupportedPage(url)`, `shouldHandleTweetNavigate(event)` (skip download / hash /
    reload), `waitForTweetReady(isCurrent)` (`MutationObserver` for
    `article[tabindex="-1"] [data-testid="tweetText"]`, last match, 100ms debounce, 2s
    timeout; never `document.title` / `aria-live`).
- `content.tsx`: `enableEnx` starts the rebuilder + runs the initial pass under
  `makeIsCurrent()`; `disableEnx` / `enxStop` stop it; only on a `'spa'` adapter with
  `window.navigation`. `processArticleContent` takes `opts.isCurrent`, checks it before
  every backend call and (atomically) before the paint, and short-circuits the
  `getWords` round trip when every word is already cached.
- `siteAdapters.ts`: `Location` → `PageLocation` (`Pick<Location, 'hostname' | 'pathname'>`)
  so a `URL` from a navigate destination works.
- New `src/types/navigation-api.d.ts` — minimal ambient Navigation API types (TS's
  `lib.dom` ships none yet).

**Files**: added `spaRebuild.ts` + `__tests__/spaRebuild.test.ts` (14 tests) +
`navigation-api.d.ts`; modified `content.tsx`, `siteAdapters.ts` (+ test).

**Detection was verified 2026-09-01** (issue #11 session): an isolated-world content
script does receive Navigation API `navigate` events for `push` and `traverse`.

**Follow-up**: the enable/disable listener wiring in `content.tsx` and the full
tweet-switch flow are E2E territory (the Playwright rewrite is still pending from #11).

## 2026-09-01: Switch word highlight to CSS Custom Highlight API — ADR-011 / issue #11

**Agent**: Claude Code (Sonnet)
**Task**: The atomic "contract" step of the expand–contract: remove the element-wrapping
highlight path and switch every site to the CSS Custom Highlight API + delegated
`caretPositionFromPoint` click-to-lookup.

**Problem**:
- Highlighting wrapped every looked-up word in `<u class="enx-word">`, mutating the
  article DOM (two parallel strategies, a pile of workarounds — flex fix, tag-pairing
  self-check, white-underline sentinel; on X it broke React).
- Click-to-lookup only worked because each word was an element with a listener.

**Solution**:
- `wordProcessor.ts`: removed `renderWithHighlights` / `applyHighlightsToDom` /
  `applyHighlightsToNodes` / `getColorCode` / `getTextDecoration`. `rebuildHighlights`
  now takes one root or an array. The review-stage palette (`HIGHLIGHT_BUCKET_HSL`)
  lives next to `REVIEW_BUCKET_COUNT`.
- `content.tsx`: `processArticleContent` builds Ranges → `CSS.highlights`, no DOM touch.
  One delegated `handleArticleClick` per article root resolves the word under the
  pointer via `caretPositionFromPoint` (fallback `caretRangeFromPoint`) and
  `expandToWordRange`. `updateWordHighlighting` → `refreshHighlights` (rebuild).
  `disableEnx` → `clearHighlights()` + drop the listener. Module `.enx-word` CSS →
  `::highlight(enx-hl-N)` rules generated from the shared palette.
- `siteAdapters.ts`: dropped `highlightStrategy` + `HighlightStrategy`; added
  `contentVolatility` (`'static'` wired, `'spa'`/`'streaming'` placeholders) and
  `clickBinding` (`'bubble'` only). Static sites keep `cleanArticleText` for word
  extraction — switching them is out of ADR-011's scope.

**Files**:
- Modified: `enx-chrome/src/content/content.tsx`, `enx-chrome/src/lib/wordProcessor.ts`,
  `enx-chrome/src/lib/siteAdapters.ts`, plus the tests for each.
- Deleted (tested only the removed element path, via local re-implementations):
  `inPlaceHighlighting`, `flexContainerFix`, `htmlRendering`, `whitespacePreservation`,
  `realWorldCase`, `highlightingIntegration`, `codeBlockExclusion` test files.
  `wordHighlighting.test.ts` trimmed to `extractWords` + `cleanArticleText`.

**Verified**:
- Isolated-world `CSS.highlights` painting — a temporary probe in the built content
  script registered a highlight + injected a `::highlight()` `<style>` on a real InfoQ
  page; the underline painted, and the page's MAIN world saw the isolated-world
  registration (`CSS.highlights` is per-Document, shared across worlds).

**Follow-up**:
- Playwright specs still assert `.enx-word` — need a rewrite pass (coordinate clicks,
  `CSS.highlights` assertions). Noted in each affected spec + `e2e/helpers.ts`.

## 2026-09-01: WordProcessor Range-based highlight builder — ADR-011 / issue #10

**Agent**: Claude Code (Sonnet)
**Task**: Expand step for the CSS Custom Highlight API migration — add the Range-based
building blocks to `WordProcessor`, not yet wired into the content script.

**Problem**:
- The highlight underline is drawn by wrapping every looked-up word in a `<u class="enx-word">`
  element (`applyHighlightsToNodes`), which mutates the article DOM. ADR-011 moves to the
  CSS Custom Highlight API: underlines painted over `Range`s, zero DOM mutation.
- The risky new logic (range building, review-bucket assignment, ICU word-boundary
  detection) needed to be proven by fast tests before the switch (issue #11).

**Solution** (all additive — old element-wrapping methods untouched):
- `reviewBucket(wordData)` — 5 review stages by `LoadCount`, or null when not reviewable;
  the `#FFFFFF` "don't highlight" sentinel disappears (those words produce no Range).
  `isReviewable(wordData)` extracted and shared with `getColorCode`.
- `tokenizeWords` (private) — ICU word segmentation, dropping letter-free segments and
  rejoining `-<word>` runs across letter-only segments only, so tokens line up with
  `extractWords()` keys (`well-known` whole, `COVID-19` → `covid`).
- `expandToWordRange(node, offset)` — caret position → whole-word `Range`, or null in an
  excluded subtree / not on a word (click-to-lookup, issue #11).
- `buildHighlightRanges` / `applyHighlights` / `clearHighlights` / `rebuildHighlights` —
  bucketed `Range`s → named `CSS.highlights` entries (`enx-hl-1..5`), rebuildable, and
  cleared without touching host-page highlights.
- `isInExcludedSubtree` / `LOOKUP_EXCLUDED_TAGS` extracted; `collectTextNodes` now reuses
  them (one source of truth for the exclusion set).
- jsdom shim for `Highlight` / `CSS.highlights` in `src/test/setup.ts`.

**Files**:
- Modified: `enx-chrome/src/lib/wordProcessor.ts`, `enx-chrome/src/test/setup.ts`
- Added: `enx-chrome/src/lib/__tests__/highlightRanges.test.ts` (16 tests)

**Benefits**:
- The Highlight-API path is fully covered before the content-script switch.
- Tokenisation matches the backend's word keys, so highlights won't silently go missing.

## 2026-09-01: Fix pickFocusedTweet criteria + quote-tweet handling — ADR-011 / issue #9

**Agent**: Claude Code (Sonnet)
**Task**: Prefactor — correct which tweet body gets processed on an X tweet-detail page.

**Problem**:
- `pickFocusedTweet` (ADR-010 §2.2) had three fallback criteria: `article[tabindex="-1"]`,
  largest font size, and "the article with no self `/status/` link". Browser testing
  (`docs/research/adr-010-phase2-dom-readiness.md` §3) showed the last two are wrong —
  a long main tweet renders smaller than a short reply, and the main tweet's article does
  carry `/status/` links (permalink, and a quoted tweet's).
- A quoted tweet's body is a second `[data-testid="tweetText"]` inside the same focused
  `<article>`, which the old code mishandled (fell through to the DOM-order fallback).

**Solution**:
- `pickFocusedTweet` keeps only `article[tabindex="-1"]`, taking the **last** such article
  in DOM order (outgoing + incoming coexist during an SPA tweet switch), then the first
  `tweetText` inside it (main body precedes quoted body). DOM-order fallback + `console.warn`
  when no article is marked focused.
- Font-size and self-`/status/`-link criteria removed.

**Files**:
- Modified: `enx-chrome/src/lib/siteAdapters.ts`, `enx-chrome/src/lib/__tests__/siteAdapters.test.ts`

**Benefits**:
- On a conversation / quote-tweet page, only the tweet the user opened is marked up.
- Regression tests lock in that the two wrong criteria stay gone.

## 2026-09-01: Popup positioning takes a Range (Floating UI) — ADR-011 / issue #8

**Agent**: Claude Code (Sonnet)
**Task**: Prefactor for the CSS Custom Highlight API migration — decouple word-popup
positioning from the `.enx-word` element so a later ticket can remove the elements.

**Problem**:
- The word popup and drag-select hint popup anchored to a DOM element via CSS Anchor
  Positioning (an injected `anchor-name`), and `extractSentenceContext` / the phrase
  anchor lookup both required a real element inside the article.
- ADR-011 removes `.enx-word` entirely; positioning had to stop depending on it first.

**Solution**:
- Added `@floating-ui/dom`. `createAnchoredPopup` now takes a `Range` (wrapped as a
  Floating UI virtual element, `contextElement` set so `autoUpdate` tracks nested
  scroll containers — the X case); `computePosition` + `offset`/`flip`/`shift`/`size`,
  `autoUpdate` cleanup folded into `popupEventCleanup` so both close paths stop it.
- `WordProcessor.extractSentenceContext(reference: Range, queryText)` — reads the
  range's start for the container/offset; `findSentenceContainer` / `getTextOffsetWithin`
  Range-ified.
- `findPhraseAnchor` deleted (ADR-011 Decision 5): the phrase flow passes a collapsed
  copy of the selection's start range to `extractSentenceContext`.
- New shared `src/lib/rangeUtils.ts` (`nearestElement`, `referenceLineHeight`).

**Files**:
- Modified: `enx-chrome/src/content/content.tsx`, `enx-chrome/src/lib/wordProcessor.ts`,
  `enx-chrome/package.json`
- Added: `enx-chrome/src/lib/rangeUtils.ts` + `__tests__/rangeUtils.test.ts`
- Rewrote: `enx-chrome/src/content/__tests__/extractSentenceContext.test.ts`
- Deleted: `enx-chrome/src/content/__tests__/phraseAnchor.test.ts`

**Benefits**:
- Article DOM is untouched even while a popup is open; popup flips/shifts at viewport
  edges and tracks the word inside nested scroll containers.
- One highlighting concern (`.enx-word`) can now be removed without also rewriting
  positioning or sentence-context extraction.

**Note**: popup geometry (Floating UI) is verified by Playwright E2E + manual, not unit
tests — jsdom has no layout. `pnpm build` needs Node 24 (Vite 7).

## 2025-11-12: Separated Unit Tests and Integration Tests

**Agent**: GitHub Copilot
**Task**: Separate unit tests from integration tests to improve test speed and clarity

**Problem**:
- All tests were running as "unit tests" but many required database and config
- Slow test execution (~10 seconds) because of database setup
- No clear distinction between pure unit tests and integration tests
- Tests failed with "no such table" and "config not found" errors

**Solution**:
Implemented proper test separation using Go build tags:

**Changes**:

1. **Created Integration Test Files**:
   - `enx/ecp_integration_test.go` - Database-dependent word tests
   - Added `//go:build integration` tags to:
     - `paragraph/paragraph_test.go`
     - `repo/repo_test.go`
     - `ecdict/ecdict_test.go`

2. **Cleaned Up Unit Test Files**:
   - `enx/ecp_test.go` - Now contains only pure logic tests
   - Removed database initialization from `init()`
   - Removed unnecessary `fmt.Print()` statements

3. **Updated Task Commands**:
   - Root `Taskfile.yml`:
     - `task test` / `task test-unit` - Fast unit tests only
     - `task test-integration` - Integration tests with DB setup
     - `task test-all` - Both types
   - `enx-api/Taskfile.yml`:
     - `task test` - Unit tests only
     - `task test-integration` - Integration tests with auto-setup
     - `task test-all` - Both types

4. **Created Documentation**:
   - `enx-api/TESTING.md` - Complete testing guide with:
     - Test type definitions
     - How to run different test types
     - Best practices
     - Troubleshooting guide
     - Examples for adding new tests

**Benefits**:
- ✅ **10x faster feedback** - Unit tests run in ~1 second vs ~10 seconds
- ✅ **No database required** - Unit tests work without any setup
- ✅ **Clear separation** - Easy to understand which tests need what dependencies
- ✅ **Better CI/CD** - Can run fast tests first, then integration tests
- ✅ **Proper testing** - Unit tests are truly unit tests now

**Test Results**:
```bash
# Unit tests (fast)
task test-unit
✅ enx-api: 0.021s
✅ enx/ecp_test.go: 4 tests pass
✅ version/version_test.go: 2 tests pass
✅ No database/config needed

# Integration tests (with setup)
task test-integration
✅ Auto-creates enx.db from enx.sql
✅ Auto-copies config-e2e.toml to config.toml
✅ Runs tests with -tags=integration
```

**Commands**:
```bash
# Development (fast)
task test              # Unit tests only (~1s)

# Full validation
task test-integration  # Integration tests (~10s)
task test-all          # Everything

# Individual projects
cd enx-api && task test
cd enx-api && task test-integration
```

**Update**: Added enx-ui unit tests and fixed test-ui task to skip gracefully when dependencies are missing.

---

## 2025-11-12: Fixed enx-ui Testing and Added Unit Tests

**Agent**: GitHub Copilot
**Task**: Install enx-ui dependencies and add unit tests

**Problem**:
- enx-ui had no `node_modules` installed, causing `task test` to fail
- No test files existed for enx-ui
- Test command didn't handle missing dependencies gracefully

**Solution**:

1. **Installed Dependencies**:
   - Ran `pnpm install` in enx-ui directory
   - Installed 782 packages including Jest and testing libraries

2. **Added Unit Tests**:
   - Created `src/lib/__tests__/utils.test.ts`
   - Added 6 test cases for the `cn()` utility function:
     - Basic class name merging
     - Conditional classes
     - Tailwind class deduplication
     - Empty input handling
     - Null/undefined handling
     - Complex class combinations

3. **Improved Task Handling**:
   - Modified `test-ui` task in root `Taskfile.yml`
   - Now checks for `node_modules` before running tests
   - Skips gracefully with friendly message if dependencies missing

**Test Results**:
```bash
✅ enx-api: 6 packages - all unit tests pass
✅ enx-chrome: 4 test suites (27 tests) - all pass
✅ enx-ui: 1 test suite (6 tests) - all pass
```

**Benefits**:
- ✅ All three projects now have working unit tests
- ✅ `task test` runs successfully for all projects
- ✅ Friendly error handling for missing dependencies
- ✅ Complete test coverage infrastructure in place

---

## 2025-11-10: Development Environment Setup with Root Taskfile

**Agent**: GitHub Copilot
**Task**: Create unified development environment with one-command startup

**Changes**:

1. **Root-level Taskfile** (`Taskfile.yml`)
   - Created unified task interface for entire monorepo
   - Delegates to sub-project Taskfiles (enx-api, enx-chrome, enx-ui)
   - Provides `task dev-all` for one-command development startup

2. **One-Command Development Mode** (`task dev-all`)
   - Automatically creates log directories (`enx-api/logs`, `enx-chrome/logs`)
   - Builds Chrome extension on first run
   - Starts enx-api in background with hot reload
   - Starts Chrome extension watch mode in background
   - Installs Playwright browsers if needed
   - Opens Chrome with extension pre-loaded
   - Navigates to target URL (default: InfoQ)

3. **Environment Configuration** (`enx-chrome/.env`)
   - Created `.env` file with `VITE_ENV=development`
   - Configures extension to use local API (`http://localhost:8090`)
   - Documented alternative configurations (staging, production)

4. **Chrome Extension Auto-Loading** (`enx-chrome/dev-chrome.mjs`)
   - Fixed service worker timeout issues
   - Pre-configures Chrome preferences to enable developer mode
   - Automatically pins extension to toolbar
   - Opens `chrome://extensions` first to ensure proper loading
   - Improved error handling and user feedback

5. **Password Reset Tool** (`enx-api/reset_pw.go`)
   - Documented usage for resetting user passwords
   - Generates Argon2id password hash
   - Outputs SQL UPDATE statement for database

**Database Information**:
- **Type**: SQLite3
- **Location**: `enx-api/enx.db`
- **Password Reset**:
  ```bash
  cd enx-api
  go run reset_pw.go  # Generates hash for 'haCahpro'
  sqlite3 enx.db "UPDATE users SET password = '<hash>' WHERE name = 'wiloon';"
  ```

**Log Directory Structure**:
```
enx/
├── enx-api/
│   └── logs/
│       └── dev.log          # API development logs
├── enx-chrome/
│   └── logs/
│       └── watch.log        # Chrome watch mode logs
```

**Key Commands**:
```bash
# Start complete development environment
task dev-all

# With custom URL
task dev-all URL=https://www.bbc.com/news

# Stop all services
task stop-dev

# View logs
task dev-logs
tail -f enx-api/logs/dev.log
tail -f enx-chrome/logs/watch.log
```

**Benefits**:
- ✅ **Zero-config startup** - Single command starts everything
- ✅ **Auto-reload** - API and extension auto-reload on code changes
- ✅ **Proper logging** - All logs organized in project directories
- ✅ **Developer mode** - Chrome extension automatically configured
- ✅ **Correct API URL** - Extension uses local API by default

---

## 2025-11-09: Cursor UX Improvement for Word Highlighting

**Agent**: GitHub Copilot
**Task**: Improve cursor styling UX for highlighted words in learning mode

**Problem**: All highlighted words showed `cursor: pointer` (hand cursor) at all times, making the entire page feel overly clickable and reducing readability:

- Every highlighted word looked like a clickable button
- Hand cursor everywhere disrupted natural reading flow
- No visual distinction between hovering and not hovering
- Felt like "too much interactivity" on every word

**Solution**: Implemented hover-based cursor styling with smooth transitions:

- Default: Normal text cursor (`cursor: text`) for natural reading flow
- On hover: Hand cursor (`cursor: pointer`) + opacity change for clear feedback
- Smooth 0.15s transition for polished UX
- Removed inline cursor styles, added global CSS with `:hover` selector

**Changes**:

- Modified `src/content/content.ts`:
  - Removed `cursor: pointer;` from inline word highlighting styles (line 181)
  - Added global CSS for `.enx-word` with hover-based cursor behavior
  - CSS includes smooth transition and opacity feedback on hover
- Updated tests to match new behavior:
  - `src/content/__tests__/wordHighlighting.test.ts`
  - `src/content/__tests__/highlightingIntegration.test.ts`
  - Changed assertions from `.toContain('cursor: pointer')` to `.not.toContain('cursor: pointer')`
- Created `CURSOR_UX_IMPROVEMENT.md` documentation with detailed comparison diagrams

**Benefits**:

- ✅ **Better reading experience** - Text cursor by default maintains natural flow
- ✅ **Clear hover feedback** - Hand cursor only appears when hovering over words
- ✅ **Reduced visual noise** - Page feels less cluttered and more professional
- ✅ **Smooth transitions** - Polished interaction with opacity and cursor changes
- ✅ **All tests passing** - 26/26 unit tests pass with updated behavior

**Technical Details**:

```css
.enx-word {
  cursor: text;              /* Default: Normal text cursor */
  transition: all 0.15s ease; /* Smooth transition */
}

.enx-word:hover {
  cursor: pointer;            /* Only show hand cursor on hover */
  opacity: 0.8;              /* Visual feedback */
}
```

---

## 2025-11-09: Chrome Auto-Reload Development Mode

**Agent**: GitHub Copilot
**Task**: Add `task dev-chrome` command for automatic extension reloading during development

**Problem**: Manual Chrome extension reload workflow was slow and repetitive:

- `task watch` auto-rebuilds code, but doesn't reload extension
- User must manually click reload in `chrome://extensions/` after each rebuild
- Chrome security policy prevents external processes from reloading extensions in user's personal Chrome

**Solution**: Launch dedicated Chrome instance with extension pre-loaded (similar to E2E tests):

- Chrome instance automatically detects changes in `dist/` and reloads extension
- Uses separate user data directory (`/tmp/chrome-dev-enx`)
- Supports custom URL parameter for testing different websites
- Same technique as Playwright E2E tests (Chrome launched with `--load-extension` flag)

**Changes**:

- Added `task dev-chrome` command to `Taskfile.yml`:
  - Launches Chrome with extension pre-loaded from `dist/`
  - Accepts optional `URL` parameter (defaults to InfoQ)
  - Uses isolated Chrome profile for development
- Created `DEV_CHROME_AUTO_RELOAD.md` documentation:
  - Explains why auto-reload works with dedicated Chrome instance
  - Complete workflow guide for combined `task watch` + `task dev-chrome`
  - Troubleshooting tips for different operating systems
  - Comparison with other development methods
- Updated `README.md` with new development workflow option

**Usage**:

```bash
# Terminal 1: Auto-rebuild on file changes
task watch

# Terminal 2: Launch Chrome with extension loaded
task dev-chrome

# Or with custom URL:
task dev-chrome URL=https://www.bbc.com/news
```

**Benefits**:

- ✅ **Zero manual reloads** - Extension auto-reloads on code changes
- ✅ **Fast iteration** - Edit code and see changes immediately
- ✅ **Multiple instances** - Test on different URLs simultaneously
- ✅ **Isolated environment** - Won't interfere with personal Chrome browsing
- ✅ **Same as E2E** - Uses proven technique from Playwright tests

**Technical Details**:

```bash
google-chrome \
  --load-extension=$(pwd)/dist \
  --disable-extensions-except=$(pwd)/dist \
  --user-data-dir=/tmp/chrome-dev-enx \
  "https://www.infoq.com/"
```

---

## 2025-11-08: Automatic Backend Management for E2E Tests

**Agent**: GitHub Copilot
**Task**: Configure Playwright to automatically start and stop `enx-api` backend during E2E tests

**Problem**: Users had to manually start the `enx-api` backend server before running E2E tests, leading to:

- Extra manual steps in the testing workflow
- Forgotten backend startup causing confusing test failures
- Inconsistent test environments

**Changes**:

- Updated `playwright.config.ts` to manage multiple web servers:
  - Backend API server (`enx-api` on port 8090)
  - Frontend test fixtures server (`http-server` on port 8080)
- Configured health check endpoint: `http://localhost:8090/api/version`
- Set appropriate timeout (30s) for Go backend startup
- Enabled server reuse for faster iteration during development

**Configuration**:

```typescript
webServer: [
  {
    // Backend API server (enx-api)
    command: 'cd ../enx-api && go run .',
    url: 'http://localhost:8090/api/version',
    reuseExistingServer: !process.env.CI,
    timeout: 30000,
  },
  {
    // Frontend test fixtures server
    command: 'npx http-server e2e/test-fixtures -p 8080 --silent',
    url: 'http://localhost:8080',
    reuseExistingServer: !process.env.CI,
    timeout: 10000,
  },
]
```

**Benefits**:

- ✅ **Zero-config testing** - Just run `task test-e2e`, backend starts automatically
- ✅ **Automatic cleanup** - Backend stops after tests complete
- ✅ **Faster iteration** - Reuses existing server in development mode
- ✅ **Consistent environment** - Same backend setup for all developers
- ✅ **CI/CD ready** - Works in automated pipelines without manual setup

**Test Results**:

- **12 / 16 tests passing** with auto-started backend
- Backend successfully starts and responds within 30s timeout
- All non-translation tests pass (translation requires additional API keys)

**Updated Documentation**:

- Added "Automatic Backend Startup" section to `E2E_TESTING.md`
- Documented manual startup as alternative approach
- Clarified that translation tests require ECDICT (`ECDICT_DB_PATH`) configuration

---

## 2025-11-08: E2E Testing Local Test Pages & enableLearningMode Fix

**Agent**: GitHub Copilot
**Task**: Implement local test pages and fix Content Script activation for E2E tests

**Problem**: E2E tests were using external websites (BBC, InfoQ, Wikipedia) which were slow, unreliable, and had CORS/network issues. Additionally, `enableLearningMode` helper wasn't working in Playwright environment due to Chrome's "active tab" API limitations.

**Changes**:

- Added `http-server@14.1.1` as dev dependency for serving local test fixtures
- Created local test HTML pages in `e2e/test-fixtures/`:
  - `test-page.html` - Software development article (~200 words)
  - `typescript-page.html` - TypeScript introduction article
- Updated `playwright.config.ts` to auto-start `http-server` on port 8080
- Fixed `enableLearningMode` helper to work around Playwright's tab management:
  - Old approach: Opened popup and clicked "Enable Learning Mode" button (failed due to "active tab" query)
  - New approach: Opens popup in extension context, uses `chrome.tabs.query({})` to find target tab by URL, sends `enxRun` message directly to that tab's content script
- Updated all content script tests to use `localhost:8080` test pages
- Updated `manifest.json` to allow Content Script injection on localhost:
  - Added `"http://localhost:*/*"` and `"http://127.0.0.1:*/*"` to `matches` array
- Updated `E2E_TESTING.md` with:
  - Local testing setup documentation
  - Known limitations (API-dependent features)
  - Current test results (12/16 passing without API)
  - Instructions for running with full API support

**Root Cause Analysis**:

1. **Content Script Loading**: Content Script **was** loading correctly on localhost, confirmed by console message: `ENX Content script loaded`
2. **The Real Issue**: `chrome.tabs.query({ active: true, currentWindow: true })` in popup doesn't return the correct tab in Playwright environment
3. **Solution**: Bypass the "active tab" limitation by querying all tabs and finding by URL

**Test Results**:

- ✅ **12 / 16 tests passing** (75% success rate without API)
- ✅ Popup login tests: 4/4 passing
- ✅ Options page tests: 4/4 passing
- ✅ Content highlighting tests: 4/4 passing
- ❌ Content translation tests: 0/4 failing (require backend API for translation data)

**Key Improvements**:

- ✅ **Local test pages** - Fast, reliable, offline-capable testing
- ✅ **Fixed enableLearningMode** - Works correctly in Playwright environment
- ✅ **150 words highlighted** - Content Script successfully processes test page
- ✅ **No external dependencies** - Tests don't rely on external websites
- ⚠️ **API needed for translation** - 4 translation tests require running `enx-api` backend

**Benefits**:

- Faster test execution (no network latency)
- More reliable (no external site downtime)
- Offline testing capability
- Easier debugging (can modify test pages locally)
- Better understanding of Content Script lifecycle
- Clear documentation of API requirements

**Technical Details**:

```typescript
// Fixed enableLearningMode helper
export async function enableLearningMode(page: Page, extensionId: string) {
  const targetUrl = page.url()

  // Open popup to execute chrome.tabs API (only available in extension contexts)
  const popupPage = await page.context().newPage()
  await popupPage.goto(`chrome-extension://${extensionId}/popup.html`)

  // Find target tab by URL and send message directly
  const result = await popupPage.evaluate(async (url) => {
    const tabs = await chrome.tabs.query({})
    const targetTab = tabs.find(tab => tab.url === url)
    if (!targetTab?.id) return { success: false, error: 'Tab not found' }

    return await chrome.tabs.sendMessage(targetTab.id, { action: 'enxRun' })
  }, targetUrl)

  await popupPage.close()
  if (!result?.success) throw new Error(`Failed: ${result?.error}`)
}
```

---

## 2025-11-02: E2E Testing with Playwright for enx-chrome

**Agent**: GitHub Copilot
**Task**: Add comprehensive E2E testing infrastructure using Playwright

**Changes**:

- Installed `@playwright/test` v1.56.1 and Chromium browser
- Created `playwright.config.ts` with Chrome extension-specific configuration
- Created `e2e/fixtures.ts` with custom fixtures for extension testing
- Created `e2e/helpers.ts` with reusable test utilities
- Created 4 E2E test suites with 16 test cases:
  - `e2e/popup-login.spec.ts` - Login and authentication tests (4 tests)
  - `e2e/content-highlighting.spec.ts` - Word highlighting tests (4 tests)
  - `e2e/content-translation.spec.ts` - Translation popup tests (4 tests)
  - `e2e/options-page.spec.ts` - Options page configuration tests (4 tests)
- Updated `package.json` with E2E test scripts
- Updated `Taskfile.yml` with E2E testing tasks
- Created comprehensive `E2E_TESTING.md` documentation
- Updated `README.md` with E2E testing section

**Key Features Added**:

- ✅ **Extension Loading** - Custom fixtures load extension from `dist/` directory
- ✅ **Service Worker Extraction** - Automatically extracts extension ID from service worker
- ✅ **Test Helpers** - Reusable utilities for login, navigation, content script interaction
- ✅ **Comprehensive Coverage** - Tests for popup, content scripts, translation, and options
- ✅ **Visual Debugging** - UI mode and debug mode for easy troubleshooting
- ✅ **Artifacts** - Screenshots and videos on test failure

**Test Commands**:

- `task test-e2e` - Run E2E tests
- `task test-e2e-ui` - Run with Playwright UI
- `task test-e2e-debug` - Run in debug mode
- `task test-e2e-headed` - Run with visible browser
- `task test-all` - Run unit + E2E tests

**Benefits**:

- Automated testing of Chrome extension in real browser environment
- Tests cover entire user workflow (login, highlighting, translation, configuration)
- Reduces manual testing effort
- Catches regressions early
- Provides confidence for refactoring and feature additions
- CI/CD ready (with example GitHub Actions workflow)

---

## 2025-11-02: Auto-reload Setup with @crxjs/vite-plugin

**Agent**: GitHub Copilot
**Task**: Add automatic extension reloading for Chrome extension development

**Changes**:

- Installed `@crxjs/vite-plugin` for automatic hot reload
- Simplified `vite.config.ts` by removing custom manifest handling
- Updated `manifest.json` to use source file paths (TypeScript)
- Updated `TASKFILE_README.md` with auto-reload documentation

**Key Improvements**:

- ✅ **True hot reload** - Extension auto-reloads in Chrome when code changes
- ✅ **Simplified config** - Removed 50+ lines of custom build logic
- ✅ **Better DX** - No more manual extension refresh in most cases
- ✅ **Automatic handling** - Icons, manifest, and assets automatically processed

**Benefits**:

- Significantly faster development iteration
- No need to manually click reload button in chrome://extensions
- Automatic manifest.json synchronization
- Better error messages during development

---

## 2025-11-02: Taskfile Setup for enx-chrome

**Agent**: GitHub Copilot
**Task**: Add Taskfile for Chrome extension development

**Changes**:

- Created `enx-chrome/Taskfile.yml` with comprehensive task definitions
- Created `enx-chrome/TASKFILE_README.md` with usage documentation

**Key Features Added**:

- `task dev` - Start development server with hot reload
- `task build` - Build extension for production
- `task pack` - Create distributable zip for Chrome Web Store
- `task test` - Run tests
- `task lint` - Lint code
- `task format` - Format code with Prettier
- `task check` - Run all checks (lint, format, test)
- `task setup` - Complete setup (install + build)
- `task reload` - Rebuild and remind to reload extension
- `task open-chrome` - Open Chrome extensions page
- `task ci` - Complete CI/CD workflow (removed in #461; run `task ci:chrome` from the repository root, whose build is CI's `build:prod`)

**Benefits**:

- Consistent task interface across all projects (enx-api, enx-chrome)
- Simplified development workflow for Chrome extension
- Easy packaging for Chrome Web Store distribution
- Better development experience with hot reload

---

## 2025-11-02: Taskfile Setup for enx-api

**Agent**: GitHub Copilot
**Task**: Add Taskfile for local non-container development

**Changes**:

- Created `enx-api/Taskfile.yml` with comprehensive task definitions
- Created `enx-api/.air.toml` for hot reload configuration
- Created `enx-api/TASKFILE_README.md` with usage documentation
- Fixed port binding error handling in `enx-api/enx-api.go`
- Updated `.gitignore` to exclude build artifacts and temporary files

**Key Features Added**:

- `task run` - Run application locally using `go run`
- `task dev` - Hot reload development mode with Air
- `task build` - Production build with version information
- `task build-dev` - Development build without version injection
- `task test` - Run tests
- `task test-coverage` - Run tests with coverage report
- `task fmt` - Format code
- `task vet` - Run go vet
- `task lint` - Run linters
- `task clean` - Clean build artifacts
- `task version` - Show version information
- `task deps` - Download dependencies
- `task migrate` - Run database migrations

**Files Modified**:

- `enx-api/enx-api.go` - Added proper error handling for port binding failures
- `.gitignore` - Added Air temporary files, coverage reports, and binary outputs

**Benefits**:

- Simplified local development workflow
- Hot reload for faster iteration
- Consistent task execution across team
- Better error handling when port is already in use
