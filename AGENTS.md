# AI Agents

## Worktree by default

Another agent may be working in the main checkout at the same time. A session that will change files does its work in a git worktree:

- **New task:** before the first file change, create a worktree branched from `origin/main` (in Claude Code, the `EnterWorktree` tool) and rename its branch to the usual `feat/…`, `fix/…`, `docs/…` form.
- **Continuing an existing branch:** work where that branch is already checked out, or add a worktree for it.
- **Read-only sessions** (questions, code reading, reviews) stay in the main checkout.
- **Env files:** Claude Code copies the files listed in `.worktreeinclude` into new worktrees. Other tools copy `enx-api/.env`, `enx-chrome/.env` and `enx-ui/.env.local` from the main checkout by hand.
- **After the PR merges:** remove the worktree and delete its local branch. Then, in the main checkout, switch to `main` and run `git pull --ff-only`. Do this yourself; don't just tell the user that local `main` is behind. Claude Code's `ExitWorktree` treats a branch merged by a merge commit as unmerged. Check with `git merge-base --is-ancestor <commit> origin/main`, then remove the worktree with `discard_changes: true`.

## Language

- **Code, comments, config, docs:** English. ADRs in `docs/architecture/` are Chinese by convention; match the language of the doc you edit.
- **UI copy in `enx-chrome` and `enx-ui`:** write it in English, including every hint, toast and error, and the `message` strings enx-api returns for display. Pages localised under ADR-096 keep their copy in the message files, English and Simplified Chinese with identical keys. Chinese UI copy anywhere else is a bug; move it into the message files or replace it with English. Language-learning content aimed at the Chinese-speaking user (e.g. the notes from "地道表达", ADR-012) is not UI copy.
- **Commit messages:** conventional, scoped by sub-project: `fix(enx-ui): …`, `feat(enx-api): …`, `docs(adr): …`.

## Changes across sub-projects

enx-ui and enx-chrome both call enx-api. When you change, review or plan a change to an API, a shared type or a `src/lib/` rule, follow each changed call path end to end into its callers in the other sub-projects.

**Expand, migrate, contract.** `main` stays releasable after every merge: a tag cut between any two merges keeps production working. An interface between parts that deploy separately (an enx-api endpoint and its callers, a schema and the code, a config key and its reader, the website and the store extension that lags it) changes in three steps, each its own PR and, when planned, its own issue linked by *blocked by*: the provider accepts the old and the new form; callers move to the new form; the old form goes once every deployed consumer, the store extension included, has moved. A change that can't be split this way ships behind a switch whose default keeps today's behaviour. Precedent: #1679 made `ends_at` required while `/admin/beta` (#1681) still omitted it, so HomeLab answered 400 until the second PR merged.

## Working with Matt skills

The `mattpocock-skills` plugin is installed. Run the matching skill rather than improvising the process:

| Work | Skill |
|------|-------|
| Any code change: feature or bug fix | `tdd` |
| Something broken, throwing or slow, cause unknown | `diagnosing-bugs` |
| An ADR, a `GLOSSARY.md` term, naming a domain concept | `domain-modeling` |
| Designing a module's interface or where a seam goes | `codebase-design` |
| Stress-testing a plan before building it | `grilling` |
| Answering a design question with throwaway code | `prototype` |
| Reviewing a branch or PR | `code-review` |
| Editing this file, a skill, or any doc agents read | `writing-for-agents` |

## Tests: every sub-project

These rules hold for all code: enx-api, enx-ui and enx-chrome alike.

