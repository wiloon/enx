# ENX API

### Billing startup

The durable billing path is always enabled (ADR-067). A fresh database is initialized with the current schema. An already initialized, supported database can be reopened. Legacy billing databases and unsupported schema versions are rejected before any writes or background workers; export the old database and initialize a fresh database during the owner-controlled release. The application never resets a database automatically.

### Authentication

`AUTH_PROVIDER` defaults to `clerk`. For an isolated Logto deployment, set
`AUTH_PROVIDER=logto` and configure the verifier:

| Variable | Value |
| --- | --- |
| `OIDC_ISSUER` | Logto OIDC issuer URL |
| `OIDC_JWKS_URL` | Logto JWKS endpoint |
| `OIDC_AUDIENCE` | API resource indicator |
| `OIDC_ALLOWED_SIGNING_ALGORITHMS` | `ES384` |
| `OIDC_AUTHORIZED_PARTIES` | Space-separated permitted application IDs |
| `OIDC_AUTHORIZED_PARTY_CLAIM` | Token claim containing the application ID |
| `OIDC_NAME_CLAIM` | Profile name claim (defaults to `name`) |
| `LOGTO_MANAGEMENT_CLIENT_ID` | Server-only M2M client ID for the Logto Management API (optional; set with secret and resource) |
| `LOGTO_MANAGEMENT_CLIENT_SECRET` | Server-only M2M client secret for the Logto Management API |
| `LOGTO_MANAGEMENT_RESOURCE` | Logto Management API resource indicator (for example `https://default.logto.app/api`) |

The existing subject, email and image claim mappings also apply. The
`CLERK_AUTHORIZED_PARTIES` setting continues to govern CORS. Setting the three
Logto Management API variables (together with `ACCOUNT_EMAIL_HMAC_KEY`,
`OIDC_SUBJECT_CLAIM=sub`, and an HTTPS `OIDC_ISSUER` ending in `/oidc`; loopback
HTTP is allowed only with `ENX_DEV_MODE=true`) enables
`POST /api/admin/users/:id/revoke-sessions` using `read:users` and
`update:users`; deletion, disable and restore remain unavailable until #2789
and #2790.
