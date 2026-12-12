# Taskfile Usage Guide - Chrome Extension

This project uses [Task](https://taskfile.dev) as a task runner for development.

## Installation

Install Task on macOS:

```bash
brew install go-task/tap/go-task
```

## Quick Start

### First time setup

```bash
task setup
```

This will install dependencies and build the extension.

### Development workflow

```bash
# ⚠️  Recommended: Use watch mode for local development
task watch

# Alternative: Use task dev (may have issues with popup)
task dev

# Build once for development
task build-dev

# Build for production
task build

# Rebuild and get reminder to reload in Chrome
task reload
```

**Important Notes**:

- **`task watch`** is recommended for local development. It automatically rebuilds to `dist/` when files change.
- **`task dev`** starts Vite dev server but may cause "cannot connect to vite server" errors and flashing popup in Chrome extensions.
- After rebuilding, **manually reload the extension** in `chrome://extensions/`.

## Common Tasks

### Development

```bash
# Install dependencies
task install

# 🔄 Watch mode (RECOMMENDED for local development)
# Auto-rebuilds on file changes
task watch

# Start dev server (⚠️  May have issues with Chrome extensions)
task dev

# Build for local development (uses localhost:8091 API)
task build-dev

# Build for production (uses production API)
task build

# Build in watch mode (alias for task watch)
task build-watch

# Preview production build
task preview
```

### Testing

```bash
# Run tests
task test

# Run tests in watch mode
task test-watch

# Run tests with coverage
task test-coverage
```

### Code Quality

```bash
# Lint code
task lint

# Fix linting issues
task lint-fix

# Format code
task format

# Check formatting
task format-check

# Run all checks
task check
```

### Packaging

```bash
# Create distributable zip for Chrome Web Store
task pack
```

This creates `enx-chrome-extension-v{version}.zip` ready to upload.

### Maintenance

```bash
# Clean build artifacts
task clean-dist

# Clean everything (including node_modules)
task clean

# Check for outdated dependencies
task deps-update

# Check for security vulnerabilities
task deps-audit

# Fix security vulnerabilities
task deps-audit-fix

# Show version
task version
```

### Chrome Extension Management

```bash
# Open Chrome extensions page
task open-chrome
```

Then manually click the reload button for the extension.

## Development Workflow

### First time setup

```bash
cd enx-chrome
task setup
```

### Load extension in Chrome

1. Open Chrome and go to `chrome://extensions`
2. Enable "Developer mode" (top right)
3. Click "Load unpacked"
4. Select the `dist` directory

### During development

**Hot Reload Enabled! 🔥**

This project uses `@crxjs/vite-plugin` for automatic extension reloading.

```bash
task dev
```

**What happens:**

1. ✅ Code changes are automatically detected
2. ✅ Extension is automatically rebuilt
3. ✅ **Chrome extension is automatically reloaded** (no manual refresh needed!)

**Note:** Some changes (like manifest.json modifications) may still require a manual reload.

**Manual reload (if needed):**

```bash
# In rare cases, manually reload:
task reload

# Or open extensions page:
task open-chrome
# Then click the reload button
```

## Environment Configuration

The extension uses different API endpoints based on the environment:

### Default Environments

- **Development** (`task build-dev`): `http://localhost:8091` - connects to local API server
- **Homelab** (`task build`): `https://enx-api.wiloon.lab` - homelab k8s deployment
- **Production** (`task build-prod`, `task package-prod`): `https://api.catglish.com`

The URLs live in `src/config/targets.ts` and are injected into both the bundle
and the generated `manifest.json` at build time.

### Override Environment

Create a `.env` file to override the environment:

```bash
# Use local development server
VITE_ENV=development

# Or use the homelab deployment
VITE_ENV=homelab

# Or use production
VITE_ENV=production

# Or override a single URL for one build
VITE_API_BASE_URL=http://192.168.50.71:8090
```

There is no runtime switch: each build talks only to the target it was built
for (see [API_CONFIG_README.md](./API_CONFIG_README.md)).

### Before committing

```bash
task check
```

### Creating a release

The version comes from git tags, not from a file (ADR-031 §6b). To release,
tag `origin/main` and push the tag:

```bash
task release -- 0.1.2
```

The `chrome-v0.1.2` tag starts the `enx-chrome release` GitHub Actions
workflow, which runs the tests and attaches `catglish-0.1.2.zip` to the
`chrome-v0.1.2` GitHub Release. Download it from there and upload it to the
Chrome Web Store.

To build the same zip locally, check out the tag and run `task package-prod`.
It writes `dist-webstore/catglish-0.1.2.zip` and refuses to run unless HEAD
is exactly on a `chrome-v*` tag. Builds between
tags get a dev version such as `0.1.2.5` (five commits past the tag);
`task version` shows the current one.

## CI/CD

The extension has no `task ci` of its own. From the **repository root** run:

```bash
task ci:chrome
```

It mirrors `.github/workflows/enx-chrome-ci.yml`: install (frozen lockfile) → `pnpm typecheck` →
lint → test → `pnpm build:prod`, under the Node in `.node-version`. To run
only the checks your committed changes need, commit, `git fetch origin main`,
then `task ci:changed` (see `docs/agents/testing.md`).

## Tips

- Use `task dev` for active development with hot reload
- Use `task build` when you need a production build
- Use `task pack` to create distributable package
- Run `task check` before committing to ensure code quality
- Use `task reload` as a quick build + reminder workflow

## Troubleshooting

### Extension not updating

After `task build`, you need to:

1. Go to `chrome://extensions`
2. Click the reload button on the extension

Or use `task open-chrome` to quickly open the extensions page.

### Build errors

```bash
task clean
task install
task build
```

### Node modules issues

```bash
task clean
task setup
```

## Project Structure

```
enx-chrome/
├── src/           # Source code
├── icons/         # Extension icons
├── dist/          # Build output (load this in Chrome)
├── manifest.json  # Extension manifest
└── Taskfile.yml   # Task definitions
```

## Requirements

- Node.js 20+
- pnpm (Fast, disk space efficient package manager)
- Task runner
- Google Chrome

## Package Manager

This project uses **pnpm** instead of npm for faster installs and better disk space efficiency.

Install pnpm:

```bash
npm install -g pnpm
# or
curl -fsSL https://get.pnpm.io/install.sh | sh -
```

## Available Scripts (via Task)

All pnpm scripts are wrapped in Task commands for consistency with the rest of the project.

| Task Command  | pnpm Script       | Description        |
| ------------- | ----------------- | ------------------ |
| `task dev`    | `pnpm run dev`    | Development server |
| `task build`  | `pnpm run build`  | Production build   |
| `task test`   | `pnpm test`       | Run tests          |
| `task lint`   | `pnpm run lint`   | Lint code          |
| `task format` | `pnpm run format` | Format code        |
