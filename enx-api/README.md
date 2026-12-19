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

The existing subject, email and image claim mappings also apply. The
`CLERK_AUTHORIZED_PARTIES` setting continues to govern CORS. Logto account
management remains unavailable until #2077.
