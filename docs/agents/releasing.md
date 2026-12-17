# Releasing

Production tags are the owner's to push (P-3 in [principles.md](principles.md)). Policy: [ADR-110](../architecture/adr-110-needs-verify-gates-production-tags.md), which amends ADR-099 Decisions 1 and 2. Any open `needs-verify` issue in `wiloon/enx` blocks both tag families, whatever component it concerns.

## `chrome-v*` (extension)

Run `task chrome:release -- <version>` (root) or `task release -- <version>` (in `enx-chrome/`). The script lists open `needs-verify` issues before it touches Git.

- **No open issues:** the release proceeds.
- **Open issues:** it prints number, title, age and URL, then stops. Show the list to the owner. Only after the owner decides to proceed, rerun with `FORCE=true task chrome:release -- <version>`.
- **Lookup failed** (no `gh`, not signed in, network or API error, malformed reply): it stops, and `FORCE=true` does not help. Fix the cause and rerun.

## `v*` (manual)

The owner pushes this tag to build production images. Deployment is an explicit, separate action (ADR-151).

1. Run `task release:check`. It exits zero only when no `needs-verify` issue is open.
2. If it lists issues, show the list to the owner. Record the owner's decision to proceed with those listed items before tagging. `FORCE` has no effect on this task.
3. If it fails with a `release check failed` diagnostic, restore the cause (`gh` installed, `gh auth login`, network) and rerun it before releasing. A failed lookup is never a pass.
4. The owner pushes a `vMAJOR.MINOR.PATCH` tag for a commit on `main` that contains the build-only workflow. A tag on an older commit uses that commit's workflows and can still trigger the legacy deployment. Wait for **Build production images** to publish both immutable ECR images.
5. Run `task release:global -- v0.17.0` for AWS or `task release:cn -- v0.17.0` for the Hangzhou ECS. Both tasks use the current workflow on `main` to dispatch the chosen deployment. The task reports dispatch. Verify success in GitHub Actions.
6. To retry or roll back, select the intended existing ECR tag with the same task. The China workflow also requires the repository variable `CN_DEPLOY_ENABLED=true`; leave it disabled while the review site is being prepared.

The deploy jobs use the `production-global` and `production-cn` GitHub environments with deployment branches restricted to `main`. The `v*` build role can publish images. The separate deploy roles can only perform their respective deployment steps. The China job reads the pinned ECR digest, sends the archive over OSS, and triggers the Hangzhou host. HomeLab still deploys on pushes to `main`.

Before enabling either manual workflow in production, apply the matching AWS role configuration and the Aliyun trust expansion, and verify their OIDC bindings. Keep legacy trust during the transition. Run a fresh production build only after the build-only workflow is on `main`.
