# Can the pipeline run Clerk sign-in e2e at a low, safe frequency? (#1482)

Research note, 2026-12-03. Documentation only: no product or test change. The owner decides whether to open the implementation issue from §Recommendation.

Evidence labels: **confirmed** (read in the repo or on a Clerk page, cited), **inferred** (derived from confirmed facts, reasoning shown), **unconfirmed** (no readable evidence).

## Answer in one paragraph

Yes, at nightly frequency. Clerk's Backend API limit that applies to us is the general per-instance limit, 100 requests per 10 seconds on a development instance. Scheduled runs are one worker at a time (the shared repository lock), about 15 calls in the busiest window; with three manual runs overlapping, about 86. The Frontend API per-IP limits (5 per 10 s for `POST /v1/sign_ins` and `POST /v1/sign_ups`, 3 per 10 s for the attempt endpoints) are the tight ones: one worker stays under them, two same-IP workers at a fast pace can exceed them. `/v1/client` has no documented limit and already answered `429` in two nightly runs (2026-11-07, 2026-11-08), so the margin there is unknown. Run the three new specs nightly only, on fresh `+clerk_test` users, and make a `429` a named failure. OAuth stays manual.

## 0. Baseline: what the lane already runs

| Fact | Evidence | Status |
|---|---|---|
| `hooks/nightly.sh` runs every `ci:*` task, then the whole enx-chrome suite, then the whole enx-ui suite, and is green only when each Playwright suite passed with nothing skipped. | `/home/wiloon/baton/hooks/nightly.sh:3-10`, `:39-46` | confirmed (Baton checkout readable) |
| `hooks/verify.sh` runs only the `*.spec.ts` files a change adds or edits (minus the issue's E2E gate), after `task ci:changed`; CI itself does not run Playwright. | `/home/wiloon/baton/hooks/verify.sh:3-5`, `:20-36` | confirmed |
| `hooks/e2e.sh` exits 2 without a `sk_test_` key in `enx-ui/.env.local` or without `E2E_CLERK_USER_EMAIL`, so under the hooks a signed-in spec cannot silently skip for missing credentials. enx-ui runs with `CI=1`, `--retries=0`, one worker; enx-chrome with `workers: 1` and no retries (its `retries` is 2 only when `CI` is set, and `e2e.sh` does not set it for enx-chrome). | `e2e.sh:39-44`, `:69`, `:74`; `enx-ui/playwright.config.ts:26-29`; `enx-chrome/playwright.config.ts:55,61,64` | confirmed |
| Signed-in specs sign in with `clerkSetup()` once per worker and `clerk.signIn({ emailAddress })` once per test, as `e2e+clerk_test@example.com`. enx-chrome uses a fresh persistent Chromium profile per test, so it signs in per test. | `enx-ui/e2e/fixtures.ts:31-65`; `enx-chrome/e2e/fixtures.ts:68-100`, `:115-176`; ADR-037 Decision 3 (`adr-037-e2e-testing-with-clerk-testing-tokens.md:52`) | confirmed |
| Fresh-user specs create a user with the Backend API and delete it afterwards, verifying the deletion. | `enx-chrome/e2e/new-user.ts:28-62`, `:68-89` | confirmed |
| Nightly baseline: do signed-in specs run and pass. | Baton nightly logs are readable at `~/.local/state/baton/logs/wiloon/enx/*-nightly.log` (21 files, 2026-10-31 to 2026-12-02). In `2026-12-02-110105-nightly.log`: the signed-in extension test `invite-link.spec.ts:52` ran (`:14491`) and the enx-chrome suite ended `146 passed (19.2m)` (`:14758`), about 7.9 s per test; the enx-ui web suite then ran 106 tests with one worker (`:14761`) and ended `5 failed` (`:16398`, layout specs `app-home`, `help`; no Clerk error read in those lines). So signed-in extension specs ran and passed that night. | **confirmed** for 2026-12-02. Other nights: only the three log locations cited in §1 were read; a scan of every log for `429` and suite totals was refused by the shell in this run (`Permission to use Bash has been denied`), so the count of nights with a `429` is **unconfirmed**. |
| Number of tests per nightly run. | The 2026-12-02 log: 146 enx-chrome tests (`:14758`), 106 enx-ui tests (`:14761`). Not every test signs in. | **confirmed** counts; used below as an **upper bound** of 252 sign-ins per full run (one per test). One test can sign in more than once: `invite-link.spec.ts:52` creates three users and signs in four times (`:56-58`, `:61`, `:79`, `:94`, `:104`). |

Not covered today, and what this note scopes to:

- `enx-ui/e2e/auth.spec.ts:114-126` opens `/sign-up/verify-email-address` with no sign-up in progress and asserts only the language and that the widget mounts.
- `enx-chrome/e2e/popup-login.spec.ts:70-89` checks the popup after a ticket sign-in that the fixture already synced.
- Neither submits a real `/sign-up` form, reaches the email-code step, or starts a sign-in from the extension (ADR-020, `background.ts:1370-1470`).

## 1. What went wrong before

| Past trouble | Cause | Status |
|---|---|---|
| Whole enx-chrome suite failing after the Clerk migration (ADR-037 Context, `:13-18`): fake Cognito login, extension pointed at homelab, content script not on the test page, stale popup copy. | Four independent product/test-setup causes. None was a Clerk limit. | confirmed |
| #743: a sign-in rewrites Clerk cookies several times; one client reload per cookie change "gets rate-limited". Fixed by `coalescedSync` in c3bd6fa (2026-11-08). | Extension traffic, not test traffic: a burst of client reloads from the product (`enx-chrome/src/lib/coalescedSync.ts:1-4`). Which Clerk limit answered is not recorded: the commit message is empty and Clerk's rate-limit page lists no client-reload row. | confirmed as the class; the exact limit is **unconfirmed** |
| `clerk.signIn` "fails now and then with an empty 'Failed to sign in' error"; the fixture retries it for up to 60 s (`enx-chrome/e2e/fixtures.ts:135-150`, commit 881a5d1). | Cause not recorded. Nothing in the repo ties it to a `429`. | **unconfirmed** |
| `clerkSetup()` failure "wrapped without the status or code the SDK retries"; the enx-ui fixture retries once when the wrapped error has no `status` (`enx-ui/e2e/fixtures.ts:36-49`). | A failure with no HTTP status, so a network-level fault rather than an answered `429`. The exact fault is not recorded. | **unconfirmed** |
| Email-based Backend API user creation rejected (#467). | Dev instance was social-only; fixed by enabling email sign-up in dev (`docs/agents/contributions.md:92`). A configuration cause. | confirmed |
| `401` on every signed-in extension test after an extension ID change. | `azp` allow-list, "not the tests being broken" (ADR-037 Consequences, `:61`). | confirmed |
| **`429` on automated test traffic: it has happened.** | `2026-11-07-033005-nightly.log:42-44`: `[Clerk Testing] FAPI request failed with status 429 after 4 attempts` on `GET /v1/client`, `retry-after: 6`, body `too_many_requests`. `2026-11-08-033703-nightly.log:193-195`: the same, printed right after the signed-in test `invite-link.spec.ts:52` started (`:191`). The message comes from the `@clerk/testing` route handler that retries FAPI calls 4 times in about 3.5 s without reading `Retry-After` (§2), then hands the `429` to the app. | **confirmed** that `/v1/client` returned `429` during nightly tests, with a 6 s retry delay. The limit's size and scope, and which test or burst triggered it on 11-07 (the log line follows a `learning mode` line, no test name), are **unconfirmed**. Whether the 11-08 `coalescedSync` fix (#743) removed it for the product is **unconfirmed**; the later nights were not scanned (see §0). |
| Bot detection on automated test traffic. | Nothing in docs, specs, `E2E_TESTING.md` or commit subjects. ADR-037 lists "network, rate limiting" only as a risk (`:40`). The only "handshake" hit is a comment that a fresh dev-instance browser may take Clerk's handshake redirect (`enx-ui/e2e/ui-language.spec.ts:44-45`), which is expected. | No bot-detection failure is on record; "none has happened" is **unconfirmed**. |

## 2. Clerk's limits that apply to us

Source for every number below: [Rate limits](https://clerk.com/docs/guides/how-clerk-works/system-limits), read 2026-12-03.

| Surface | Limit as Clerk documents it | Scope |
|---|---|---|
| Frontend API: Create SignIn `/v1/sign_ins` | 5 per 10 s | per user, identified by IP |
| Frontend API: Create SignUp `/v1/sign_ups` | 5 per 10 s | per IP |
| Frontend API: Attempt SignIn `/v1/sign_ins/attempt_(first\|second)_factor` | 3 per 10 s | per IP |
| Frontend API: Attempt SignUp `/v1/sign_ups/attempt_verification` | 3 per 10 s | per IP |
| Backend API, general (includes GET) | development 100 per 10 s; production 1000 per 10 s | per instance, identified by Secret Key |
| Backend API, `sign_in_tokens`, `users`, `testing_tokens` | no own row, so the general limit applies | per instance |
| Backend API, user PATCH/PUT | 10 per 10 s per user | not used by e2e |
| `429` | carries a `Retry-After` header | |

The page lists no Frontend API row for `prepare_verification` or client reloads, and no development-instance user cap. Development email delivery has its own caps ([test emails and phones](https://clerk.com/docs/guides/development/testing/test-emails-and-phones)): 100 emails and 20 SMS per calendar month, and 50 (workspace under 7 days old) or 100 recipients per day, error `dev_daily_email_recipient_limit_exceeded`. Messages to test addresses do not count.

Three mechanisms, kept apart:

1. **Testing Token** ([overview](https://clerk.com/docs/guides/development/testing/overview)): bypasses bot detection only (sign-up protections such as "Challenge suspicious sign-ups", sign-in "minimum ClerkJS version"). It does **not** bypass rate limits. Short-lived, no number given. Works in development and, since 2025-08-19, production ([changelog](https://clerk.com/changelog/2025-08-19-production-testing-tokens)); production does not support code-based methods. `clerkSetup()` makes one Backend API call (`createTestingToken`), wrapped in a retry on 408/429/500/502/503/504: 1 try plus 5 retries, delay `1000·2^n` plus jitter, raised to `Retry-After` when longer, capped at 30 s per wait (`@clerk/testing@2.3.10`, the version both apps pin in `package.json`: [`common/setup.ts` L8-46](https://github.com/clerk/javascript/blob/%40clerk/testing%402.3.10/packages/testing/src/common/setup.ts), call at L88-91; line numbers read by hand, about ±2). Separately, the Playwright route that adds the Testing Token to every FAPI call (`/v1/*`, including `/v1/client`) retries `429/502/503/504` 3 times (4 tries, about 0.5, 1, 2 s plus jitter), does **not** read `Retry-After`, and returns the last `429` to the app ([`playwright/setupClerkTestingToken.ts` L14-17, L72-103](https://github.com/clerk/javascript/blob/%40clerk/testing%402.3.10/packages/testing/src/playwright/setupClerkTestingToken.ts)). Its total wait, about 3.5 s, is shorter than the 6 s `retry-after` seen in the logs (§1). The dev instance has CAPTCHA on (`captcha_enabled: true`, Turnstile, `smart`; see §3), so a raw `/sign-up` submission needs the token injected: `clerk.signIn` does that itself, a spec that fills the form by hand must call `setupClerkTestingToken({ page })`.
2. **Sign-in ticket** (what `clerk.signIn({ emailAddress })` uses): two Backend API calls, `GET /v1/users?email_address=…` then `POST /v1/sign_in_tokens` (`expiresInSeconds: 300`), then a browser-side ticket sign-in run by clerk-js in the page ([`playwright/helpers.ts` L110-155](https://github.com/clerk/javascript/blob/%40clerk/testing%402.3.10/packages/testing/src/playwright/helpers.ts), same tag). The two Backend API calls have no retry wrapper in that code, so one `429` there fails the sign-in with `Failed to sign in with email …`. It skips first-factor verification only; MFA and session tasks still apply ([test against production](https://clerk.com/docs/guides/development/testing/test-against-production)). **Test user requirements:** no MFA, no pending session task. Dev instance today: `second_factors: []`, `mfa.required: false`, authenticator app, backup code and passkey disabled (§3), so `e2e+clerk_test@example.com` and any fresh user qualify. That the ticket sign-in is one `POST /v1/sign_ins` (Create SignIn, 5 per 10 s) is **inferred** from the helper, not read on a Clerk page.
3. **Test mode email code** (dev instance, on by default): any `+clerk_test` address, code `424242`, no email sent. Confirmed on for the dev instance (`test_mode: true`, §3).

### Open-source comparison (CI frequency of Clerk sign-in e2e)

Read 2026-12-03 from the workflow files on `main`; the other repos named in the issue's search (`clerk-nextjs-app-quickstart` had no `.github/workflows`, `clerk-nextjs-demo-app-router`, `nextjs/saas-starter`) were not read, so they are **unconfirmed**.

| Repo and workflow | Trigger | What it tells us |
|---|---|---|
| [`clerk/clerk-playwright-nextjs` `e2e.yml`](https://github.com/clerk/clerk-playwright-nextjs/blob/main/.github/workflows/e2e.yml) (the demo the Clerk Playwright docs link to) | `workflow_dispatch` only | Clerk's own `@clerk/testing` Next.js example runs sign-in e2e on demand, never per push or per PR. |
| [`clerk/javascript` `ci.yml`](https://github.com/clerk/javascript/blob/main/.github/workflows/ci.yml) | `pull_request`, `merge_group` | Clerk runs its own integration matrix (about 27 legs) per PR, so high frequency is possible with their own instances; it does not say what a single shared dev instance tolerates. Whether those legs use `clerk.signIn` was not checked. |
| [`clerk/javascript` `e2e-staging.yml`](https://github.com/clerk/javascript/blob/main/.github/workflows/e2e-staging.yml) | `repository_dispatch`, `workflow_dispatch` | Staging e2e is capped: `max-parallel: 3`, `E2E_WORKERS: '2'`. The same instinct as one worker per lane. |
| [`clerk/javascript` `nightly-checks.yml`](https://github.com/clerk/javascript/blob/main/.github/workflows/nightly-checks.yml) | `schedule` (`0 7 * * *`), `workflow_dispatch` | One Next.js quickstart integration test once a day: the same nightly-only shape this note recommends. |

[Clerk's Playwright guide](https://clerk.com/docs/guides/development/testing/playwright/overview) gives no CI frequency or rate-limit guidance. So the open-source evidence supports "on demand or nightly, low parallelism"; it does not supply a number for a dev instance.

## 3. What an e2e can cover without a person

**Dev instance settings, as a fact** (`GET https://rational-deer-4450.clerk.accounts.dev/v1/environment`, fetched 2026-12-03; instance key from `enx-chrome/src/config/targets.ts:51-54`):

- `instance_environment_type: development`; `test_mode: true`; `single_session_mode: true`.
- `email_address`: enabled, **required**, `verify_at_sign_up: true`, verification `email_code`, `used_for_first_factor: false`. Password, username and phone: disabled.
- Social: `oauth_google` and `oauth_github` enabled. First factors: `oauth_github`, `oauth_google`, `ticket`. Sign-up mode `public`, progressive.
- CAPTCHA on (`turnstile`, `smart`); MFA not required; no second factors.

This is consistent with `docs/agents/contributions.md:92` (#467: email sign-up enabled in dev only) and **differs** from the 2026-10-04 text of ADR-048 Decision 7 (`adr-048-free-trial-ai-credits.md:52-55`), which records email sign-up and sign-in as closed in both instances. Email is not a first factor in dev, so email sign-in stays closed; email as a sign-up attribute is open. The production instance was not read (unconfirmed). Whether to revise the ADR is the owner's decision for the follow-up issue; this note does not settle it. Whether the `/sign-up` form renders an email field with this configuration is **unconfirmed** until a spec loads it.

| Proposed check | Observable result that retires the manual check | Retires | Feasible? |
|---|---|---|---|
| **A. Chinese validation error.** Set the language to `zh` (as `auth.spec.ts:116` does with `setChoice`), open `/sign-up`, call `setupClerkTestingToken`, submit the real form with an input Clerk rejects (e.g. a malformed email address). | The error text under the field equals the `zhCN` localisation string (`enx-ui/src/auth/clerk/index.tsx:38-48`), and `<html lang="zh">` holds. The exact input and string are pinned when the spec is written. | The #1203 "Chinese validation error on `/sign-up`" check | Yes, if the form renders the email field and the input fails server-side (**unconfirmed** until tried). No user is created. |
| **B. Email-code step.** Fill `/sign-up` with `e2e-signup-<uuid>+clerk_test@example.com`, submit, enter `424242` on the verification step. | The verification step renders (Chinese copy when `zh`), the code is accepted, and the signed-in header appears. The user is then deleted and absence verified (reuse `deleteUsers`, `new-user.ts:28-62`). | The #1203 "email-code step on `/sign-up`" check | Yes: test mode is on and email is a required, verified-at-sign-up attribute. The spec asserts the address contains `+clerk_test` before submitting, so a typo cannot spend the 100 emails/month dev quota. |
| **C. Extension-initiated sign-in (ADR-020).** In a fresh profile, trigger the extension's sign-in (opens `/sign-in?src=extension`, records `originTabId`/`loginTabId`, `background.ts:1370-1410`), `clerk.signIn` in that tab, then wait for the page itself to redirect to `/extension/connected` (`sign-in/[[...sign-in]]/page.tsx:14`) with `page.waitForURL`. | The product redirect happens, the login tab is closed, the origin tab is active and its window focused (`chrome.tabs.get`, `chrome.windows.get`), per ADR-020 and `background.ts:1415-1470`. | The extension-initiated sign-in check, **only if the redirect arrives by the product flow**. | Probably. Whether the programmatic ticket sign-in triggers that redirect is **unconfirmed**. If it does not, the spec must not `page.goto('/extension/connected')` and claim the full check: a `goto` would pass even with the sign-in redirect broken. In that case C covers only tab closure and origin refocus after arrival, and the automatic redirect after a real sign-in stays manual. The `chrome.notifications` toast is not observable and stays manual. |
| **D. OAuth (Google, GitHub).** | None. | Stays manual. | No: the providers' own bot defences and terms are outside Testing Tokens, and the dev instance's OAuth uses shared development credentials. |

## 4. A frequency and shape that stays within the limits

### Per-run call counts

Per sign-in (`clerk.signIn`): 2 Backend API calls, 1 Frontend API Create SignIn (inferred). Per worker start: 1 Backend API call. Per fresh user (`freshUsers`): create 1, delete 1, verify-gone 1, plus its own sign-in 2.

| Job | Backend API per run | Frontend API (per IP) |
|---|---|---|
| Existing nightly, enx-chrome (1 worker; 146 tests on 2026-12-02) | sign-ins only: at most 146 × 2 + 1 = 293. Fresh-user tests add 3 per user plus 2 per extra sign-in (`invite-link.spec.ts:52`: 3 users, 4 sign-ins = 17). Count of fresh-user tests **unconfirmed**; bound if every test used one fresh user: 146 × 5 + 1 = 731 | at most 146 Create SignIn, more where a test signs in again |
| Existing nightly, enx-ui (1 worker; 106 tests) | at most 106 × 2 + 1 = 213; bound with a fresh user per test 531 | at most 106 Create SignIn |
| `/v1/client` and other clerk-js traffic | none | **unknown**: no documented row, yet it answered `429` (§1). Calls per test not counted. |
| Pre-push verify (`verify.sh:35-36`: chrome specs, then ui specs, one `e2e.sh` at a time) | 2 per signed-in test of the changed specs, typically under 40 | same count |
| New A | 0 | 1 Create SignUp |
| New B | 1 (lookup for cleanup) + 1 delete + 1 verify = 3 | Create SignUp 1, `prepare_verification` 1, `attempt_verification` 1 |
| New C (fresh user) | 3 + 2 = 5 | Create SignIn 1 |

The 252-sign-in figure counts every test as signed-in, so it overstates sign-ins but understates tests that sign in more than once.

### Burst per window

**Who can overlap.** Scheduled runs cannot: `nightly.py:42` (`maintenance.admit_all`) and the pipeline tick (`tick.py:336`, `take_repository`) share the repository lock, so a nightly and a verify never run at once, and `verify.sh:35-36` runs enx-chrome then enx-ui, never both. Scheduled load is therefore **one worker at a time** (enx-chrome `workers: 1`, enx-ui `CI=1` one worker). **Manual runs can overlap** a scheduled run and each other: an owner's local `task` run, a hand-run `e2e.sh`. A local enx-ui run uses Playwright's default worker count (`playwright.config.ts:29`), for example 8. All lanes share one dev instance (one secret key) and one ser8 IP.

**Pace.** A worker signs in once per test, and a test takes seconds to minutes. Observed average on 2026-12-02: 19.2 min / 146 tests, about 7.9 s per enx-chrome test (§0). The pessimistic floor used below is one signed-in test per 3 s per worker; bursts are shorter still (see `invite-link` below).

- **Backend API (instance, 10 s window; limit 100, development).** Per worker at the floor: 2 calls per 3 s, about 7 per window. A burst inside one fresh-user test is larger: `invite-link.spec.ts:52` creates 3 users back to back (3 calls), and its cleanup deletes 3 users and verifies 3 gone (6 calls), so one worker can spend about 12 to 15 in a window. Scheduled load, one worker: **at most about 15**. With manual overlap: the scheduled worker (15), a manual enx-chrome run (15) and a manual default-worker enx-ui run of 8 workers at the floor (8 × 7 = 56): **about 86**, under 100 with a thin margin, and that needs all three at once. New specs add at most 5 calls (C) or 3 (B) in one window. Retry bursts: `signedIn` in enx-chrome retries a failing sign-in at 1, 2, 5 s then every 5 s up to 60 s (`fixtures.ts:135-150`), 2 calls per attempt, so up to about 8 in a window for that worker (replacing its normal calls, not added). Worker restarts after a failed test repeat `clerkSetup()`: 1 call each, up to 6 on a failing token call (§2). Negligible against 100.
- **Frontend API Create SignIn (per IP, limit 5 per 10 s as documented).** One per sign-in. One worker at the 3 s floor: at most 4 per window. At the observed pace: about 1 to 2. **Two workers on the same IP at the 3 s floor: 8 in 10 s, above 5.** So the limit can be exceeded only when runs overlap, i.e. manual runs, or a default-worker local enx-ui run by itself. This is why the hooks keep one worker and why manual signed-in runs must not start during a scheduled run (§4, 429 rule). Whether Clerk counts the ticket strategy against this row is inferred (§2). New B uses Create SignUp 1, `prepare_verification` 1 and `attempt_verification` 1 within a few seconds, against 5, none documented for `prepare_verification`, and 3.
- **`/v1/client` and the rest of clerk-js traffic: unknown.** No documented limit, but it returned `429` with `retry-after: 6` in nightly runs on 2026-11-07 and 2026-11-08 (§1). Its per-test call count was not measured, so no margin is stated. The new specs add page loads and one sign-in each; the mitigation is the `429` rule below, not a number.
- **Daily total.** One nightly full run: enx-chrome 293 + enx-ui 213 = about 506 Backend API calls at the sign-in-only count; with every test on a fresh user the bound is 731 + 531 = 1,262. New specs add 8. Pre-push verifies: assume up to 10 pushes per day with about 5 signed-in tests each, 100 calls. **About 600 per day expected, 1,370 at the extreme bound.** A Clerk daily Backend API limit is not documented on the page; none is known.

### Sign-in once per run with a reused storage state

Possible only for enx-ui web tests (a Playwright `storageState` after one `clerk.signIn`), which would cut enx-ui to 2 Backend API calls per run. It does not apply to enx-chrome: ADR-037 Decision 3 requires a fresh persistent profile per test (`launchPersistentContext('')`, `fixtures.ts:85`) and the extension must sync the session. The Backend API margin is already large, so this is not recommended now; it is the lever if the limits are ever approached.

### Which runs carry the new specs; test user

- **Nightly only.** Not on every PR and not in the pre-push verify beyond a changed spec being re-run by the existing `verify.sh` rule. Every PR would add the new Frontend API calls to a shared IP for a check that changes rarely.
- **No dedicated test user.** A and B create no user or create-and-delete their own; C uses `freshUsers` (a unique `+clerk_test` user per run, deleted after), so the shared `e2e+clerk_test@example.com` is untouched. With `single_session_mode: true` a separate user also avoids two contexts competing for one user's session.
- **Instance:** the existing development instance. A separate test instance is not needed at this volume.

### `429` handling and reporting

The rule is per Clerk call in the new specs, so it holds for whichever test hits the limit, including the last one of a run.

1. `clerkSetup()` already honours `Retry-After` up to 30 s (§2). The `@clerk/testing` route retries FAPI `429` only about 3.5 s and ignores `Retry-After` (§2), so the specs add their own step: on a `429` from `clerk.signIn`, `createUser`/`deleteUser` or the sign-up form, read `Retry-After`. If it is at most 30 s, wait that long and retry that one call once, no loop. If it is longer, do not wait: the check is **deferred** to the next nightly run and ends as below, so the retry never comes earlier than the header allows.
2. A second `429` in the same run, or a `Retry-After` over 30 s, ends that check: it **fails** (not skips) with `Clerk rate-limited (429): <check name>, <endpoint>, retry-after <n>s`, and the remaining new Clerk-dependent specs of that worker fail fast with the same text instead of calling Clerk. Existing signed-in specs keep their current behaviour.
3. Fail, not skip: `nightly.sh:8-9`, `:44` already treat a skip as non-green, but a failure is the stronger signal and Playwright prints the failing title and error. Where the owner sees it: the full text (check name, endpoint, retry delay) is in the nightly log, as in the `429` lines of §1. The notification carries only the last non-empty line of the hook output (`nightly.py:32-35`), which is the pass/fail counts, so the name is **not** in the notification today. Printing the failed check titles as the last line of `nightly.sh` is a small change the implementation issue should include; until then the owner opens the log.
4. The cleanup (`deleteUsers`) still runs after a `429`; a failed cleanup fails the test (existing behaviour, `new-user.ts:86-88`), so a leaked user is visible. The next night reruns the check. A `429` never turns into a retry storm and never into a silent green.
5. Manual signed-in runs must not start while a scheduled run holds the lock (§4, burst); that is the only overlap this rule cannot prevent.

## 5. What ser8 needs

- The dev `CLERK_SECRET_KEY` (`sk_test_…`) in the runner's `enx-ui/.env.local`: already required by `e2e.sh:35-39`. The Testing Token is fetched from it at runtime; no new secret.
- `E2E_CLERK_USER_EMAIL`: already required (`e2e.sh:40-44`).
- Outbound HTTPS to `rational-deer-4450.clerk.accounts.dev` (Frontend API), `api.clerk.com` (Backend API) and Cloudflare Turnstile's script (the sign-up form loads it; the Testing Token bypasses the challenge, the script still loads). No inbound network.
- **Instance:** the existing development instance. Prerequisite owner decision: email sign-up stays enabled in dev (currently on, see §3), and the ADR-048 Decision 7 wording is reconciled.

## Recommendation

Add three nightly-only specs on the development instance, all through `@clerk/testing` and fresh `+clerk_test` users, with no change to product code and no auth bypass (ADR-037 option A stays rejected):

1. **A** Chinese validation error on a real `/sign-up` submission (`enx-ui/e2e`).
2. **B** `/sign-up` email-code step completed with `424242` and the user deleted afterwards (`enx-ui/e2e`).
3. **C** extension-initiated sign-in closing the login tab and refocusing the origin tab (`enx-chrome/e2e`).

Expected Clerk calls per run: Backend API 8 (B 3, C 5), Frontend API about 6 (Create SignUp 2, `prepare_verification` 1, `attempt_verification` 1, Create SignIn 1, plus the sign-in page loads). Per window the new specs add at most 5 Backend API and 3 Frontend API calls on top of the scheduled lane's about 15 (about 86 with three manual runs overlapping; limit 100) and at most 4 Create SignIn (limit 5; above it only with overlapping same-IP workers). `/v1/client` margin: unknown. Per day: 8 added to about 600 expected (1,370 extreme bound). Apply the §4 `429` rule (named failure, one `Retry-After`-respecting retry, no manual signed-in runs during a scheduled run).

Moves out of the owner's verification queue: the #1203 Chinese validation error and email-code step, and the extension-initiated sign-in tab handling after arrival on `/extension/connected` (the automatic redirect after sign-in leaves the queue only if C observes it by `waitForURL`, see §3 C). Stays manual: OAuth, and the `chrome.notifications` toast. Open before building, to be settled by a first spec run: whether `/sign-up` renders the email field in dev, which input gives a server-side validation error, and whether C needs the explicit `/extension/connected` navigation. Owner decisions: keep email sign-up on in dev, and revise ADR-048 Decision 7.
