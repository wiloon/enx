# Can the pipeline run Clerk sign-in e2e at a low, safe frequency? (#1482)

Research note, 2026-12-03. Documentation only: no product or test change. The owner decides whether to open the implementation issue from §Recommendation.

Evidence labels: **confirmed** (read in the repo or on a Clerk page, cited), **inferred** (derived from confirmed facts, reasoning shown), **unconfirmed** (no readable evidence).

## Answer in one paragraph

Yes. Clerk's Backend API limit that applies to us is the general per-instance limit, 100 requests per 10 seconds on a development instance, and the existing lane plus three new specs stays far below it (worst case about 30 per window with overlapping runs, typical under 5). The Frontend API per-IP limits (5 per 10 s for `POST /v1/sign_ins` and `POST /v1/sign_ups`, 3 per 10 s for the attempt endpoints) are the tight ones, and a single sequential worker per lane stays under them. Run the three new specs nightly only, on fresh `+clerk_test` users, and make a `429` a visible skip. OAuth stays manual.

## 0. Baseline: what the lane already runs

| Fact | Evidence | Status |
|---|---|---|
| `hooks/nightly.sh` runs every `ci:*` task, then the whole enx-chrome suite, then the whole enx-ui suite, and is green only when each Playwright suite passed with nothing skipped. | `/home/wiloon/baton/hooks/nightly.sh:3-10`, `:39-46` | confirmed (Baton checkout readable) |
| `hooks/verify.sh` runs only the `*.spec.ts` files a change adds or edits (minus the issue's E2E gate), after `task ci:changed`; CI itself does not run Playwright. | `/home/wiloon/baton/hooks/verify.sh:3-5`, `:20-36` | confirmed |
| `hooks/e2e.sh` exits 2 without a `sk_test_` key in `enx-ui/.env.local` or without `E2E_CLERK_USER_EMAIL`, so under the hooks a signed-in spec cannot silently skip for missing credentials. enx-ui runs with `CI=1`, `--retries=0`, one worker; enx-chrome with `workers: 1` and no retries (its `retries` is 2 only when `CI` is set, and `e2e.sh` does not set it for enx-chrome). | `e2e.sh:39-44`, `:69`, `:74`; `enx-ui/playwright.config.ts:26-29`; `enx-chrome/playwright.config.ts:55,61,64` | confirmed |
| Signed-in specs sign in with `clerkSetup()` once per worker and `clerk.signIn({ emailAddress })` once per test, as `e2e+clerk_test@example.com`. enx-chrome uses a fresh persistent Chromium profile per test, so it signs in per test. | `enx-ui/e2e/fixtures.ts:31-65`; `enx-chrome/e2e/fixtures.ts:68-100`, `:115-176`; ADR-037 Decision 3 (`adr-037-e2e-testing-with-clerk-testing-tokens.md:52`) | confirmed |
| Fresh-user specs create a user with the Backend API and delete it afterwards, verifying the deletion. | `enx-chrome/e2e/new-user.ts:28-62`, `:68-89` | confirmed |
| Which signed-in specs actually ran (not skipped) in recent nightly or verify runs. | No Playwright report or nightly log was readable in this run. | **unconfirmed**. It holds by construction (`e2e.sh:39-44`), not by a report. |
| Number of signed-in tests. | `rg` finds about 133 `test(` lines in non-homelab enx-chrome specs and 116 in enx-ui specs (static lines only; loops and `describe`-generated cases are not counted). Not every test signs in. | Used below as an **upper bound** of 249 sign-ins per full run. |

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
| Bot detection or `429` on automated test traffic. | `rg` over docs, e2e specs, `E2E_TESTING.md` and the commit subjects found no such record. ADR-037 lists "network, rate limiting" only as a risk (`:40`). The only "handshake" hit is a comment that a fresh dev-instance browser may take Clerk's handshake redirect (`enx-ui/e2e/ui-language.spec.ts:44-45`), which is expected behaviour. | No automated-test-traffic failure is on record; "none has happened" is **unconfirmed** (no reports readable). |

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

1. **Testing Token** ([overview](https://clerk.com/docs/guides/development/testing/overview)): bypasses bot detection only (sign-up protections such as "Challenge suspicious sign-ups", sign-in "minimum ClerkJS version"). It does **not** bypass rate limits. Short-lived, no number given. Works in development and, since 2025-08-19, production ([changelog](https://clerk.com/changelog/2025-08-19-production-testing-tokens)); production does not support code-based methods. `clerkSetup()` makes one Backend API call (`createTestingToken`), wrapped in a retry that honours `Retry-After` on 408/429/5xx, 5 tries, capped at 30 s (`clerk/javascript` `packages/testing/src/common/setup.ts`, `main`). The dev instance has CAPTCHA on (`captcha_enabled: true`, Turnstile, `smart`; see §3), so a raw `/sign-up` submission needs the token injected: `clerk.signIn` does that itself, a spec that fills the form by hand must call `setupClerkTestingToken({ page })`.
2. **Sign-in ticket** (what `clerk.signIn({ emailAddress })` uses): two Backend API calls, `GET /v1/users?email_address=…` then `POST /v1/sign_in_tokens` (`expiresInSeconds: 300`), then a browser-side ticket sign-in (`clerk/javascript` `packages/testing/src/playwright/helpers.ts`, `main`). It skips first-factor verification only; MFA and session tasks still apply ([test against production](https://clerk.com/docs/guides/development/testing/test-against-production)). **Test user requirements:** no MFA, no pending session task. Dev instance today: `second_factors: []`, `mfa.required: false`, authenticator app, backup code and passkey disabled (§3), so `e2e+clerk_test@example.com` and any fresh user qualify. That the ticket sign-in is one `POST /v1/sign_ins` (Create SignIn, 5 per 10 s) is **inferred** from the helper, not read on a Clerk page.
3. **Test mode email code** (dev instance, on by default): any `+clerk_test` address, code `424242`, no email sent. Confirmed on for the dev instance (`test_mode: true`, §3).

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
| **C. Extension-initiated sign-in (ADR-020).** In a fresh profile, trigger the extension's sign-in (opens `/sign-in?src=extension`, records `originTabId`/`loginTabId`, `background.ts:1370-1410`), `clerk.signIn` in that tab, then navigate that tab to `/extension/connected` (the page the real flow redirects to, `sign-in/[[...sign-in]]/page.tsx:14`). | The login tab is closed, the origin tab is active and its window focused (`chrome.tabs.get`, `chrome.windows.get`), per ADR-020 and `background.ts:1415-1470`. | The extension-initiated sign-in check | Probably. Whether the programmatic ticket sign-in lands on `/extension/connected` by itself or needs the explicit navigation is **unconfirmed**. The `chrome.notifications` toast is not observable and stays manual. |
| **D. OAuth (Google, GitHub).** | None. | Stays manual. | No: the providers' own bot defences and terms are outside Testing Tokens, and the dev instance's OAuth uses shared development credentials. |

## 4. A frequency and shape that stays within the limits

### Per-run call counts

Per sign-in (`clerk.signIn`): 2 Backend API calls, 1 Frontend API Create SignIn (inferred). Per worker start: 1 Backend API call. Per fresh user (`freshUsers`): create 1, delete 1, verify-gone 1, plus its own sign-in 2.

| Job | Backend API per run | Frontend API (per IP) |
|---|---|---|
| Existing nightly, enx-chrome (1 worker, 1 sign-in per test) | at most 133 × 2 + 1 = 267 | at most 133 Create SignIn |
| Existing nightly, enx-ui (1 worker, per-test sign-in; `CI=1`) | at most 116 × 2 + 1 = 233 | at most 116 Create SignIn |
| Pre-push verify | 2 per signed-in test of the changed specs, typically under 40 | same count |
| New A | 0 | 1 Create SignUp |
| New B | 1 (lookup for cleanup) + 1 delete + 1 verify = 3 | Create SignUp 1, `prepare_verification` 1, `attempt_verification` 1 |
| New C (fresh user) | 3 + 2 = 5 | Create SignIn 1 |

The 249-sign-in figure counts every static `test(` line as a signed-in test, so it overstates (§0).

### Burst per window

A worker signs in once per test, and a test (browser launch, page load, assertions) takes seconds to minutes, not milliseconds. Assume the pessimistic floor of one signed-in test per 3 s per worker.

- **Backend API (instance, 10 s window).** Per worker: 2 calls per 3 s, about 7 per window. Lanes that can overlap on the one dev instance (shared secret key): nightly enx-chrome or enx-ui (the hook runs them one after the other, `nightly.sh:39-46`), a pre-push enx-chrome verify, a pre-push enx-ui verify, and an owner's local run. Four workers: about 27 per window. A local enx-ui run uses Playwright's default worker count (`playwright.config.ts:29`); at 8 workers that lane alone is about 53. New jobs add at most 5 calls in one run (C), spread over its duration. **Busiest-window combined total: about 27 to 60, against the development limit of 100 per 10 s.** Typical is far lower, since real tests last longer than 3 s.
- **Fixture retries.** `signedIn` in enx-chrome retries a failing sign-in with intervals 1, 2, 5 s up to 60 s (`fixtures.ts:150`): at most about 14 attempts, 28 Backend API calls over 60 s, about 5 per window for that one worker. Playwright retries are 0 under the hooks. `clerkSetup()` retries up to 5 times inside the SDK.
- **`clerkSetup()` per worker.** One call per worker start, and again whenever Playwright restarts a worker after a failed test. Negligible.
- **Frontend API (IP, 10 s window).** All lanes run from the ser8 IP. Create SignIn: one per test per worker, about 1 to 4 per window for the four lanes at the 3 s floor, against 5. This is the tightest margin, which is why enx-ui must keep `workers: 1` in the hooks (it does: `CI=1`) and why a local default-worker run can exceed it by itself. New B uses Create SignUp 1, `prepare_verification` 1 and `attempt_verification` 1 within a few seconds, against 5, 5 and 3.
- **Daily total.** One nightly full run: at most about 500 Backend API calls (267 + 233) plus 30 for the new specs. Pre-push verifies: assume up to 10 pushes per day with about 5 signed-in tests each, 100 calls. **About 630 per day at the upper bound.** A Clerk daily Backend API limit is not documented on the page; none applies.

### Sign-in once per run with a reused storage state

Possible only for enx-ui web tests (a Playwright `storageState` after one `clerk.signIn`), which would cut enx-ui to 2 Backend API calls per run. It does not apply to enx-chrome: ADR-037 Decision 3 requires a fresh persistent profile per test (`launchPersistentContext('')`, `fixtures.ts:85`) and the extension must sync the session. The Backend API margin is already large, so this is not recommended now; it is the lever if the limits are ever approached.

### Which runs carry the new specs; test user

- **Nightly only.** Not on every PR and not in the pre-push verify beyond a changed spec being re-run by the existing `verify.sh` rule. Every PR would add the new Frontend API calls to a shared IP for a check that changes rarely.
- **No dedicated test user.** A and B create no user or create-and-delete their own; C uses `freshUsers` (a unique `+clerk_test` user per run, deleted after), so the shared `e2e+clerk_test@example.com` is untouched. With `single_session_mode: true` a separate user also avoids two contexts competing for one user's session.
- **Instance:** the existing development instance. A separate test instance is not needed at this volume.

### `429` handling and reporting

1. SDK calls with their own retry (`clerkSetup()`) already honour `Retry-After`. For `clerk.signIn`, `createUser`/`deleteUser` and the sign-up form, one retry after `Retry-After` (cap 30 s), no loop.
2. A second `429` in the same run trips a per-worker circuit breaker: remaining Clerk-dependent new specs stop calling Clerk and `test.skip(true, 'Clerk rate-limited (429): <endpoint>, retry-after <n>s')`. Existing signed-in specs keep their current behaviour.
3. A skip is **not** a pass: `nightly.sh:8-9`, `:44` treats any skipped test as non-green and the final line reports the counts, so the night is red with the missed check named by its skip reason. The next night reruns it. A `429` never turns into a retry storm and never into a silent green.
4. The cleanup (`deleteUsers`) still runs after a `429`; a failed cleanup fails the test (existing behaviour, `new-user.ts:86-88`), so a leaked user is visible.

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

Expected Clerk calls per run: Backend API 8 (B 3, C 5), Frontend API about 6 (Create SignUp 2, `prepare_verification` 1, `attempt_verification` 1, Create SignIn 1, plus the sign-in page loads). Per window the new specs add at most 5 Backend API and 3 Frontend API calls on top of the existing lane's 27 to 60 (limit 100) and 1 to 4 (limit 5). Per day: 8 added to about 630 (upper bound). Apply the §4 `429` rule.

Moves out of the owner's verification queue: the #1203 Chinese validation error and email-code step, and the extension-initiated sign-in tab handling. Stays manual: OAuth, and the `chrome.notifications` toast. Open before building, to be settled by a first spec run: whether `/sign-up` renders the email field in dev, which input gives a server-side validation error, and whether C needs the explicit `/extension/connected` navigation. Owner decisions: keep email sign-up on in dev, and revise ADR-048 Decision 7.
