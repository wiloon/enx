# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase.

Layout: **single-context**.

## Before exploring, read these

- **`GLOSSARY.md`** at the repo root (created lazily by `/domain-modeling`).
- **`docs/architecture/`**: read ADRs that touch the area you're about to work in. ADRs are named `adr-NNN-<slug>.md` (e.g. `adr-007-drag-select-sentence-translation.md`). A legacy ADR also lives at `docs/adr/0001-integrate-ecdict-dictionary.md`.

If any of these files don't exist, **proceed silently**. Don't flag their absence; don't suggest creating them upfront. The `/domain-modeling` skill (reached via `/grill-with-docs` and `/improve-codebase-architecture`) creates them lazily when terms or decisions actually get resolved.

## File structure

```
/
├── GLOSSARY.md                         ← lazily created by /domain-modeling
├── docs/architecture/
│   ├── adr-001-chrome-oauth-in-background.md
│   ├── adr-002-word-popup-react-shadow-dom.md
│   └── ...
├── docs/adr/
│   └── 0001-integrate-ecdict-dictionary.md   ← legacy location
├── enx-api/
├── enx-ui/
└── enx-chrome/
```

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in `GLOSSARY.md`. Don't drift to synonyms the glossary explicitly avoids.

If the concept you need isn't in the glossary yet, that's a signal: either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Where things get written

The repo follows the Matt skills, plus module docs for modules whose rules span several ADRs (ADR-142).

| Artifact | When |
| --- | --- |
| **`GLOSSARY.md` term** | A word got sharp; write it down |
| **ADR** (`domain-modeling`) | Hard to reverse + surprising without context + real trade-off (all three) |
| **GitHub issue** | The work itself: steps, acceptance, multi-phase checklists as the issue's task list or sub-issues (`docs/agents/issue-tracker.md`) |
| **Module doc** (`docs/modules/<module>.md`) | A module's current behaviour can only be read by replaying several ADRs or amendments in order |

How to write an ADR, when a decision changes, status lines, and how ADRs and issues link: the generated `adr` rule in [AGENTS.md](../../AGENTS.md). enx specifics: ADRs live in `docs/architecture/adr-NNN-<slug>.md`, are written in Chinese, and older ones hold several numbered decisions (`ADR-034 Decision 3`); a new ADR holds one. A `proposed` ADR is a draft: edit its decision in place.

An ADR Decision plus `tdd` is enough to start coding. `docs/tasks/TASK-SPEC-*.md` files are history: when you touch their area, move anything still live into the ADR or an issue. An older ADR that says「配套 TASK-SPEC 留到编码阶段再写」 is satisfied by an issue.

### Module docs

A module doc (ADR-142) says what one module's code does now, in one place, with no history and no rationale. A **module** is one user-visible capability with its own entry points and code area, and either about 5+ ADRs or more than one sub-project. A cross-cutting dimension (e.g. the explanation language) gets its own doc only when its behaviour outgrows a glossary entry; that doc owns the cross-cutting rules and capability docs link to it. One fact has one owning doc.

Layout, following [explanation-language.md](../modules/explanation-language.md):

1. A header: this is a module doc, the code is the final authority, and the PR that changes a rule updates this doc in the same PR.
2. What the module does for the user.
3. Main flows.
4. Data and state: tables, caches, config, limits.
5. A rules table: rule, owning ADR (or "convention, no ADR"), code.
6. A code map with the tests that pin each part.
7. Work in progress: links to parent issues only.

Conflicts: doc vs code, the code wins and the doc is a bug. Doc vs ADR, behaviour changed without a recorded decision: write a new ADR if the code follows the doc, fix the doc if the code follows the ADR.

**Same-PR upkeep.** A PR that changes a rule in a module doc updates that doc. Other docs link to a module doc rather than restating its rules.

**Reference check.** A PR that adds or edits a module doc runs `task docs:check-refs DOC=docs/modules/<module>.md` until it exits 0, and pastes that command and its full output into the PR as the reference evidence. The check reads repo-relative paths and symbols cited with their file (`` `Name` in `path` ``, `` `path` (`Name`) ``), so write citations that way.

## Flag ADR conflicts

If your output contradicts an existing ADR, surface it explicitly rather than silently overriding:

> _Contradicts adr-007 (drag-select sentence translation), but worth reopening because…_
