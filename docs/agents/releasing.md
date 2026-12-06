# Releasing

Production tags are the owner's to push (P-3 in [principles.md](principles.md)). Policy: [ADR-110](../architecture/adr-110-needs-verify-gates-production-tags.md), which amends ADR-099 Decisions 1 and 2. Any open `needs-verify` issue in `wiloon/enx` blocks both tag families, whatever component it concerns.

## `chrome-v*` (extension)

Run `task chrome:release -- <version>` (root) or `task release -- <version>` (in `enx-chrome/`). The script lists open `needs-verify` issues before it touches Git.

- **No open issues:** the release proceeds.
- **Open issues:** it prints number, title, age and URL, then stops. Show the list to the owner. Only after the owner decides to proceed, rerun with `FORCE=true task chrome:release -- <version>`.
- **Lookup failed** (no `gh`, not signed in, network or API error, malformed reply): it stops, and `FORCE=true` does not help. Fix the cause and rerun.

## `v*` (manual)

Nothing automates this tag, so the check is a documented step:

1. Run `task release:check`. It exits zero only when no `needs-verify` issue is open.
2. If it lists issues, show the list to the owner. Record the owner's decision to proceed with those listed items before tagging. `FORCE` has no effect on this task.
3. If it fails with a `release check failed` diagnostic, restore the cause (`gh` installed, `gh auth login`, network) and rerun it before releasing. A failed lookup is never a pass.
4. The owner tags.