- **Red, green, refactor, in small steps.** Write one failing test for the next behaviour, watch it go red, write the least code that turns it green, then refactor with the suite green. A bug fix starts with a test that reproduces the bug and is red on today's code.
- **Prove the red.** A test that passes on the old code proves nothing. If you wrote the fix first, revert it temporarily and watch the new test fail before you finish.
- **One test per behaviour, not per function.** Every behaviour a change adds or alters gets a test that asserts on outputs and visible effects, so a refactor that keeps the behaviour keeps the tests green. Config, build and docs-only changes need none.
- **Coverage before refactoring.** Measure it first: `task test-coverage` from `enx-api/` (it uses the integration tag), `pnpm test -- --coverage` for the UIs. In enx-api, code is covered only when a test in its own package or that package's external `_test` package executes it; keep Go's default per-package profile and never pass `-coverpkg`. Where behaviour is uncovered, write characterization tests that pin today's behaviour, then refactor. Precedent: #22 went in before the ADR-018 deep seam.
- **jsdom locks logic only.** It has no layout, no painting and no colours. Layout, positioning, overflow, scrollbars, colour and animation need Playwright in a real browser. Where Playwright can't run them, the PR lists manual checks, and your reply says plainly what you did not see in a browser.
- **Done means:** commit your changes, run `git fetch origin main`, then `task ci:changed` passes. It runs the CI code checks (suite, typecheck, lint, build) of every workflow your committed changes touch; uncommitted files are not considered, and the image builds stay CI-only. Every skipped test (e.g. e2e without Clerk credentials) is named in the PR.

**Run one test.** Look the command up here; don't guess the runner.

- **enx-ui and enx-chrome use Jest**, not Vitest. From the repo root: `pnpm --dir enx-ui exec jest --runTestsByPath '<path>' --reporters=default --verbose -t '<name pattern>'`; use `--dir enx-chrome` for the extension. Quote the exact path, written relative to the selected sub-project.
- **enx-api:** from `enx-api/`, `go test -v <package> -run '^<TestName>$'`. Use `.` for the root package and `./path/to/package` otherwise. Add `-tags=integration` for a file with `//go:build integration`.
- **Confirm the intended test appears in the output as executed** before you count the result as red or green. Zero tests run is neither.

Test types, where tests live, commands, single-test forms and e2e sign-in: [docs/agents/testing.md](docs/agents/testing.md).

## Domain-driven design: every sub-project

All three sub-projects keep the domain apart from the machinery around it:

- **Ubiquitous language.** Name types, functions, tests and UI states with the terms in [GLOSSARY.md](GLOSSARY.md) and the ADRs. A missing or fuzzy term goes through `domain-modeling` before it spreads into code.
- **A domain core free of frameworks and I/O.** Business rules (what counts as a lookup, when a word is known, how credits are spent, where an overlay goes) live in plain modules that import no HTTP, SQL, React, `chrome.*`, `fetch` or DOM globals. In enx-api that is the domain packages; in enx-ui and enx-chrome it is `src/lib/` (e.g. `wordHighlight.ts`, `aiLookupFlow.ts`, `credits.ts`).
- **I/O enters through the constructor or the parameter list.** Repositories, API clients, `chrome.*` wrappers, storage and the browser's geometry are passed in, so the core runs in unit tests on fakes (`overlayPositioning.ts` takes the Floating UI platform).
- **Edges stay thin.** Gin handlers, React components, the content script, the background worker and the side panel translate events into domain calls and results into responses or rendering. A rule found inside one is moved out into the core.
- **Legacy files shrink as you touch them.** `content.tsx`, `SidePanel.tsx` and `background.ts` still mix rules with wiring. When a change lands in one, pin the behaviour you touch with tests, then move that rule into `src/lib/`; leave the rest for its own change.
- **Plain stays plain.** A CRUD endpoint or a static view gets no service layer for its own sake.

## Reuse before you write: every sub-project

- **Search first.** Before adding a function, helper, hook, component or SQL query, search the repository for one that does the same job. Call it where it lives, or extend it there; don't copy it.
- **Two copies in one sub-project become one.** Move the logic to the layer that kind of code already uses, and call it from both places. The layers are in "Domain-driven design" and "enx-api (Go)" above and in [ADR-078](docs/architecture/adr-078-enx-api-package-layout.md) Decision 1; this rule adds none and moves nothing across them. A plain CRUD package keeps its SQL and handler inside itself. A helper shared across handlers stays in `platform/` or `utils/`, never in one domain's `httpapi/`.
- **enx-chrome and enx-ui share no import.** enx-ui's image builds from `enx-ui/` alone. Code both need is a deliberate copy: add the pair to `PAIRS` in `.github/scripts/check-copied-files.sh` and give both files the "change both together." header, as `pronunciation.ts` and `phonetic.ts` do.
- **The duplicate check (5 lines, 50 tokens) covers tests and e2e files too.** When a flagged clone should stay, wrap only its new occurrence in jscpd's inline markers, each with the reason in its comment: `// jscpd:ignore-start (why this copy stays)` … `// jscpd:ignore-end (why this range ends here)`. Keep the range as narrow as the copied code; a clone outside the markers still fails.
- **Reuse is not a reason for a seam.** Don't add an abstraction for a hypothetical caller. When a port or seam is warranted, see `codebase-design`.

