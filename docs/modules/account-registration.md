# Account registration attempts

[ADR-176](../architecture/adr-176-enx-registration-authorization.md) uses a short-lived ENX attempt to bind consent to one verified external authentication transaction.

- **Started.** `POST /api/account/registrations/start` accepts `{provider,app}`. The installed provider adapter and the server allowlist in `account.registration-apps` select the provider, app, issuer and deployment. A missing adapter or app returns 403 `registration_provider_unavailable` before allocation. Success returns 200 `{attempt,expires_at,handoff}`. The handoff is the adapter's provider redirect URL. The expiry is a Unix timestamp in seconds set at start, ten minutes ahead.
- **Verified.** The start adapter receives the server-generated attempt ID, correlation and scope. Once the provider transaction exists, the adapter calls `Registrations.Bind` with those values and the transaction identifier. Only that same binding can be retried. After verifying the provider return for that transaction and matching its correlation, the adapter calls `Registrations.Complete`. It supplies a verified subject plus any verified email, WeChat unionid, name, avatar and method from the transaction. Email and unionid have separate fields. The adapter delivers the returned credential only through that transaction's verified return handoff. Matching completion retries return the original credential and expiry.
- **Confirmed.** `POST /api/account/registrations/confirm` accepts `{attempt,confirmation,confirm:true}`. A valid request commits consent and evidence together and returns 200 `{evidence,expires_at}`. Retry with the same request after a lost response. Concurrent and sequential retries recover the same evidence and original expiry.

- **Redeemed.** `POST /api/account/registrations` accepts `{provider,evidence}` and returns 200 `{id}`. Redemption and retry require the active authentication provider and the full bound scope to be currently allowed. A single transaction admits the verified identity, finds or creates its account, runs the new-account hooks for a new account, and records consumption against the returned ID. A valid retry returns that ID while the account exists and the evidence is unexpired.

Failures have `{success:false,code,message}`. Malformed requests, including confirmation without literal `true`, return 400 `invalid_request`. Unknown attempts, mismatched credentials and expired attempts return 403 `registration_confirmation_invalid`; start a new attempt. A confirmation storage failure returns 500 `internal_error`; retry the same request.

Set `ACCOUNT_REGISTRATION_APPS` to a JSON array of objects with `provider`, `app`, `issuer` and `deployment` fields, or use `[[account.registration-apps]]` tables in TOML. Each provider and app pair identifies one scope.

Redemption returns 403 `registration_evidence_invalid` for invalid, expired or out-of-scope evidence, `account_disabled` for a disabled account, and `email_required` when the verified profile lacks a required email. Logto email is optional. A failed commit returns 500 `internal_error` and the same evidence can be retried. Only a route-level 404 signals an older API.

The registration routes bypass ordinary provisioning middleware. A session token has no authority over an attempt. The startup-and-hourly cleanup deletes expired attempts and consumption records. An attempt stops accepting transitions and retries at its original expiry, even before cleanup.

Account deletion removes the subject’s verified and confirmed attempts in the local deletion transaction and clears the account link on its consumption records. The attempt IDs and original expiries remain in those records until cleanup. Registering again requires fresh authorization. Trial eligibility follows the retained trial record and the admin `resetTrial=true` option.

Provider verification and callback delivery belong to #2668 and #2669. Both adapters can install their start handoff in the server's registration composition and use the same server-only binding and completion methods.
