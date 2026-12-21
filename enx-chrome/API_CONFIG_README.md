# API Configuration Guide

The API server, website and identity provider an extension build talks to are
fixed when it is built. There is no runtime switch: the Options page only shows
what the build was made for.

## Build Target Table

**File**: `src/config/targets.ts`

One target per deployment. `vite.config.ts` picks the entry from the Vite mode
(or `VITE_ENV`) at build time, applies any overrides, and stamps the result
into the generated `manifest.json` (`src/config/manifest.ts`) and into the
bundle, where `src/config/env.ts` reads it. Only the selected target ends up in
the bundle; a production package carries none of the development or homelab
values.

| Target        | Build command                           | API                          | UI                       |
| ------------- | --------------------------------------- | ---------------------------- | ------------------------ |
| `development` | `task build-dev`                        | `http://localhost:8091`      | `http://localhost:3000`  |
| `homelab`     | `task build`                            | `https://enx-api.wiloon.lab` | `https://enx.wiloon.lab` |
| `production`  | `task build-prod` / `task package-prod` | `https://api.catglish.com`   | `https://catglish.com`   |

## Overrides

Global target values can be overridden per build without editing the table:
`VITE_API_BASE_URL`, `VITE_FRONTEND_BASE_URL`, `VITE_CLERK_PUBLISHABLE_KEY`,
`VITE_CLERK_SYNC_HOST`, `VITE_ENX_UI_ORIGINS` and `VITE_CONTENT_SCRIPT_ORIGINS`
(both comma-separated). Set them in the environment or in a `.env` /
`.env.[mode]` file:

```bash
VITE_API_BASE_URL=http://192.168.50.71:8090 task build
```

For global builds, the resolved `VITE_ENV` selects the target ahead of the mode:

```bash
VITE_ENV=development
```

## Site Recognition

Each target also declares the sites the content script adapts to, and only the
selected target's lists reach the build:

- `uiOrigins`: enx-ui. Its pages get the content script, the Reader adapter
  (`/reader`, `/welcome`), the web -> extension channel
  (`externally_connectable`) and the `data-enx-extension` /
  `data-enx-learning` stamps on `<html>`. Matched by exact host, port included.
- `rssxOrigins`: the RSSX Reader (homelab and development only). These pages get
  the content script and the RSSX adapter, but no host permission and no
  external channel.
- `contentScriptOrigins`: generic sites that get the content script and a host
  permission but stay ordinary sites. Empty in every target; the E2E build sets
  it to the fixture server with `VITE_CONTENT_SCRIPT_ORIGINS`.

A production build therefore treats the homelab, localhost and RSSX hosts as
ordinary sites.

## Using a Local API

1. Start the local API server:

   ```bash
   cd enx-api
   task dev  # or task run
   ```

2. Build the extension against it, then reload it on `chrome://extensions`:

   ```bash
   cd enx-chrome
   task build-dev
   ```

To point a homelab build at another API server instead, rebuild with
`VITE_API_BASE_URL` (see Overrides).

## Verify the Current API Address

- **Console:** the background, popup and options pages log
  `[ENX Config] Environment: development, API: http://localhost:8091`.
- **Options page:** the "Current Environment" section shows the mode and the
  API server of this build.

## Frequently Asked Questions

### Q: Why does the extension still access the remote API after running `task dev`?

The build target, not Chrome Storage, decides the API server. Check that the
build you loaded is the one you expect (`dist-development` vs `dist-homelab`)
and that `.env` does not set `VITE_ENV` or `VITE_API_BASE_URL` to something
else. Then reload the extension on `chrome://extensions`.

A `apiBaseUrl` key left in `chrome.storage.local` by older versions is ignored.


## China deployment targets

Run `pnpm build:prod-cn` for `dist-production-cn/` or
`pnpm build:homelab-cn` for `dist-homelab-cn/`. Both use Logto.
Set the following public build inputs for each deployment:

| Input | Value |
| --- | --- |
| `VITE_CN_API_BASE_URL` | China API base URL |
| `VITE_CN_FRONTEND_BASE_URL` | Website origin (no path, query or fragment) |
| `VITE_CN_LOGTO_ENDPOINT` | Logto endpoint |
| `VITE_CN_LOGTO_APP_ID` | Public extension application ID |
| `VITE_CN_LOGTO_RESOURCE` | API resource indicator |
| `VITE_CN_MANIFEST_KEY` | Stable base64 DER SubjectPublicKeyInfo public key, distinct from the global manifest key |

All values are required and trimmed. URLs must be absolute HTTP(S) URLs
without credentials. The website origin also controls external messaging and
content-script injection. Generic URL, origin and authentication overrides are
ignored by China targets.

Vite loads `.env`, `.env.local`, `.env.<mode>`, then `.env.<mode>.local`,
with later files taking precedence and process environment variables winning.
The committed mode files select the corresponding target. Any resolved
`VITE_ENV` must match the China mode; blank, unknown and conflicting values
fail. Keep actual deployment values in mode-specific local files or the
build process environment. CI uses public example-domain fixtures.

### HomeLab acceptance (Chrome and Edge)

Provision a public Logto extension application for each environment. Load the
unpacked build, copy its ID from the browser's extensions page, and register
`https://<extension-id>.chromiumapp.org/` as a callback and
`chrome-extension://<extension-id>` in `customClientMetadata.corsAllowedOrigins`.
Add the application ID to the API authorized-party allowlist, retaining the web
application ID. Set the website's `ENX_EXTENSION_ID` to the installed extension ID.

In each browser, use an administrator-created email/password account:

1. Sign in on the HomeLab website, then open the extension and click Sign in.
   Confirm silent authorization succeeds without an interactive login prompt.
2. Sign out of the website and extension, then sign in through the extension;
   confirm the interactive Logto sign-in fallback works.
3. Look up a word and confirm authenticated API access and website messaging.
4. Stop the MV3 service worker from the extensions page and reopen the popup;
   confirm session recovery and authenticated API access.
5. Sign out from the extension, confirm signed-out state and that restarting
   the worker does not restore the signed-out session.

Production uses its own Logto instance and WeChat sign-in. Real WeChat
connector verification is tracked in [wiloon/w10n-config#465](https://github.com/wiloon/w10n-config/issues/465).