## enx-api (Go)

- **DDD layering.** Handlers do HTTP only. Business rules live in domain packages such as `dictionary/`, `account/`, `billing/`. New SQL goes in the domain's `adapters/` subpackage and new HTTP code in its `httpapi/` subpackage; a plain CRUD package keeps both inside itself. `repo/`, `handlers/` and `enx/` are legacy being emptied (ADR-078): move code out of them, never add to them. A domain service receives its repositories and data sources as interfaces through a constructor, so its unit tests run on fakes with no database. Plain CRUD stays plain. Examples: [docs/agents/enx-api-design.md](docs/agents/enx-api-design.md).
- **ECDICT is read-only.** It is a separate third-party SQLite file opened `mode=ro`. Migrations, cleanups and fixes touch only the application database; corrections to ECDICT data go into application tables (`words`, …), never into ECDICT.
- **One word-lookup entry point:** `dictionary.Service.Resolve` (ADR-018), wired in `main`. User lookups go through it, never straight to `words` or `ecdict`.
- **Logging:** one structured request line per request comes from `middleware.RequestLog`; read [docs/agents/logging.md](docs/agents/logging.md) before adding log lines.

## Reference docs

| File | Read it when |
|------|--------------|
| [docs/agents/principles.md](docs/agents/principles.md) | reviewing or revising an issue or ADR; deciding something an issue or ADR leaves open; the owner asks you to add a principle |
| [docs/agents/testing.md](docs/agents/testing.md) | choosing a test type, running a single test, a suite or e2e, signing in for e2e, shooting screenshots for a PR's manual checks |
| [docs/agents/enx-api-design.md](docs/agents/enx-api-design.md) | adding an enx-api domain service, repository or entity |
| [docs/agents/logging.md](docs/agents/logging.md) | adding or changing enx-api log lines |
| [docs/agents/adding-website-support.md](docs/agents/adding-website-support.md) | making the extension work on a new website |
| `docs/modules/<module>.md` ([what goes in one](docs/agents/domain.md#module-docs)) | reading or changing how a module behaves today; a PR that changes a documented rule updates its doc |
| [docs/modules/article-detection.md](docs/modules/article-detection.md) | reading or changing how enx-chrome finds a page's article: injection, site adapters, selectors, fallbacks, lookup exclusions |
| [docs/agents/icons.md](docs/agents/icons.md) | placing or changing an icon in enx-ui or enx-chrome |
| [docs/agents/ui-design.md](docs/agents/ui-design.md) | building or restyling anything a user sees: an enx-ui page, the extension's popup, side panel or word popover |
| [docs/agents/releasing.md](docs/agents/releasing.md) | preparing or advising on a `v*` or `chrome-v*` production tag; `task release:check`, `task chrome:release` |
| [docs/agents/contributions.md](docs/agents/contributions.md) | a change touches an area whose past lessons matter; add an entry after significant work |

## Agent skills

### Issue tracker

Issues and specs are tracked as GitHub issues in `wiloon/enx` (via the `gh` CLI). See `docs/agents/issue-tracker.md`.

### Triage labels

Default canonical vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout: one root `GLOSSARY.md` (created lazily) plus ADRs in `docs/architecture/`. See `docs/agents/domain.md`. A new ADR takes the next number unused on **every** branch and worktree (`git fetch && git log --all --name-only --format= -- docs/architecture | sort -u`), not just on `main`.

**Decisions go in ADRs, work goes in GitHub issues.** A multi-phase checklist is the issue's task list (or sub-issues). `docs/tasks/TASK-SPEC-*.md` are history. Details in `docs/agents/domain.md` §Where things get written.
