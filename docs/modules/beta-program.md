# Closed beta program: current behaviour

How the closed beta works as the code on `main` does it today: programs, invite links, the claim page, membership and its history, join credits, feedback rewards and the admin pages that run them. This is a **module doc** ([what goes in one](../agents/domain.md#module-docs)): it says what the code does, not why or how it got here. The rules are in [ADR-123](../architecture/adr-123-beta-program-end-date-and-membership-history.md) (which restates the superseded [ADR-115](../architecture/adr-115-closed-beta-claim-page-shows-invite-before-sign-in.md) and [ADR-102](../architecture/adr-102-closed-beta-invite-links-and-join-credits.md)) and [ADR-111](../architecture/adr-111-beta-feedback-rewards.md). Parts of ADR-123 are not built; the lists below say which. The trial subscription of [ADR-100](../architecture/adr-100-trial-subscriptions-deferred.md) is deferred and **not built**. The code is the final authority; where this doc and the code disagree, the doc is the bug. A PR that changes a rule described here updates this doc in the same PR.

The code: the `beta` package in `enx-api/beta/` (`enx-api/beta/beta.go` claim rules, `enx-api/beta/admin.go` admin rules, `enx-api/beta/membership.go`), its SQL in `enx-api/beta/adapters/`, its HTTP in `enx-api/beta/httpapi/`, the tables in `enx-api/utils/sqlitex/beta_models.go`, the join-credit grant in `enx-api/billing/credit/beta.go`, and in `enx-ui` the claim page, the `/beta` page, the `/account` badge and the admin pages.

How credits are held, spent and granted in general, including the join-credit ledger grant, is in [credits-and-ai-access.md](credits-and-ai-access.md). This doc does not restate it.

## 1. What it does for the user

- An admin creates a **beta program** with a name and a join-credit amount, then makes **invite links** for it. A tester opens `/join/<token>`, sees what the beta is and what it gives, signs in, and presses **Join the beta**. The claim makes them a **member** and grants the program's **join credits** (see [credits-and-ai-access.md](credits-and-ai-access.md)).
- While a user is in at least one program, `/account` shows a **Beta Tester** badge.
- A new member may get a welcome email (when the deployment enables it).
- The public `/beta` page explains the beta, the credits, how to install the extension, how to send feedback and the monthly feedback reward.
- Good feedback may earn bonus credits. The owner reviews feedback by hand and issues them as an admin grant; the code has no reward feature.
- An admin ends a program by hand, removes a member, or revokes a link.

## 2. Main flows

**Create a program.** On `/admin/beta` the admin enters a name and join credits (1 to 5000; the field is prefilled with the Pro monthly credits when that is a valid amount). `Admin.CreateProgram` validates, `AdminStore.CreateProgram` stores it. The join credits are fixed at creation: no endpoint edits them. The create API also requires an end date (`ends_at`, at most 367 days ahead): the program counts as ended from that instant. The `/admin/beta` form has a required **End date** picker: it defaults to the same day next month (clamped to the last day of that month), accepts any browser-local day from today up to today + 365 days, and sends the end of that day (23:59:59.999, browser time zone) as `ends_at`. Each program card shows Running with its end date, or Ended on the `ended_at` date; programs without an end date show none. There is no expiry setting for its credits.

**Create and revoke a link.** `Admin.CreateLink` takes a claim cap (1 to 1000), an optional single allowed email and an optional expiry in the future, and gives the link a fresh 24-byte random URL-safe token. A program that has ended refuses new links (`ErrProgramEnded`). The admin page copies the full `/join/<token>` URL. `RevokeLink` sets `revoked_at` once; a second revoke keeps the first timestamp. The link list shows each link's state: `active`, `revoked`, `expired`, `full` or `program_ended` (`LinkState`).

**Preview a link.** `GET /api/beta/invite-previews/:token` is public and never cached: it answers the link-level state (`EvaluateLink`) plus the program name and join credits for any visitor, signed in or not. `GET /api/beta/invites/:token` is the signed-in version and also applies the account rules (`Evaluate`). Neither writes anything and neither returns the allowed email.

**The claim page `/join/<token>`.** Signed out and claimable, the page shows what the beta gives (credits, early features, the badge, feedback rewards), a link to `/beta` that opens in a new tab, and **Create account** and **Sign in** links that return to the same page. It shows no join button. A link that cannot be used (not found, revoked, expired, full, program ended) says so before sign-in. Signed in, the page shows the signed-in email and a **Join the beta** button; nothing is claimed without the click. After a successful claim it shows the credits granted, a **Set up Catglish** button to `/welcome` and an `/account` link. Refusals that depend on the account (wrong email, already a member, already joined) show after sign-in. The page and `/beta` are localised by the UI-language choice ([ADR-106](../architecture/adr-106-ui-language-follows-last-page.md)); `/beta?invite=<token>` makes `/beta` show the join-credit amount when that link is still claimable.

**Claim.** `POST /api/beta/invites/:token/claim` runs `Store.Claim` in one transaction:
1. `Evaluate` decides the state, in this order: not found, program ended, unavailable (no identity HMAC, no account email, or the program's join credits are 0 or less), already a member, already claimed, revoked, expired, wrong email (compared without case, trimmed), full.
2. If claimable, it raises the link's `claim_count` with a conditional update that only succeeds below `max_claims`; a failed update answers `full`.
3. It inserts the `beta_memberships` row and a `beta_claim_records` row (the identity HMAC of the account email, kept per program).
4. It grants the join credits with `GrantBetaTx` in the same transaction. Any failure rolls back everything, including the count. The ledger rules for the grant are in [credits-and-ai-access.md](credits-and-ai-access.md).

A refused claim answers with the state as `code` and an English message: 404 not found, 503 unavailable, 409 for every other refusal. A unique-key conflict from a concurrent claim is re-classified from committed data. A user in deletion or without a users row fails with `deletion_in_progress` (503, `Retry-After: 60`) or `user_not_found` (401).

**Welcome email.** Only the call that created the membership sends it, after the commit, once, within a 5-second timeout. A failed send is logged and never fails the claim. The email names the program and credits and links `/welcome` and `/beta`. It includes the Telegram tester-group line only when `beta.telegram-group-url` is set. When `beta.welcome-email-enabled` is false (the default) no mailer is wired and no email is sent.

**End a program (manual).** On `/admin/beta` the admin presses **End program** and confirms. `AdminStore.EndProgram` sets the program's `ended_at` and, in the same transaction, sets `ended_at` and `end_reason = program_ended` on every membership still active. Ending an ended program changes nothing. Its links then read `program_ended`, and previews and claims answer `program_ended`. Ended programs cannot restart. A program created with an end date (`ends_at`, required on create, ADR-123) counts as ended from that instant even before any sweep: previews, claims, link creation and the admin link states treat it as ended, the list reports `ended_at = ends_at`, and a manual end or a member removal stores `ends_at` (and `program_ended` for memberships) instead of the click time. Programs from before `ends_at` existed have none and end by hand only. Credits already granted are not taken back.

**End at the end date (automatic).** `runBetaProgramEnd` in `enx-api/enx-api.go` runs `ProgramSweeper.EndDuePrograms` once at startup and then hourly. It lists the programs with `ended_at` null and `ends_at` passed, then for each one, in its own writer transaction, rechecks that it is still due and sets the program's `ended_at` and every active membership's `ended_at` to the program's `ends_at` (not the sweep time) with `end_reason = program_ended`. A program an admin extended after the list was taken is skipped. A failed program rolls back, is logged and is retried on the next pass; the pass goes on with the other programs. Credits and `GRANT_BETA` rows are untouched. Before the sweep has run, `ListMembers`, `MembershipsOf` and `ActiveProgramNames` (the `/api/me` badge) already treat a membership of a program past its `ends_at` as ended at `ends_at` with `program_ended`; a removed membership keeps its own date and reason.

**Extend a program.** `PATCH /api/admin/beta/programs/:id` with `{"ends_at": <integer Unix ms>}` calls `AdminStore.ExtendProgram`. Inside the writer transaction it requires a running program (`ended_at` null) with a stored `ends_at` still in the future (a request that takes the lock at `ends_at` or later is refused), a new `ends_at` strictly later than the stored one and at most 367 days ahead. Every refusal is a 4xx and changes nothing; the 365-calendar-day limit is the date picker's ([#1857](https://github.com/wiloon/enx/issues/1857)).

**Remove a member.** The admin members list has **Remove** with a confirmation. `AdminStore.RemoveMember` sets `ended_at` and `end_reason = removed` on an active membership; an ended one keeps its timestamp and reason. Credits are not taken back. A removed member who claimed before cannot claim the same program again (`already_claimed`).

**Badge.** `GET /api/me` returns `betaPrograms`, the names of the programs the user is in now (`ActiveProgramNames`, memberships with no `ended_at` in a program not past its `ends_at`). `/account` shows a **Beta Tester** badge, with the names as its tooltip, when the list is not empty. After every membership ends, no badge shows. There is no separate "beta participant" mark.

**Membership history.** Every membership of a user, ended ones included, newest first (`MembershipsOf`), appears in the **Beta memberships** card of the admin user page: program, start, end with its reason (`program_ended` or `removed`), or "Active", and the credits granted. The user cannot see this list on `/account`. Deleting the account deletes the user's memberships; claim records stay (ledger rows: [credits-and-ai-access.md](credits-and-ai-access.md)).

**Feedback reward (manual).** There is no code path for it. The workflow of [ADR-111](../architecture/adr-111-beta-feedback-rewards.md) Decisions 1–3 is: once a month the owner reviews the previous month's feedback (feedback goes through the normal feedback channels). Only feedback sent while the tester was an active member counts, as the `/beta` copy says; membership at review time is not checked. The owner decides whether to reward each one that led to a real improvement, and issues the credits with the admin grant (`GrantAdmin`, described in [credits-and-ai-access.md](credits-and-ai-access.md)) with a note such as "beta feedback reward", the month and the feedback. The limit of 300 credits per tester per month is the owner's to keep during review; no code checks it. The generic admin-grant cap and reason rule apply and are in the credits doc. `/beta` tells testers about the reward, the cap and that it can change or end.

## 3. Data and state

| What | Where | Notes |
| --- | --- | --- |
| Programs | `beta_programs` (`BetaProgram`) | `name`, `join_credits` (1 to 5000, fixed at creation; 0 on rows from before the column, which cannot be claimed), `created_at`, `ended_at` (null while running), `ends_at` (Unix ms, required on create, at most 367 days ahead; null on older rows). |
| Invite links | `beta_invite_links` (`BetaInviteLink`) | Unique `token`, `max_claims` (1 to 1000), `claim_count`, optional `allowed_email`, `expires_at`, `revoked_at`. |
| Memberships | `beta_memberships` (`BetaMembership`) | One row per (program, user). The link used, `credits_granted`, `started_at`, `ended_at`, `end_reason` (`program_ended` or `removed`). Kept after ending; deleted with the account. |
| Claim records | `beta_claim_records` (`BetaClaimRecord`) | One row per (program, identity HMAC). Survives account deletion, so the same identity cannot claim the program again. |
| Config | `beta.welcome-email-enabled` (default false), `beta.telegram-group-url` (default empty) | Env `BETA_WELCOME_EMAIL_ENABLED`, `BETA_TELEGRAM_GROUP_URL` (`enx-api/config/config.go`). |
| Admin audit | log lines `beta admin: action=… admin=… program=<id>` | Identifiers only, never a full token or email. |

Limits: join credits 1 to 5000 (`MaxJoinCredits`), claim cap 1 to 1000 (`MaxLinkClaims`), welcome email timeout 5 seconds (`WelcomeTimeout`). The join-credit ledger rows and balances are in [credits-and-ai-access.md](credits-and-ai-access.md).

## 4. Rules

| Rule | Owning ADR | Code |
| --- | --- | --- |
| A claim is decided by `Evaluate` in a fixed order and is one transaction: count, membership, claim record and credits all succeed or none do | ADR-123 (Decisions 4, 5) | `Evaluate` in `enx-api/beta/beta.go`, `Store.Claim` in `enx-api/beta/adapters/store.go` |
| A program grants its own join credits, fixed at creation, 1 to 5000 | ADR-123 (Decision 4) | `CreateProgram`, `MaxJoinCredits` in `enx-api/beta/admin.go` |
| A user has at most one membership per program; a claim record per (program, identity) blocks a second claim, even after account deletion | ADR-123 (Decision 5) | `BetaMembership`, `BetaClaimRecord` in `enx-api/utils/sqlitex/beta_models.go` |
| No identity HMAC or no account email: the claim is refused with 503 | ADR-123 (Decision 5) | `Evaluate` (`StateUnavailable`), `refusals` in `enx-api/beta/httpapi/handler.go` |
| The allowed email is compared without case, trimmed; the preview never shows it | ADR-123 (Decisions 2, 4) | `Evaluate` in `enx-api/beta/beta.go`, `previewBody` in `enx-api/beta/httpapi/handler.go` |
| A claim cap is 1 to 1000 and cannot be exceeded under concurrent claims | ADR-123 (Decisions 1, 4) | `MaxLinkClaims`, `CreateLink` in `enx-api/beta/admin.go`, the conditional update in `Store.Claim` |
| A link token is 24 random bytes, URL-safe | ADR-123 (Decision 1) | `newToken` in `enx-api/beta/admin.go` |
| The link preview works without sign-in, is never cached and returns only the link-level state, program name and credits | ADR-123 (Decision 2) | `PreviewLink`, `EvaluateLink`, `LinkStatus` in `enx-api/beta/beta.go` and `enx-api/beta/httpapi/handler.go` |
| The claim page shows no join button until sign-in, and claims only on click | ADR-123 (Decision 2) | `BetaJoin` in `enx-ui/src/components/beta/BetaJoin.tsx` |
| A successful claim offers `/welcome` and `/account`, with no redirect | ADR-123 (Decision 3) | `BetaJoin` in `enx-ui/src/components/beta/BetaJoin.tsx` |
| Ending a program ends its active memberships with `program_ended` and invalidates its links; credits are not taken back | ADR-123 (Decisions 1, 4, 6) | `AdminStore.EndProgram` in `enx-api/beta/adapters/admin.go`, `LinkState` in `enx-api/beta/admin.go` |
| A program ends by hand or at its `ends_at` (programs without one end by hand only); ended programs cannot restart or take new links | ADR-123 (Decisions 4 and 6) | `AdminStore.EndProgram`, `AdminStore.CreateLink` in `enx-api/beta/adapters/admin.go` |
| Admins can extend a running program only before its `ends_at`; reads treat it as ended from `ends_at`, and the startup and hourly sweep persists that end | ADR-123 (Decisions 6 and 8) | `ProgramSweeper` in `enx-api/beta/adapters/program_sweep.go`, `AdminStore.ExtendProgram` with `ValidateExtension` in `enx-api/beta/admin.go`, `membershipEnd` in `enx-api/beta/adapters/admin.go` |
| Removing a member sets `removed`; an already-ended membership is unchanged; a membership still open in a program past its `ends_at` gets that end and `program_ended` | ADR-123 (Decision 6) | `AdminStore.RemoveMember` in `enx-api/beta/adapters/admin.go` |
| Admin beta actions are audited by identifiers only | ADR-123 (Decision 6) | `audit` in `enx-api/beta/httpapi/admin.go` |
| `/account` shows a Beta Tester badge while the user has an active membership | ADR-123 (Decision 7) | `ActiveProgramNames` in `enx-api/beta/adapters/memberships.go`, `GetMe` in `enx-api/account/httpapi/me.go`, `enx-ui/src/app/(default)/(app)/account/page.tsx` |
| The admin user page lists all of a user's memberships, ended ones included | ADR-123 (Decision 7) | `MembershipsOf` in `enx-api/beta/adapters/memberships.go`, `BetaMemberships` in `enx-ui/src/app/(default)/(app)/admin/users/[id]/page.tsx` |
| Memberships are deleted with the account; claim records stay | ADR-123 (Decision 7) | the `beta_memberships` entry in `enx-api/repo/account.go` |
| The welcome email is sent once, after commit, with one attempt; failure never fails the claim; off unless configured | convention, no ADR (ADR-115 Decision 4 only says what the email says about credit expiry; timing, retry and configuration are the implementation's) | `Service.Claim` in `enx-api/beta/beta.go`, `NewWelcomeMailer` in `enx-api/beta/adapters/welcome.go` |
| Feedback rewards are issued by hand as an admin grant; the owner keeps the 300-a-month cap and reviews monthly | ADR-111 (Decisions 1–3) | no code path; the grant is `GrantAdmin` in `enx-api/billing/credit/admin.go` (pool and ledger: [credits-and-ai-access.md](credits-and-ai-access.md)) |

**Where the code and an ADR disagree** (the code is described above; none of these is decided here):

- ADR-123 Decisions 4 and 8: join credits can expire, chosen per program. The code has no expiry setting, and `GrantBetaTx` in `enx-api/billing/credit/beta.go` grants to the pool described in [credits-and-ai-access.md](credits-and-ai-access.md).
- ADR-123 Decision 4: the credits' expiry is stated wherever they are offered. `/beta?invite=<token>` shows only the amount (`getCreditsAmount` in `enx-ui/src/components/beta/BetaCredits.tsx`, copy in `enx-ui/messages/en.json` and `enx-ui/messages/zh.json`), with no expiry copy.
- ADR-123 Decision 2: the public preview carries the credits' expiry mode. `previewBody` in `enx-api/beta/httpapi/handler.go` returns only `state`, `programName` and `credits`.
- ADR-123 Decision 7: the member sees their own beta history and keeps a participant mark after it ends. The history is on the admin user page only, and `/account` shows only the active-member badge.

## 5. Code map and tests

| Part | Code | Tests that pin it (`Test…` names, in the file named) |
| --- | --- | --- |
| Claim rules and order | `enx-api/beta/beta.go` | in `enx-api/beta/beta_test.go`: `TestEvaluateStatesInPrecedenceOrder`, `TestEvaluateLinkStatesInPrecedenceOrder`, `TestEvaluateLinkAgreesWithEvaluateForACleanAccount`, `TestPreviewLinkReportsProgramOnlyWhenFound` |
| Claim transaction | `enx-api/beta/adapters/store.go`, `enx-api/billing/credit/beta.go` | in `enx-api/beta/adapters/store_test.go`: `TestClaimWritesCountMembershipRecordAndGrant`, `TestRaceForTheLastSlot`, `TestRaceDuplicateClaimsOfOneAccountAndOneIdentity`, `TestClaimRollsBackOnEveryWriteFailure`, `TestIdentityStaysClaimedAfterAccountDeletionButNotInAnotherProgram`, `TestEndedMembershipIsAlreadyClaimedAndRefusalsWriteNothing` |
| Invite endpoints | `enx-api/beta/httpapi/handler.go` | in `enx-api/beta/httpapi/handler_test.go`: `TestInviteStatesOverHTTP`, `TestClaimableThenAlreadyMember`, `TestDeletionRaceAndMissingUserMappings`; in `enx-api/server/beta_invite_preview_test.go`: `TestE2E_BetaInvitePreviewStatesWithoutSignIn`, `TestE2E_BetaInvitePreviewHidesRestrictionAndIgnoresWhoAsks`, `TestE2E_BetaInvitePreviewWritesNothing` |
| Join credits per program | `enx-api/beta/admin.go`, `enx-api/server/router.go` | in `enx-api/beta/httpapi/admin_test.go`: `TestCreateProgramStoresJoinCreditsAndRejectsInvalidOnes`, `TestListProgramsOffersTheProCreditsAsDefaultWhenValid`, `TestEachProgramGrantsItsOwnJoinCredits`; in `enx-api/server/beta_join_credits_test.go`: `TestE2E_BetaClaimGrantsProgramJoinCreditsWithoutProCredits` |
| Admin programs, links, members | `enx-api/beta/admin.go`, `enx-api/beta/adapters/admin.go`, `enx-api/beta/httpapi/admin.go` | in `enx-api/beta/httpapi/admin_test.go`: `TestAdminProgramLifecycleKeepsCreditsAndHistory`, `TestAdminRevokeLinkIsIdempotent`, `TestAdminCreateLinkValidation`, `TestAdminRoutesRequireAnAdmin` |
| Welcome email | `enx-api/beta/adapters/welcome.go`, `enx-api/email/email.go` | in `enx-api/beta/httpapi/welcome_test.go`: `TestClaimSendsOneWelcomeEmail`, `TestWelcomeEmailWithoutTelegramLinkLeavesTheLineOut`, `TestRepeatedAndRefusedClaimsSendNothingMore`, `TestFailingSendKeepsTheClaimAndLogsOneError`, `TestDisabledWelcomeEmailMakesNoRequest` |
| Membership history, badge | `enx-api/beta/adapters/memberships.go`, `enx-api/account/httpapi/me.go`, `enx-api/adminuser/service.go`, `enx-api/server/beta_wiring.go` | `TestMembershipQueries` (`enx-api/beta/adapters/memberships_test.go`), `TestGetMeCarriesActiveBetaProgramNames` (`enx-api/account/httpapi/me_test.go`), `TestDetailListsAllBetaMemberships` (`enx-api/adminuser/handler_test.go`), `TestE2E_BetaMembershipsOnMeAndAdminDetail` (`enx-api/server/beta_account_test.go`), `TestBetaGrantInTheAdminTimelineAndUserHistory` (`enx-api/beta/httpapi/admin_test.go`) |
| Program end sweep, extension | `enx-api/beta/adapters/program_sweep.go`, `enx-api/beta/adapters/admin.go`, `enx-api/enx-api.go` | in `enx-api/beta/adapters/program_sweep_test.go`: `TestSweepEndsDueProgramsAtTheirScheduledEnd`, `TestSweepSkipsAProgramExtendedAfterSelection`, `TestSweepFailureRollsBackThatProgramAndContinues`, `TestReadsTreatAMembershipOfAPastDueProgramAsEnded`; `TestE2E_BetaBadgeOmitsAnOverduePrograms` (`enx-api/server/beta_account_test.go`); `TestBetaProgramEndJobEndsAnOverdueProgramInItsStartupPass` (`enx-api/beta_program_end_job_test.go`); `TestExtendProgramStoresALaterEnd`, `TestExtendProgramRefusesInvalidRequestsAndChangesNothing`, `TestExtendProgramRefusesAProgramThatEndedOrIsDue` (`enx-api/beta/httpapi/program_extend_test.go`) |
| Existing databases | `enx-api/utils/sqlitex/beta_models.go` | `TestPreChangeDatabaseMigratesAndKeepsHistory` in `enx-api/beta/httpapi/migration_test.go` |
| Claim page and `/beta` | `enx-ui/src/components/beta/BetaJoin.tsx`, `enx-ui/src/lib/betaJoin.ts`, `enx-ui/src/components/beta/BetaCredits.tsx`, `enx-ui/src/app/[locale]/beta/BetaView.tsx` | `enx-ui/src/components/beta/__tests__/BetaJoin.test.tsx`, `enx-ui/src/lib/__tests__/betaJoin.test.ts`, `enx-ui/src/components/beta/__tests__/BetaCredits.test.tsx`, `enx-ui/src/app/[locale]/__tests__/beta.test.tsx`, `enx-ui/e2e/beta-join.spec.ts`, `enx-ui/e2e/beta.spec.ts` |
| `/account` badge | `enx-ui/src/app/(default)/(app)/account/page.tsx` | `enx-ui/src/app/(default)/(app)/account/__tests__/page.test.tsx` |
| Admin pages | `enx-ui/src/app/(default)/(app)/admin/beta/page.tsx`, `enx-ui/src/app/(default)/(app)/admin/users/[id]/page.tsx` | `enx-ui/src/app/(default)/(app)/admin/beta/__tests__/page.test.tsx`, `enx-ui/src/app/(default)/(app)/admin/users/[id]/__tests__/page.test.tsx` |

Feedback rewards have no code and so no tests.

## 6. Work in progress

- [#1777](https://github.com/wiloon/enx/issues/1777): module docs (ADR-142).
