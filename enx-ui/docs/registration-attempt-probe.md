# Clerk registration attempt probe

On 2026-12-29, an isolated local instance of enx-ui used the approved HomeLab
Clerk development instance to exercise the [ADR-173 registration boundary](../../docs/architecture/adr-173-explicit-account-provisioning.md).
The existing `/sign-up` widget completed a real Clerk sign-up. The callback
could verify that specific completion after the probe recorded the pending
Clerk sign-up ID against the ENX attempt. The ordinary session returned by the
widget contained neither the ENX attempt ID nor a way to recover the completed
sign-up from the authenticated Clerk client. A fresh session and a live
attempt cookie alone therefore provided insufficient evidence.

## Environment and isolation

- `@clerk/nextjs` 7.15.3, `@clerk/backend` 3.41.0, browser ClerkJS 6.50.6,
  `@clerk/testing` 2.3.22, Next.js 16.5.3, and Playwright 1.66.1.
- Used the [documented development-key process](../../docs/agents/testing.md#e2e-and-clerk-sign-in)
  and the development instance's test keys. Next.js listened on
  `http://localhost:3000` with `AUTH_PROVIDER=clerk` and `EDITION=global`.
  The sign-up and sign-in force-redirect URLs pointed to an isolated
  `/registration-probe` route handler. It returned JSON only and called the
  Clerk Backend API for identity checks. There was no ENX account or credit
  operation in the handler.
- Before requesting a Clerk Testing Token or opening a widget, the probe set
  `API_BASE_URL=http://127.0.0.1:18092` to the existing
  `e2e/request-sentinel.mjs`. A canary GET through the relay returned 503 and
  incremented the sentinel to one. The run then reset the counter. Browser
  interception blocked `/api/**` and `/trpc/**` and allowed only the local
  app, the configured Clerk frontend origin and the JS CDN. Service workers
  were disabled.
- Each flow used a fresh browser context and Clerk's development Testing Token.
  Registration used random `+clerk_test` fixtures and the
  [documented test email code](https://clerk.com/docs/guides/development/testing/test-emails-and-phones).
  The sign-in control used the approved existing fixture. The browser did
  not export its storage state and the report records only endpoint classes,
  status codes and comparisons.

## Reproduce the provider checks

1. In a disposable worktree, add the temporary route handler outside `/api`
   and the app layout. Use the development settings above and run a
   throwaway Playwright spec through the repository's e2e hook. Give the
   handler a POST that generates a random attempt ID, stores it with a
   ten-minute deadline in memory, and sets it as a path-scoped HTTP-only
   SameSite=Lax cookie. Reproduce the relay canary and set up browser
   blocking before opening either flow.
2. Issue an attempt in a signed-out browser and open the site's real
   `/sign-up` widget. Submit a fresh test email. Before entering the test
   verification code, capture only the Clerk sign-up ID from the response
   to the configured Clerk frontend's `POST /v1/client/sign_ups`. In the
   same browser context, POST that ID to the temporary handler. Have the
   server fetch it through `clerkClient().signUps.get(id)` and record the
   ID once on the live ENX attempt after verifying the Clerk record was
   incomplete and had no created session or user.
3. Finish email verification in the widget and follow the automatic
   redirect to the temporary handler. Use Clerk middleware and server
   `auth()` to verify the session. Compare `iss` with the configured
   instance and `azp` with the loopback origin. With the same development
   key, fetch the recorded sign-up, the session and the user. Require a
   complete sign-up whose `createdSessionId` and `createdUserId` match
   the current session and subject. Check that the session is active, that
   it belongs to that user, and that the user's primary email is verified.
   A Clerk Backend lookup is the authority for those comparisons. Keep
   the browser-supplied ID as a lookup candidate.
4. Repeat the completion check with a mismatched attempt ID. Mark the valid
   record consumed and repeat completion to test replay, then put its
   deadline in the past. Try the same session with a newly issued,
   unassociated attempt and again after clearing only the attempt cookie.
5. In another fresh context, issue and associate a live ENX attempt with a
   second Clerk sign-up, leaving its verification pending. In that same
   browser, use `@clerk/testing`'s `clerk.signIn({ page, emailAddress })`
   with the approved existing fixture. This uses Clerk's real sign-in endpoint
   with a development sign-in ticket and activates the resulting session.
   Visit the temporary completion handler with the original attempt cookie
   intact.
6. Read the sentinel counter and the sanitized browser navigation and relay
   observations. Delete any Clerk users created for the disposable test
   identities by querying only those generated fixture addresses. Remove
   the temporary route, spec, config and test artifacts.

## Observed server outcomes

| Case | Clerk evidence at completion | Attempt outcome |
| --- | --- | --- |
| Live attempt before verification | No signed-in session | Pending |
| Explicit sign-up with the recorded pending Clerk ID | Complete sign-up matches the active session, verified subject and configured instance | Verified |
| Mismatched attempt ID | Same verified Clerk completion | Rejected as mismatched |
| Replay after first consumption | Same verified Clerk completion | Rejected as consumed |
| Deadline set in the past | Same verified Clerk completion | Rejected as expired |
| Same session with a different live attempt or no attempt | Active verified session without an associated completion | Unverified |
| Existing user signs in in the browser with a pending registration | Active verified session for the existing user while the recorded Clerk sign-up remains incomplete | Original attempt stays live and unverified |

The server observed the sign-up handshake as local `/sign-up` 307, Clerk
307, local `/sign-up` 307 then 200, and a final 200 at the local probe.
Browser interception blocked two same-origin API GETs during sign-in. There
were no browser relay responses and zero sentinel hits after the canary reset.
The observed flows created no ENX accounts and granted no ENX credits. The
completed disposable Clerk user was deleted. The second disposable sign-up
produced no Clerk user.

## Limits for #2575

Clerk reported email enabled for registration and disabled as a first factor
for sign-in. The email-code sign-in returned `form_param_format_invalid` for
`identifier`. Password sign-in returned `form_param_value_invalid` for
`strategy`. The sign-in control used the instance's real development ticket
flow. Social sign-in was outside the experiment.

The association was written by the probe before verification. The experiment
used a Playwright listener at the real widget's frontend response to get the
pending ID. It did not establish a production hook for obtaining and
associating that ID. The recorded association explains the positive result.
The stock callback alone gave session identity and left the attempt
unverified. The probe's in-memory deadline and consumption checks covered
sequential requests in one process. Production account provisioning is
tracked in #2555. These observations apply to the tested Clerk development
instance and email verification flow.
