# Enx Chrome Extension

A modern Chrome extension for English learning that helps you learn vocabulary while browsing the web. Built with React, TypeScript, and Jotai for state management.

## Features

- 🎯 **Smart Word Highlighting** - Automatically highlights English words on web pages with color-coded difficulty levels
- 💬 **Instant Translation** - Click any highlighted word to see its translation and definition
- 📊 **Learning Progress** - Track your vocabulary learning progress with visual indicators
- 🔄 **Seamless Integration** - Works on most websites without disrupting your browsing experience
- 🌐 **Multi-site Support** - Optimized for popular news and learning websites

## Supported Websites

### 🎯 Currently Active

The extension is currently configured to work **only on the following websites**:

- **[InfoQ](https://www.infoq.com)** - Technology and software development content
- **[NY Times Newsletters](https://messaging-custom-newsletters.nytimes.com/)** - Premium news content
- **[Google Developers Blog](https://developers.googleblog.com)** - Google engineering articles
- **[Microsoft Research](https://www.microsoft.com/en-us/research/)** - Research publications
- **[Reuters](https://www.reuters.com)** - News
- **[Anthropic](https://www.anthropic.com)** - AI research and announcements
- **[Anthropic Skilljar](https://anthropic.skilljar.com)** - Claude learning courses (e.g., Claude 101)

To add more websites, edit the `content_scripts.matches` array in `manifest.json`:

```json
"content_scripts": [
  {
    "matches": [
      "https://www.infoq.com/*",
      "https://messaging-custom-newsletters.nytimes.com/*",
      "https://your-website.com/*"  // Add your site here
    ],
    "js": ["src/content/content.ts"],
    "run_at": "document_end"
  }
]
```

### 🌍 General Support (Optional)

If you want the extension to work on **all websites**, change the `matches` pattern to:

```json
"matches": [
  "https://*/*",
  "http://*/*"
]
```

**Note**: Chrome internal pages and the Chrome Web Store are never accessible to extensions for security reasons.

## Tech Stack

- **React** - UI framework
- **TypeScript** - Type safety
- **Jotai** - State management
- **Vite** - Build tool with @crxjs/vite-plugin for hot reload
- **Tailwind CSS** - Styling
- **Jest + Testing Library** - Testing
- **ESLint + Prettier** - Code quality
- **Sentry** - Error monitoring
- **pnpm** - Fast, disk space efficient package manager

## Getting Started

### Prerequisites

- Node.js 24 LTS (pinned in `.node-version`; fnm picks it up automatically)
- pnpm (the version in `package.json` `packageManager`)
- Chrome browser

### Installation

Install dependencies:

```bash
pnpm install
```

Set up environment variables:

```bash
cp .env.example .env
# Edit .env and configure:
# - VITE_ENV=development (for local API)
# - VITE_SENTRY_DSN=your_sentry_dsn (optional)
```

### Cognito sign-in (Google / email)

Sign-in uses `chrome.identity.launchWebAuthFlow` with AWS Cognito Hosted UI (same pool as enx-ui, separate App Client).

The OAuth flow runs in the **background service worker** (not the popup). The popup only sends `cognitoSignIn` / `cognitoSignOut` and reads the result from storage. This avoids losing tokens when the popup closes while Hosted UI / Google steals focus. On success, a system notification is shown (`notifications` permission).

**Sign out** clears local tokens, then opens Cognito Hosted UI `/logout` (via `launchWebAuthFlow`) so the Cognito browser session is cleared. `logout_uri` is the same chromiumapp callback URL already registered as `logout_urls` in OpenTofu. Google account cookies in the browser may still exist; Cognito session clear is what makes the next Sign in show the Hosted UI / provider chooser again.

**Extension ID must match Cognito callback URLs.** `manifest.json` includes a `key` field so the ID stays `combdcldlodkikjfhjbdbogjlfmnbjkf` regardless of which folder you load from `dist/`.

Design notes: `docs/architecture/adr-001-chrome-oauth-in-background.md`, `docs/tasks/TASK-SPEC-enx-chrome-oauth-background.md`.

1. Rebuild and reload the extension (`task build` → reload in `chrome://extensions`)
2. Confirm ID on the extensions page is `combdcldlodkikjfhjbdbogjlfmnbjkf`
3. Ensure Cognito `enx-chrome` App Client lists `https://combdcldlodkikjfhjbdbogjlfmnbjkf.chromiumapp.org/callback` (run `tofu apply` in `w10n-config/infra/aws/opentofu/enx` after pulling infra changes)

No private signing key is needed: the Web Store signs releases with its own key, and `manifest.json` only carries the matching public key. Never commit `*.pem` / `*.crx` (gitignored).

### Development

**Option 1: Watch mode with auto-reload Chrome** (recommended):

```bash
# Terminal 1: Auto-rebuild on file changes
task watch

# Terminal 2: Start Chrome with extension loaded
task dev-chrome

# Or open a specific URL:
task dev-chrome URL=https://www.infoq.com/

# The extension will auto-reload in Chrome when files change!
```

**Option 2: Watch mode + manual Chrome reload**:

```bash
# Auto-rebuild on file changes
task watch

# Then reload extension in chrome://extensions/ after each rebuild
```

**Option 3: Vite dev server** (may have issues):

```bash
# Vite dev server with hot reload
task dev
# ⚠️  Note: May show "cannot connect to vite server" and flashing popup
# If this happens, use one of the options above
```

The `task dev-chrome` command starts a Chrome instance with the extension pre-loaded. When you rebuild (with `task watch`), the extension automatically reloads in that Chrome window. This is similar to how E2E tests work, but for manual testing.

### Building

Build for local development (uses `localhost:8091` API):

```bash
task build-dev
# or
task build
```

Build for production:

```bash
pnpm run build
# or use Taskfile
task build
```

### Loading the Extension in Chrome

1. Build the extension: `pnpm run build` or `task build`
2. Open Chrome and go to `chrome://extensions/`
3. Enable "Developer mode" (toggle in top-right corner)
4. Click "Load unpacked" and select the `dist` folder
5. The extension icon should appear in your Chrome toolbar

## Usage

### 1. Login

1. Click the extension icon in Chrome toolbar
2. Enter your username and password
3. Click "Login"

### 2. Enable Learning Mode

1. Navigate to any supported website (see list above)
2. Click the extension icon
3. Click "Enable Learning Mode" button
4. Wait for the processing to complete (button will show "Completed!" ✓)

### 3. Learn Vocabulary

- **Browse** - Words will be highlighted with colored underlines
- **Click** - Click any highlighted word to see translation and definition
- **Track** - Color intensity indicates how many times you've encountered the word

### Color Coding

- 🟢 **Green** - New words (seen 1-10 times)
- 🟡 **Yellow** - Familiar words (seen 10-20 times)
- 🟠 **Orange** - Well-known words (seen 20-30 times)
- 🔴 **Red** - Mastered words (seen 30+ times)

## Scripts

### Using pnpm

- `pnpm run dev` - Start development server
- `pnpm run build` - Build for production
- `pnpm run preview` - Preview production build
- `pnpm run test` - Run tests
- `pnpm run test:watch` - Run tests in watch mode
- `pnpm run lint` - Lint code
- `pnpm run lint:fix` - Fix linting issues
- `pnpm run format` - Format code
- `pnpm run format:check` - Check code formatting

### Using Taskfile

For detailed task documentation, see [TASKFILE_README.md](./TASKFILE_README.md)

- `task dev` - Start development server with hot reload
- `task build` - Build extension for the homelab deployment
- `task build-prod` - Build extension for production
- `task release -- 0.1.2` - Tag a production release; CI builds the Chrome Web Store zip into a GitHub Release
- `task package-prod` - Build the same production zip locally (HEAD must be on a `chrome-v*` tag)
- `task test` - Run tests
- `task lint` - Lint code
- `task format` - Format code
- `task clean` - Clean build artifacts

## Configuration

### Website theme policy

The `production` and normal `homelab` targets start light and show Appearance with Light selected and every choice disabled until their background worker receives HTTP 200 with `themeSwitchEnabled: true` from the configured website's `/theme-policy` endpoint. The worker refreshes at startup and on surface use, with a five-second timeout and one normal attempt per minute. A successful policy grants a 60-second lease, including in open overlays and pages. Website policy changes and connectivity loss take effect when the lease expires. The preference and its timestamp remain available for selectable mode. All other targets, including `production-cn`, retain selectable mode.

For normal HomeLab rollout and the international first release, keep `ENX_THEME_SWITCH_ENABLED=false` on the website. A new extension paired with an older website locks light when the endpoint is missing or unrecognized. A new website paired with an older extension remains light independently, and the older extension retains its existing selectable behavior until upgraded. Both release orders preserve preference synchronization. Public opt-in requires owner authorization (#1974).

### API Endpoints

The build target decides which URLs are compiled into the bundle and the
manifest (see `src/config/targets.ts`):

- **Development** (`task build-dev`): `http://localhost:8091`
- **Homelab** (`task build`): `https://enx-api.wiloon.lab`
- **Production** (`task build-prod`): `https://api.catglish.com`

Only the selected target is bundled, and there is no runtime switch: to use
another API server, rebuild with `VITE_API_BASE_URL` set. For more details, see [API_CONFIG_README.md](./API_CONFIG_README.md)

## Extension Structure

- `src/popup/` - Popup UI components (login, controls)
- `src/options/` - Options page components (settings, build environment)
- `src/background/` - Background service worker (session management)
- `src/content/` - Content script (word highlighting, translation popup)
- `src/components/` - Shared React components
- `src/store/` - Jotai atoms for state management
- `src/services/` - API services and utilities
- `src/lib/` - Utility functions and configurations
- `src/hooks/` - Custom React hooks
- `src/types/` - TypeScript type definitions

## Testing

### Unit Tests

Run Jest unit tests:

```bash
pnpm run test
# or use Taskfile
task test
```

The unit test setup includes:

- Jest configuration for TypeScript with `react-jsx` transform
- Testing Library for React components
- Mock Chrome APIs for extension testing
- Coverage reporting

### E2E Tests

Playwright drives a dedicated build (`dist-e2e/`) against a **local** stack,
never homelab (ADR-119): enx-api on :8091 with a throwaway database, static
test pages on :8765, and, for signed-in specs, enx-ui on :3000.

```bash
pnpm build:e2e     # dist-e2e/: development target + the :8765 test pages
pnpm test:e2e      # no credentials: signed-out specs run, signed-in ones skip

# Signed-in specs: a real session on the Clerk *development* instance
# (rational-deer-4450), created with @clerk/testing and synced into the
# extension through syncHost. Create the user in the Clerk dashboard once;
# test emails use the `+clerk_test` suffix (verification code 424242).
CLERK_SECRET_KEY=sk_test_... E2E_CLERK_USER_EMAIL=e2e+clerk_test@example.com pnpm test:e2e

pnpm test:e2e:ui   # UI mode
pnpm test:e2e:debug
```

- Chrome extensions need `headless: false`, so a browser window opens.
- Ports 8091 and 8765 must be free. Those servers are never reused, so a
  developer's own enx-api or an unrelated app cannot answer for them.
- If this Playwright version's Chromium isn't downloaded, point
  `E2E_CHROMIUM_PATH` at an installed Chromium or Chrome for Testing binary
  (branded Chrome ignores `--load-extension`).
- `pnpm test:e2e:homelab` is a separate, manual smoke run against the homelab
  deployment (`playwright.homelab.config.ts`).

## Troubleshooting

### Enable Learning Mode Not Working

If clicking "Enable Learning Mode" has no effect:

1. **Reload the extension**:
   - Go to `chrome://extensions`
   - Find ENX extension
   - Click the refresh button 🔄

2. **Check the website**:
   - Works best on [supported websites](#supported-websites)
   - Chrome internal pages (`chrome://`) are not supported

3. **Verify content script loaded**:
   - Open browser console (F12)
   - Refresh the page
   - Should see: `ENX Content script loaded`

4. **Check for errors**:
   - Right-click Popup → Inspect
   - Check console for error messages

For more details, see [ENABLE_LEARNING_MODE_FIX.md](./ENABLE_LEARNING_MODE_FIX.md)

### API Connection Issues

If you can't connect to the API:

1. **Verify API URL**:
   - Right-click extension icon → Options
   - Check "Current Environment" section
   - The API URL is the build's; rebuild for another one

2. **For local development**:
   - Build with `task build-dev` (or `.env` has `VITE_ENV=development`)
   - Start the local API server on port 8091

For more details, see [API_CONFIG_README.md](./API_CONFIG_README.md)

### Cognito sign-in errors

If popup shows **Authorization page could not be loaded**:

1. Open `chrome://extensions` and confirm extension ID is `combdcldlodkikjfhjbdbogjlfmnbjkf`
2. If the ID differs, rebuild from this repo (manifest `key` pins the ID) and remove/re-add the unpacked extension
3. Run `tofu apply` in `w10n-config/infra/aws/opentofu/enx` so Cognito allows the callback URL

交接文档（含 AWS / OpenTofu 阻塞项）：`w10n-config` 仓库 `infra/aws/opentofu/enx/HANDOFF-chrome-cognito-oauth.md`

### Test Page

Use the built-in test page to verify functionality:

```text
chrome-extension://YOUR_EXTENSION_ID/test-page.html
```

Or save this as an HTML file and open it in Chrome.

## Development Notes

- **Manifest V3**: Uses the latest Chrome extension manifest version
- **Watch Mode Recommended**: Use `task watch` for local development instead of `task dev`
  - `task dev` starts Vite dev server but may cause "cannot connect to vite server" errors
  - `task watch` auto-rebuilds to `dist/` on file changes (requires manual extension reload)
- **Sentry Integration**: Error monitoring (configure DSN in `.env`)
- **Tailwind CSS**: Utility-first CSS framework with modern design system
- **Jotai**: Lightweight state management with Chrome Storage persistence
- **TypeScript**: Full type safety across the codebase
- **Content Script**: Automatically injected on all HTTP/HTTPS websites (excluding Chrome internal pages)

### Known Issues

**Vite Dev Server with Chrome Extensions**:

- Symptom: Popup shows "cannot connect to vite server" and keeps flashing
- Cause: `@crxjs/vite-plugin` dev server connection issues with Chrome extension security policies
- Solution: Use `task watch` instead of `task dev` for local development

## Project Documentation

- [TASKFILE_README.md](./TASKFILE_README.md) - Task runner documentation
- [API_CONFIG_README.md](./API_CONFIG_README.md) - API configuration guide
- [QUICK_FIX.md](./QUICK_FIX.md) - Quick fix for API connection issues
- [ENABLE_LEARNING_MODE_FIX.md](./ENABLE_LEARNING_MODE_FIX.md) - Learning mode troubleshooting
- [AGENTS.md](./AGENTS.md) - AI agent contributions and guidelines

## Contributing

1. Follow the existing code style (enforced by ESLint + Prettier)
2. Add tests for new features
3. Run `task check` before committing (lint + format + test)
4. Update documentation as needed
5. Use English for all code, comments, and documentation

## License

See [LICENSE](./LICENSE) file for details.
