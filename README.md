# ENX - English Learning Tool

> **Naming:** the product ships to users as **Catglish** (`catglish.com`). **ENX** is the internal development codename and stays that way — it is the repository name, the Go module path, the package and directory names, and the prefix on internal identifiers. Only user-visible strings carry the product name. There is no Chinese name; Catglish is the only name.

An English learning tool designed to train the human brain to recognize and understand English directly, without relying on translation.

## 🎯 Purpose

**The problem:** You're reading an English article in Chrome and encounter an unfamiliar word. The traditional workflow is tedious — copy the word, switch to a dictionary app, paste, look up the translation, then switch back to the article. Repeat dozens of times per article.

**ENX solves this** with a Chrome extension that shows an inline popup translation the moment you click any word on the page, without leaving the article.

Beyond instant lookup, ENX tracks how many times you've looked up each word, so you can see your vocabulary progress over time. Once you're confident about a word, you can mark it as learned. ENX also provides reading statistics to give you a picture of how your English reading ability is growing.

The longer-term goal: while AI translation is now widely available, ENX is built on the belief that it's still more effective for the human brain to recognize English directly — without the intermediate translation step. The lookup history and progress tracking are designed to help get you there.

## 📦 Project Structure

This is a monorepo containing multiple sub-projects:

| Project | Description | Technology |
|---------|-------------|------------|
| **[enx-api](enx-api/)** | Backend API server (Go) | Go, Gin, SQLite |
| **[enx-chrome](enx-chrome/)** | Chrome browser extension | TypeScript, React, Vite |
| **[enx-ui](enx-ui/)** | Web UI (future) | Next.js, React |

## 🚀 Quick Start

### Prerequisites

- Go (see [enx-api/go.mod](enx-api/go.mod))
- Node.js 25+ (managed by fnm)
- pnpm
- SQLite 3

### Setup

```bash
# Install dependencies for all projects
task setup

# Download the ECDICT dictionary for local development (once per machine)
task ecdict:download

# Start API server
task api:start
```

### Try the extension: `task chrome:run:<env>`

On `main`, each command first runs `git pull --ff-only` and stops if it fails. Each command builds **this checkout's** extension for one environment and opens Chromium with it. `chrome:run:homelab` opens [HomeLab Tomeshelf’s resume page](https://tomeshelf.wiloon.lab/resume) by default to restore the signed-in account’s last reading position. The other commands open their environment's sample article (`/reader/sample`) or the page specified by the task description. HomeLab and production are already deployed, so only `dev` starts a backend.

| Command | Extension talks to | Also starts |
|---|---|---|
| `task chrome:run:dev` | local enx-api + enx-ui (localhost) | enx-api and enx-ui from this checkout |
| `task chrome:run:homelab` | enx-api.wiloon.lab | nothing |
| `task chrome:run:homelab-test` | enx-api-test.wiloon.lab (fake AI) | nothing |
| `task chrome:run:prod` | api.catglish.com | nothing |
| `task pr:run PR=718 [TARGET=homelab]` | `chrome:run:<TARGET>` in that PR's worktree | as above |

Options on all of them: `URL=/app` (a page on that environment's enx-ui) or `URL=https://…` (any site); `WATCH=true` rebuilds on change and keeps the terminal until Chromium closes (reload the extension in `chrome://extensions` after a rebuild). `chrome:run:prod REV=origin/main` (or a commit or tag) builds that commit in a clean worktree instead of this checkout.

HomeLab browser reset options (both default to false):

- `REINSTALL_EXTENSION=true` uninstalls ENX and loads the rebuilt extension again; Chromium removes its extension-owned local data. Website data stays intact.
- `CLEAR_ENX_DATA=true` clears the HomeLab ENX website origin's browser storage and cookies, plus ENX extension local/session storage and origin data, while retaining its installation.
- Combine both with `URL=/welcome?src=install` to test installation and onboarding together. The flags operate on the shared HomeLab test profile, preserve unrelated site data, and do not delete server-side account data. External authentication-provider sessions may still sign the user in.

Local enx-api gets its AI provider from rbw (`deepseek/enx/homelab/api/key`) when neither the shell nor `enx-api/.env` sets `SENTENCE_TRANSLATE_PROVIDER`. If rbw is locked, AI features answer 502. `pr:run` with `TARGET=dev` gives each PR worktree its own empty database, so your first sign-in creates a new local user with the sign-up trial credits. Reruns keep that database, and `RESET=true` starts it again.

They need Chromium (`brew install --cask chromium`): Google Chrome ignores `--load-extension` since version 137. Every checkout shares one Chromium profile (`~/.local/share/enx/chrome-dev-profile`; production uses its own, `chrome-prod-profile`), so you sign in once. The old names `dev:verify`, `dev:chrome`, `dev`, `chrome:verify:prod` and `pr:verify` are aliases for now.

## Development Environment

### ECDICT dictionary (local copy)

enx-api falls back to [ECDICT](https://github.com/skywind3000/ECDICT) (`stardict.db`, ~850MB, 3.4M entries) for words that are not yet in its `words` table. For local development there is one shared copy per machine, outside the repo:

- Path: `~/.local/share/enx/ecdict/stardict.db`
- Get it: `task ecdict:download`. It downloads the release production uses (1.0.28; the URL is pinned in w10n-config `infra/aws/ansible/ec2-tokyo/site.yml`), and does nothing if the file is already there.
- Used by: `task api:run` / `task dev:web` / enx-api `task dev`, and the integration test tasks, whenever `ECDICT_DB_PATH` is unset. Set `ECDICT_DB_PATH` to use another file.
- Because it lives outside the repo, every git worktree uses the same copy and `git clean` never deletes it.

This copy is for local development only. Production downloads its own copy on the EC2 host (ADR-031), and homelab mounts it from the `enx-ecdict-data` PVC.

Without the file, enx-api still starts. Words already in `words` still resolve, and any other word returns 503 "ECDICT unavailable".

### Load Unpacked Extension

Click the three dots at the far right of the Chrome address bar > Extensions > Manage Extensions

Load unpacked > Select the directory containing manifest.json

Pin the ENX extension

### Using the ENX Chrome Extension

The extension icon's badge displays OFF by default. Click the icon, the badge turns ON and triggers word highlighting. Currently supports InfoQ English version.
