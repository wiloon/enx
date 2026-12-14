# Testing reference

The rules every change follows (red-green-refactor, prove the red, one test per behaviour, what jsdom can't see) are in [AGENTS.md](../../AGENTS.md) §Tests. This file is the reference behind them.

## Picking a test type

| What changed | Test | Why |
|---|---|---|
| Pure logic: no I/O, no DOM | Unit | Fast and isolated |
| DOM structure, rendered text, event handling | Unit (jsdom) | jsdom builds the DOM and fires events |
| Layout, positioning, overflow, scrollbars, colour, animation | Playwright | jsdom computes no layout and paints nothing: a card gray-on-gray or a scrollbar flashing passes every jsdom test. Sign-in-free component tests for this are planned in #158 |
| Domain service (enx-api) | Unit on fakes | The service takes its repositories as interfaces |
| Repository, SQL | Integration (`//go:build integration`) | Needs the real schema |
| Full HTTP request flow | Integration | Handler, service and repo together |
| Extension behaviour across content script, background and side panel | Playwright e2e | Needs the real extension context |

When a unit test is enough, start there; add Playwright when the behaviour is something only a real browser can show.

Layout logic can still be unit-tested by injecting the geometry: `enx-chrome/src/lib/__tests__/overlayPositioning.test.ts` runs Floating UI on a fake platform. That locks the decision (flip or shrink) but not what the user sees.

## Where tests live

Next to the code, in a `__tests__/` directory beside the file under test (`src/lib/__tests__/`, `src/components/__tests__/`, …). Go tests sit beside their package as `*_test.go`; integration tests carry `//go:build integration`. Playwright specs are in each sub-project's `e2e/`.

## Commands

Each sub-project's `Taskfile.yml` and `package.json` are the source of truth. The usual entry points:

| Sub-project | Runner | Unit | One test | Other |
|---|---|---|---|---|
| enx-api | `go test` | `task test` | from `enx-api/`: `go test -v . -run '^TestName$'` (root package) or `go test -v ./path/to/pkg -run '^TestName$'`; add `-tags=integration` for a file with `//go:build integration` | `task test-integration`, `task test-coverage`, `task test-pkg PKG=./enx`; see `enx-api/docs/TESTING.md` |
| enx-chrome | Jest | `pnpm test` | from the repo root: `pnpm --dir enx-chrome exec jest --runTestsByPath '<path>' --reporters=default --verbose -t '<name pattern>'` | `pnpm build:e2e && pnpm test:e2e`; pipeline: `pnpm test:e2e:ci`; see `enx-chrome/E2E_TESTING.md` |
| enx-ui | Jest | `pnpm test` | from the repo root: `pnpm --dir enx-ui exec jest --runTestsByPath '<path>' --reporters=default --verbose -t '<name pattern>'` | `pnpm test:e2e`; pipeline: `pnpm test:e2e:ci` |

### Selecting one test

- **Jest path.** Write the path relative to the sub-project and quote it. `--runTestsByPath` matches the exact file, so the parentheses and brackets of Next.js route groups and dynamic segments (`src/app/(default)/__tests__/pricing.test.tsx`) need no escaping. Without it, Jest reads the argument as a regex.
- **Jest `-t`.** It is a regex over the full test name, enclosing `describe` names included. Anchor it (`'^Pricing page renders the plans$'`) and escape regex metacharacters in the name (`\(`, `\.`) to select exactly one test. Leave `-t` out to run the whole file.
- **enx-chrome `pnpm test`** runs `node --test` scripts (`enx-fake-ai`, `scripts/__tests__`) before Jest. Those are not Jest tests; for one Jest test use `pnpm exec jest` as above.
- **Go.** `-run` is also a regex: anchor it with `^…$`. A file tagged `integration` is invisible without `-tags=integration`.

### Recognizing a run that executed nothing

`[no tests to run]` (Go), `No tests found` (Jest), and a Jest run where every test is skipped all mean zero tests executed. Read the output before you count a run as red or green: the test you named must appear as `PASS`/`FAIL` (Go) or as `✓`/`✕` in the Jest `--verbose` output (it lists skipped tests as `○ skipped`). The Jest summary has counts only, no names: use it to confirm exactly one test ran, e.g. `Tests: 17 skipped, 1 passed, 18 total`. This repo's Jest config prints only the summary unless you pass `--reporters=default`, so keep that flag in the command.

## CI checks

Each of the six workflow-specific `ci:*` tasks (`ci:scripts`, `ci:api`, `ci:ui`, `ci:chrome`, `ci:copied-files`, `ci:duplicates`) in the root `Taskfile.yml` runs the code checks of one CI workflow, in the workflow's step order and with its flags. `ci:changed` is not one of them: it selects and runs those tasks by path filter. CI runs jobs of a workflow (for example the API lint and test jobs) independently, while the local task runs them in sequence. A check added to a workflow must be added to its task, and the other way round.

```bash
# Every CI code check, stopping on the first failure
task ci

# One workflow at a time
task ci:scripts       # ci-scripts.yml: tests of the .github scripts
task ci:api           # enx-api-ci.yml: vet, vet with the integration tag, test with the integration tag, golangci-lint (default then integration tags)
task ci:ui            # enx-ui-ci.yml: install, typecheck, lint, test, plus a local build
task ci:chrome        # enx-chrome-ci.yml: install, typecheck, lint, test, build:prod
task ci:copied-files  # copied-files.yml
task ci:duplicates    # duplicates.yml: no new duplicated code against BASE

# Only the tasks the branch needs: commit, fetch, then select by path filter
git fetch origin main
task ci:changed                  # BASE defaults to origin/main
task ci:changed BASE=origin/main
```

- `ci:changed` reads each workflow's `on.pull_request.paths` filter and diffs `BASE...HEAD`. Only **committed** changes count; uncommitted and untracked files are ignored. It does not fetch, so a stale `origin/main` selects from a stale base. It prints BASE, HEAD and their merge-base first.
- Container image builds (enx-api `build/docker-build.sh`, enx-ui CNB build and smoke test) are CI-only because they need Docker. `ci:ui` runs `pnpm build` as a local stand-in for the compilation inside the image build, not as equivalent coverage (ADR-055, ADR-056).
- Needs `go`, `fnm` with each project's `.node-version` installed, and Corepack enabled (`corepack enable`) so pnpm matches `packageManager`.
- The extension has no `task ci` of its own: run `task ci:chrome` from the repository root.

## E2E and Clerk sign-in

For enx-chrome server startup failures, read `test-results/servers/*.log`; filter a run with `--reporter=line`.

Signed-in e2e uses Clerk's official testing package, `@clerk/testing`, against the **development** instance (ADR-120): `clerkSetup()` gets a Testing Token that gets past bot detection, and `clerk.signIn()` signs a test user in with a sign-in ticket, skipping the email code. There is no test-only auth bypass in product code, by design (ADR-120, alternative rejected).

- Needs `CLERK_SECRET_KEY` (dev instance, `sk_test_…`; ENX's choice, not a Clerk limit: Clerk has supported production Testing Tokens since 2025-08, but ADR-120 keeps e2e on the development instance) and `E2E_CLERK_USER_EMAIL=e2e+clerk_test@example.com` (already created in the dev instance).
- Agents run signed-in specs themselves: load the dev key from the main checkout's `enx-ui/.env.local` into the test process only (`set -a; . <main checkout>/enx-ui/.env.local; set +a`), never print it. The maintainer approved this for the dev key on 2026-10-13.
- Without them, signed-in specs in the local lane are skipped with a stated reason, never faked. The HomeLab lane (`homelab-deployment.spec.ts`) fails instead of skipping. Specs that need no sign-in (options page, signed-out popup) run anywhere.
- **enx-ui signs in once per run (ADR-120).** The `auth-setup` project (`e2e/auth.setup.ts`) calls `clerkSetup()` and `clerk.signIn()` once, with no retries, and saves the session to `enx-ui/test-results/auth/enx-ui-<run id>.json` (git-ignored with `test-results/`; temporary writes beside it end in `.tmp`). `E2E_AUTH_STATE_FILE` points a run at a disposable path.
  - **Opt in** a test or describe with `{ tag: '@signed-in' }` and use the `signedIn` fixture. Tagged tests run in `chromium-signed-in`, which depends on `auth-setup` and loads the snapshot through `storageState`; the `chromium` project runs the rest, so a mixed file such as `welcome.spec.ts` runs each kind once. If setup fails, `chromium-signed-in` does not run and `chromium` still does.
  - **No credentials:** `auth-setup` is left out and tagged tests skip with `LOGIN_SKIP_REASON`. Jest covers this layout without clearing any environment variable: `enx-ui/src/e2e-auth/login-credentials.test.ts` (the credential check and the `skipWithoutLogin(test)` guard every signed-in describe calls) and `enx-ui/src/e2e-auth/e2e-projects.test.ts` (the project list with and without credentials).
  - **Fallback:** `signedIn` opens `/`, waits for Clerk and checks `window.Clerk.user`. If the snapshot is missing, malformed or stale, it tries a newer snapshot from disk, then signs in again once per worker process, verifies the user and replaces the file atomically. A second unusable session in the same worker fails the test. Each Node-side `clerk.signIn()` logs `[e2e-clerk-signin] kind=setup|fallback`; count those lines to measure a run. A full enx-ui run on 2026-12-06 (`CI=1`: 1 worker, `--retries=0`) logged one `kind=setup` line, no `fallback`, and 203 passed in 11.6 minutes. Failure paths exercised on 2026-12-07 with a disposable `E2E_AUTH_STATE_FILE` under `test-results/auth/` and `--project=chromium-signed-in --no-deps`: a malformed state file logged one `kind=fallback`, replaced the file, and `account-menu.spec.ts` plus `welcome.spec.ts` passed 12 of 12; with a fallback that cannot sign in (`E2E_CLERK_USER_EMAIL` of a user that does not exist) all 5 `account-menu.spec.ts` tests failed with the Clerk error, and each failure logged its own `kind=fallback` because Playwright starts a new worker process after a failed test (so each browser run showed a failed fallback in a fresh worker only; the Jest tests of `nextSignInStep` pass it an already-set count and verify the guard's decision). The same-worker guard was observed in the real fixture with a throwaway two-test spec, `--workers=1 --retries=0 --project=chromium-signed-in --no-deps`: test 1 started with a missing state file, logged one `kind=fallback` and then overwrote the state file with `{ not json`; test 2 loaded the malformed file and failed with `Clerk session unusable and this worker (pid …) already used its fallback sign-in`, with no second `kind=fallback` line. With the same bad email and `welcome.spec.ts` on `chromium` plus `chromium-signed-in`, `auth-setup` failed, the 7 signed-in tests did not run, and the 10 signed-out tests passed. The no-credentials layout and skip guard are covered by the Jest tests named in the **No credentials** bullet; don't try a cleared-environment run. The plain `pnpm --dir enx-ui test:e2e --reporter=line --retries=0 e2e/welcome.spec.ts` ran with credentials and passed 18 of 18 (one `kind=setup`).
  - **Isolated tests:** a test that changes the Clerk session (sign-out, account switch) must not use the shared snapshot. No enx-ui spec does today.
  - **HomeLab lane (enx-chrome):** unchanged by this; it keeps per-test sign-in against its deployed `uiOrigin`.
- **enx-chrome session reuse is on by default for the local run; `E2E_SHARED_SESSION=0` returns to a sign-in per test.** The probe `e2e/session-reuse.spec.ts` shows that a fresh persistent profile restored from the snapshot passes `validateSession` for the shared user. With reuse on, `auth-setup` (`e2e/auth.setup.ts`) signs in at `uiOrigin` once and saves `enx-chrome/test-results/auth/enx-chrome-<run id>.json`; `chromium-signed-in` depends on it and runs every spec that uses `signedIn` (found by scanning `e2e/*.spec.ts`), and `signedIn` restores cookies with `context.addCookies` and localStorage for the exact `uiOrigin` into the fresh profile before Clerk starts, with the same recovery order and one fallback per worker as enx-ui. `chromium` runs the rest. `account-switch.spec.ts` and `popup-login.spec.ts` change the session, so their sign-out cases, tagged `@isolated`, run alone in `chromium-isolated` (behind `auth-setup`) with per-test sign-in (`ISOLATED_SESSION_SPECS`, `ISOLATED_TAG`), while the rest of `popup-login.spec.ts` stays in `chromium` and still runs when setup fails; after signing out, those cases open a fresh browser context from the shared snapshot and assert the shared user is still signed in (`expectSharedUserStillSignedIn`); the fresh-user specs never use `signedIn`. Every sign-in in the shared-session code goes through `signInMarked` (`kind=setup|fallback|per-test|isolated`); `invite-link.spec.ts` signs in through `signInMarked('isolated', …)` at both sites (#1577); `--repeat-each=3 --retries=0` on 2026-12-07 logged four `kind=isolated` lines per run, 12 in total, and 3 passed. The HomeLab lane (`playwright.homelab.config.ts`, deployed `uiOrigin`) keeps per-test sign-in. Full local run on 2026-12-07 (`--workers=1 --retries=0`, same credentials), counted by the `[e2e-clerk-signin]` markers plus the one unmarked call in `invite-link.spec.ts` (`signInAs`, before the #1577 failure at `clerk.signOut`; confirmed with a temporary log, since removed): per-test sign-in 116 `clerk.signIn()` calls (107 per-test, 8 isolated, 1 unmarked), 1614 observed Clerk `GET /v1/client` requests (browser contexts only), 37.1 min, 144 passed, 2 failed (`invite-link` #1577, `article-pick` Esc), 1 skipped. Shared session, full run before the popup move: 15 `clerk.signIn()` calls (1 setup, 0 fallback, 5 per-test in the isolated sign-out cases, 8 isolated, 1 unmarked), 1245 observed requests, 29.5 min, 147 passed, 1 failed (`invite-link` #1577). After that run the signed-in popup and feedback cases moved to `popup-signed-in.spec.ts` and use the snapshot, so the projected shared total is 13 calls (3 per-test in the isolated sign-out cases); a targeted run of `popup-login.spec.ts` and `popup-signed-in.spec.ts` supports it (7 passed, one `kind=setup`, one `kind=per-test`). The full suite was not re-run after the move. Those numbers were counted by hand; new measurements come from `enx-chrome/test-results/e2e-metrics.md` (see the e2e measurements bullet below), not from counting marker lines.
- **Extension-initiated sign-in (ADR-020): `enx-chrome/e2e/extension-sign-in-return.spec.ts`** covers the hand-off after arrival, not the automatic redirect. It starts from the popup's "Sign in on the website" button on a fresh `+clerk_test` user, checks the login tab URL (`/sign-in`, `src=extension`), signs in there, then opens `/extension/connected` itself and asserts the login tab closes, the article tab is active again and the popup is signed in as that user. Observed on 2026-12-07: the Clerk ticket sign-in succeeds but leaves the tab on `/sign-in?src=extension&redirect_url=%2Fextension%2Fconnected` (60s), so the widget's redirect (`forceRedirectUrl`) cannot be exercised there; the automatic redirect stays a manual release check (#1483). The spec opts in (`retryClerkRateLimits`) to the 429 policy in `e2e/clerk-rate-limit.ts`: one retry after a `Retry-After` of at most 30s, else `Clerk rate-limited (429): <endpoint>, retry-after <n>s`; its Jest test is `src/e2e-support/__tests__/clerkRateLimit.test.ts`.
- enx-chrome: `pnpm build:e2e`, then `CLERK_SECRET_KEY=… E2E_CLERK_USER_EMAIL=… pnpm test:e2e`. `E2E_CHROMIUM_PATH` points at an installed Chromium when Playwright's own build is missing (it must be Chromium; branded Chrome ignores `--load-extension`).
- enx-ui: `set -a; . ./.env.local; set +a; E2E_CLERK_USER_EMAIL=… pnpm test:e2e` (the config's `webServer.env` overrides `.env.local`, so export first).
- **e2e measurements (enx-ui and enx-chrome).** When an enx-ui or enx-chrome PR must report an e2e run's `clerk.signIn()` calls, Clerk `GET /v1/client` requests, elapsed time or outcome counts, take them from the gate run (or a run with `--reporter=line,./e2e/metrics-reporter.ts`; a CLI `--reporter` replaces the config's list) and insert `<project>/test-results/e2e-metrics.md` (`enx-ui/…` or `enx-chrome/…`, the project the PR changes) verbatim into the PR description file the runner publishes; never retype the numbers. A human may post it with `gh pr comment <n> --body-file <project>/test-results/e2e-metrics.md`. The reporter (`e2e/metrics-reporter.ts`) also writes `e2e-metrics.json` (per-test entries) and prints one `e2e-metrics:` line. Sign-ins are the `[e2e-clerk-signin] kind=…` lines; requests come from the `clerkRequests` auto fixture (attachment `clerk-client-requests`). The request count can't see Node-side requests (`clerkSetup()`, `clerk.signIn()`'s backend calls and their retries) or contexts no listener was attached to: a spec that calls `browser.newContext()` registers it with `countClerkRequests(context, clerkRequests)` before its first navigation. enx-chrome has the same reporter and counter (copies of the enx-ui files, kept equal by `check-copied-files.sh`): its report is `enx-chrome/test-results/e2e-metrics.md`, written by `playwright.config.ts`'s reporter list; a CLI `--reporter` replaces that list, so `pnpm test:e2e:ci` names both (`--reporter=line,./e2e/metrics-reporter.ts`) and any other run that must measure does the same. In enx-chrome the `clerkRequests` auto fixture counts the persistent profile, `auth.setup.ts` counts the setup context and `expectSharedUserStillSignedIn` adds a second attachment for its fresh context. The request count is browser-context only in both projects.

**E2E gate.** An acceptance item that needs a specific or repeated Playwright run goes in the issue as an `## E2E gate` section: one line of specs from one sub-project and an optional repeat. enx-chrome specs are written `e2e/invite-link.spec.ts` or `enx-chrome/e2e/invite-link.spec.ts`, enx-ui specs `enx-ui/e2e/welcome.spec.ts`; e.g. `enx-ui/e2e/welcome.spec.ts --repeat-each=15` (N up to 50, homelab specs excluded). On ser8 the runner runs it with no retries before each push of the slice that completes the issue, a red gate takes the repair loop, and the result lands on the PR. Before every push it also runs the `enx-chrome/e2e/` and `enx-ui/e2e/` specs the change adds or edits, minus the gate's.

## E2E on a loaded host

ser8 runs several tasks at once, so every e2e test must pass on a loaded host, not just an idle one (#1578).

- **Wait for the condition.** Each wait names what the next step needs: a web-first `expect(...)`, `expect.poll`, `waitForURL`, `waitForResponse`, or in enx-chrome `afterNextFrames(page)` (the page's pending frames, observer callbacks and `setTimeout(0)` work, such as the overlay's click-outside listener) and `activeSentenceText(page)` (the sentence a send just marked). After a click that navigates, wait for the navigation before acting on the page.
- **A fixed wait states why.** Lint rejects `waitForTimeout`. A wait that proves something does *not* happen, or lasts a duration, keeps it behind `// eslint-disable-next-line no-restricted-syntax -- Fixed wait: <why>`.
- **One timeout scale.** `E2E_TIMEOUT_SCALE` (default 1) multiplies the per-test, `expect` and `webServer` timeouts in both `playwright.config.ts`. An explicit timeout in a spec goes through `scaled(ms)` from `e2e/timeout-scale.ts`; raise the default or the scale, not one test.
- **Stress run.** `task e2e:stress SUITE=ui|chrome|all ROUNDS=3 -- <playwright args>` (`scripts/e2e-stress.sh`) pins the run to `STRESS_CPUS` cores with `taskset`, runs busy loops on those cores, and sets `E2E_TIMEOUT_SCALE=3`. It needs the usual Clerk env. Reproduce a suspected timing flake with it, e.g. `task e2e:stress SUITE=chrome -- e2e/invite-link.spec.ts --repeat-each=5`. `taskset` is Linux-only: on macOS the run is unpinned and milder, so use ser8 for evidence.
- **Retries are no fix.** A test that needs a retry to pass under stress has a timing bug: fix it or file it.

## Screenshots for manual checks

When a PR lists manual checks, shoot each item a human must look at:

- **How:** Playwright against the enx-ui dev server, stubbing the API with `page.route` as `e2e/*.spec.ts` do, or signed in as §E2E and Clerk sign-in describes.
- **Which:** light mode for every item, and dark mode only for a surface that applies a dark theme. Unapplied `.dark` tokens in `globals.css` alone do not count: something must actually apply `.dark` (a theme switch, ADR-087, #296). For any surface that does not apply a dark theme yet, shoot light only and say so in the check if it names dark. Mobile width is paused while #1913 is not planned: don't add a 375px shot. A test that checks a width below 768px carries the `@mobile` tag and runs only with `E2E_MOBILE=1`. Prefer viewport shots unless the item needs the whole page.
- **enx-chrome is desktop-only:** the extension runs in desktop Chrome, never on a phone, so its surfaces (popup, side panel, word popover) are shot at desktop width only.
Where to save them and how to name them comes from whoever asked for them (the SER8 runner's prompt gives a directory and a file pattern).

## Writing tests

- **Name the behaviour.** `flips below the word instead of shrinking when the top is a few px short`, not `test1`.
- **One scenario per `it()` / `Test*`.** Several cases of one rule: `describe`/`it` blocks in TypeScript, table-driven tests in Go.
- **Fakes at the seams.** enx-api services get in-memory repositories; for code that talks to the browser or the background, inject the boundary rather than mocking internals.
