# Playwright test agents (planner, generator, healer) for the pipeline's e2e specs (#1492)

Research note, 2026-12-04. Documentation only: no product, test or pipeline change. The owner accepts or rejects the recommendation at the end.

Labels: **observed** (I ran it in this worktree), **read** (a file or page, cited), **unconfirmed** (no readable evidence), **not tried**.

## Answer in one paragraph

The three agents are Markdown definitions plus one MCP server (`playwright run-test-mcp-server`). The server and its generator tools work against `enx-ui` with the project's config; I drove them directly and got a spec that passes. The generated spec was shallower than the existing `pricing.spec.ts` (one assertion matched the wrong element). Baton cannot run the agent loop today: its Claude settings allow no `mcp__*` tool and its guard hook does not cover MCP calls. Recommendation: **a later trial with a concrete trigger** (last section), no pipeline change now.

## 1. What each agent does, what `init-agents` creates, minimum version

**Observed** (`pnpm --dir enx-ui --pm-on-fail=ignore exec playwright init-agents --loop=claude`, Playwright 1.65.1; `--pm-on-fail=ignore` because the shell's corepack pnpm 12.26.0 refuses the pinned 12.25.1) created, in `enx-ui/`:

| File | What it is |
|---|---|
| `.claude/agents/playwright-test-planner.md` | Explores the app, saves a Markdown plan. Tools: `browser_*` (navigate, click, snapshot, `browser_evaluate`, `browser_run_code_unsafe`, network, screenshot), `planner_setup_page`, `planner_save_plan`; no file-write tool of its own. |
| `.claude/agents/playwright-test-generator.md` | Takes one plan scenario, runs the seed through `generator_setup_page`, executes each step live with `browser_*` tools, reads `generator_read_log`, then calls `generator_write_test`. Frontmatter `model: sonnet`. |
| `.claude/agents/playwright-test-healer.md` | Runs `test_run`, `test_debug` on failures, inspects with `browser_snapshot`/`browser_generate_locator`, edits the spec (tools include `Edit`, `MultiEdit`, `Write`), reruns; "If the error persists and you have high level of confidence that the test is correct, mark this test as test.fixme()". |
| `.mcp.json` | One server, `playwright-test`: `npx playwright run-test-mcp-server`, no `env`. |
| `e2e/seed.spec.ts` | Default seed: an empty `test('seed', ...)` importing `@playwright/test`. |
| `specs/README.md` | "directory for test plans". |

Other loops (`vscode`, `codex`, `opencode`) are **not tried**; the docs list them (https://playwright.dev/docs/test-agents). The docs also say definitions "should be regenerated whenever Playwright is updated" (same page), so committed definitions would go stale with each bump.

**First version:** the release notes' "Playwright Test Agents" section under version 1.56 (https://playwright.dev/docs/release-notes#playwright-test-agents). I read this through a fetch summary, not verbatim, so the exact version is **partly unconfirmed**; 1.65.1 has the command (observed).

**Versions in this repo:** both sub-projects declare `^1.63.0` (`enx-ui/package.json:39`, `enx-chrome/package.json:46`) and both lockfiles resolve `1.65.1` (`enx-ui/pnpm-lock.yaml:1289`, `enx-chrome/pnpm-lock.yaml:1164`). Both are above 1.56. The MCP server reported itself as "Playwright Test Runner 1.65.1" (observed).

## 2. Generator trial

**Pages:** the signed-out `/pricing` case (spec below), and a signed-in `/app` seed.

**Signed-in `/app` (observed, setup only):** the same throwaway Node client read `enx-ui/.env.local` inside its own process (no `;`, `&&` or `set -a`; `Bash(node *)` is allowed), passed the variables only to the spawned `playwright run-test-mcp-server` child, and printed output with `sk_`/`pk_` strings redacted. A temporary seed `e2e/seed-app.spec.ts` imported `test` from `./fixtures`, depended on `signedIn`, stubbed `**/api/stats/overview**` and `**/api/billing/me` as in `app-home.spec.ts:40-58`, and went to `/app`. `generator_setup_page` ran it: the Clerk sign-in succeeded and the page paused on `http://localhost:3000/app` (not redirected to sign-in), but the accessibility snapshot still showed only "Loading..." when the seed ended, so the stubbed Home content was not yet visible. I did not go further (no spec was generated for `/app`; `browser_verify_text_visible` needs an `intent` argument I had not passed). So a launcher that keeps the key inside the server's process works; the key was never on a command line, in the agent's context, `.mcp.json`, the seed or this note. The seed was removed with `git clean`.

**Route:** the separate headless session was **not tried to completion**: `claude -p "Reply with the word ok." --max-turns 1` was refused with `Permission to use Bash has been denied because Claude Code is running in don't ask mode.` (settings allow no `Bash(claude *)`, `bin/settings.json:18-30`). This session also has no `mcp__*` tool. I then ran the **direct MCP route**: a throwaway Node script spoke JSON-RPC over stdio to `playwright run-test-mcp-server` (allowed by `Bash(node *)`, `Bash(pnpm *)`). That exercises the **generator's MCP tools only, not the generator agent** (no model chose steps, no `generator_write_test` call; I wrote the spec file by hand from the log). All trial files inside the worktree were removed with `git clean`. The Node scripts lived in the baton scratch directory outside the worktree; `rm /home/wiloon/.local/state/baton/repos/wiloon/enx/scratch/mcp-app-trial.mjs` was refused with `Permission to use Bash has been denied because Claude Code is running in don't ask mode.` (`Bash(rm *)` is allowed, `bin/settings.json:26`, but don't-ask mode still refuses a shell path outside the worktree and the `--add-dir` directories, `baton/claude_cli.py:246-249`, and the scratch directory is not added), so the file **still exists** there; I overwrote it with a one-line comment (it held no key).

**Observed:**

- `tools/list` returned 80+ tools, including `generator_*`, `planner_*`, `test_*` and `browser_*`.
- The seed was `e2e/seed.spec.ts` with `page.goto('/pricing')`. `generator_setup_page` (project `chromium`, `plan` is a required argument) ran the seed through the project's config: it started the config's `webServer` entries and paused on `http://localhost:3000/pricing`, returning an accessibility snapshot.
- `browser_verify_text_visible` returned the Playwright code it would log: for text `Pricing` it picked `page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Pricing' })`, the header link, not the `h1`; for `$9.99/mo` it picked `page.getByText('$9.99/mo')`.
- `generator_read_log` returned the plan, the seed source, the steps and "Best practices" (never `waitForLoadState`, `waitForTimeout`, `evaluate`).

**The spec** (`// spec:` and `// seed:` comments as the generator definition asks):

```ts
// spec: Pricing page shows the Pro+ price
// seed: e2e/seed.spec.ts
import { test, expect } from '@playwright/test'

test.describe('Pricing seed', () => {
  test('Pricing page shows the Pro+ price', async ({ page }) => {
    await page.goto('/pricing')

    // Heading visible
    await expect(
      page
        .getByRole('navigation', { name: 'Main' })
        .getByRole('link', { name: 'Pricing' })
    ).toBeVisible()

    // Pro+ price shown
    await expect(page.getByText('$9.99/mo')).toBeVisible()
  })
})
```

**Result:** `/home/wiloon/baton/hooks/e2e.sh <worktree> enx-ui/e2e/pricing-shows-pro-plus-price.spec.ts` ran the named test and it passed (`1 passed (25.1s)`, chromium project). It asserts that a header link is visible and that exactly one element on the page has the text `$9.99/mo` (a second match would fail Playwright's strict locator).

**Against `docs/agents/testing.md` and `pricing.spec.ts`:**

- Conventions kept: role selectors, web-first assertions, no sleeps.
- Departures: (a) the first assertion is the nav link, not the `h1` the step meant ("Heading visible"); it would pass with the heading gone. `pricing.spec.ts` asserts `getByRole('heading', { name: 'Pricing' })`. (b) The price is not required to sit on the Pro+ card: the only `$9.99/mo` is `enx-ui/src/lib/plans.ts:55`, so it passes even if the price moved to another card; `pricing.spec.ts:24-25` scopes through `card(page, 'Catglish Pro+')` and checks credits too. (c) The `describe` name came from the seed ("Pricing seed"), not the page. (d) It duplicates existing coverage. (e) No stub was needed here: the config's webServer already stubs the free-limit endpoint (`enx-ui/playwright.config.ts:48-52`). The signed-in `/app` case needs `import { test } from './fixtures'`, the `signedIn` fixture (`enx-ui/e2e/fixtures.ts:23`, `:57`) and `page.route` stubs (`app-home.spec.ts:40-58`); the setup trial above shows that seed runs under the MCP server.

Effectiveness conclusion rests on this one trial of the MCP tools plus the docs and agent definitions; the agent's own step selection and `generator_write_test` were not exercised.

## 3. The healer

**Not tried** (needs a failing spec and `test_debug` through a client). From its definition (read, §1): it runs unattended ("Do not ask user questions ... do the most reasonable thing possible to pass the test"), is told to fix "assertions and expected values", to use "regular expressions" for dynamic data, and to fall back to `test.fixme()`. Every one of those can turn a real regression green. A green rerun cannot distinguish a repair from a hidden failure, so review must read the diff:

- **Selector maintenance (accept):** the locator changes, and the `expect` lines, matchers, expected strings and counts are unchanged.
- **Weakened (reject or ask):** a changed expected string or number; `toHaveText`/`toContainText` replaced by `toBeVisible`; a literal turned into a regex; a removed or commented `expect`; `.first()`/`.nth()` added to dodge a strict-mode error; a longer timeout; a new `test.fixme()` or `test.skip()`.
- **Mutation check:** for a healed spec, break the product behaviour it covers and confirm the spec fails; this is the existing "prove the red" rule in `AGENTS.md`, applied to repairs.
- **`test.fixme()`** needs a filed bug number (the pipeline already files bugs from `## Follow-ups`).

## 4. Baton fit

Files read: `hooks/e2e.sh`, `hooks/verify.sh`, `bin/settings.json`, `baton/claude_cli.py`, `baton/codex_cli.py` (all under `/home/wiloon/baton`). `bin/guard.sh` was **not read: unconfirmed** wherever it matters.

**Today's e2e hook.** `e2e.sh` is the one way to run e2e: it installs, sources `enx-ui/.env.local`, requires a `sk_test_` key and `E2E_CLERK_USER_EMAIL`, frees `:3000`, runs `pnpm test:e2e` with `CI=1 --retries=0` (`e2e.sh:33-69`). `verify.sh` runs only the spec files a change adds or edits (`verify.sh:20-36`). Neither starts or knows an MCP server.

**Claude.** Runs `claude -p ... --setting-sources user --settings <bin/settings.json> --permission-mode dontAsk --permission-prompts none` (`claude_cli.py:252-259`). Under `dontAsk` only allow-listed tools run; the allow list has `Agent`, `Bash(pnpm *)`, `Bash(npx *)`, `Bash(node *)` and the two e2e hooks but no `mcp__*` (`settings.json:15-31`), so every `mcp__playwright-test__*` call would be refused (consistent with the refusals seen in this run). The PreToolUse guard matcher is `Bash|Read|Edit|Write|NotebookEdit|MultiEdit` (`settings.json:43`), so MCP calls would bypass it entirely, including `browser_navigate` to any URL, `browser_run_code_unsafe`, `browser_evaluate` and `browser_route`; the Bash-only network limit (`curl http://localhost*`, `settings.json:29`) would not apply to the browser. Whether `--setting-sources user` still loads project `.claude/agents/*` and a project `.mcp.json` (and whether headless mode needs approval for the latter) is **unconfirmed**.

**Codex.** Runs `codex exec -s workspace-write` (read-only for reviewers) with `sandbox_workspace_write.network_access` true only for online roles (`codex_cli.py:272-277`, `:311-313`). Its run keeps the user's Codex config (only the analyst passes `--ignore-user-config` and `mcp_servers={}`, `:409-413`), so MCP servers would come from `~/.codex/config.toml`, which I did not read: **unconfirmed**. Whether Chromium can launch inside that sandbox is **unconfirmed**; the worker runs `verify.sh` (and so `e2e.sh`) itself, outside `codex exec` (`baton/fix.py:624`, `hooks/verify.sh:35-36`), so the baseline hook says nothing about it.

**Vendors.** Both adapters could in principle host it; Claude needs settings changes, Codex needs config and a sandbox check. Gemini or other adapters: not read.

**Changes adoption would require:**

1. A launcher script (like `e2e.sh`) that sources `enx-ui/.env.local` for the server only, frees `:3000`, then execs `playwright run-test-mcp-server`; the key must not reach the agent process or `.mcp.json`. Signed-in seeds depend on this.
2. Claude settings: allow only `mcp__playwright-test__generator_*`, `planner_*` and the read-only `browser_*` tools; deny `browser_run_code_unsafe`, `browser_evaluate`, `browser_route`, `browser_storage_state`, `browser_set_storage_state` and cookie/storage tools; extend the guard matcher to `mcp__.*` so it can pin navigation to `localhost:3000` (guard internals unconfirmed).
3. Healer: writes outside the worktree and scratch directory are already limited by the guard (`claude_cli.py:246-248`); add the §3 diff checklist to the reviewer prompt.
4. Pin agent definitions to the lockfile version and regenerate on each Playwright bump.

## Recommendation

**Do not adopt now; run a later trial.** Evidence: the MCP tools work against `enx-ui`, but the one spec they produced was weaker than the hand-written one, Baton's permissions and guard do not fit MCP, and the healer's instructions push toward weakening assertions.

**Trigger:** when the #1490 flow has produced specs for three issues and reviewers have sent back at least one for a wrong or missing selector, or the owner asks for planner-style exploration of a page with no spec. Then do one bounded trial: items 1 and 2 above for the **generator and planner only** (not the healer), on one Claude run, comparing its spec with the one a normal dev run writes for the same issue, using the §2 checklist.

**Pipeline change now:** none. If accepted, the follow-up issue is the launcher plus settings and guard change above.
