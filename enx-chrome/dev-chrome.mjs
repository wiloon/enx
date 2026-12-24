import { spawn, spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import { resetProfile } from './scripts/dev-chrome-reset.mjs'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// Usage: node dev-chrome.mjs [--target homelab|homelab-test|dev|prod|prod-cn]
//                            [--ext-dir DIR] [--detach] [--reinstall-extension] [--clear-enx-data] [URL]
//   --target   which build to load: dist-homelab/ (default), dist-homelab-test/,
//              dist-development/, dist-production/ or dist-production-cn/
//   --ext-dir  load the build from DIR instead of this checkout's dist-*/
//              (e.g. a production build made in another worktree)
//   --detach   return once Chromium is up instead of waiting for it to close
const TARGET_DIRS = {
  homelab: 'dist-homelab',
  'homelab-test': 'dist-homelab-test',
  dev: 'dist-development',
  prod: 'dist-production',
  'prod-cn': 'dist-production-cn',
}
let target = 'homelab'
let extDir = ''
let detach = false
let reinstall = false
let clearData = false
let url = 'https://www.infoq.com/'
const args = process.argv.slice(2)
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--target') target = args[++i]
  else if (args[i] === '--ext-dir') extDir = args[++i]
  else if (args[i] === '--detach') detach = true
  else if (args[i] === '--reinstall-extension') reinstall = true
  else if (args[i] === '--clear-enx-data') clearData = true
  else url = args[i]
}
if (!TARGET_DIRS[target]) {
  console.error(
    `❌ Unknown --target "${target}". Use one of: ${Object.keys(TARGET_DIRS).join(', ')}`
  )
  process.exit(2)
}

if ((reinstall || clearData) && target !== 'homelab') {
  console.error(
    'Reset options are supported only for the HomeLab test profile.'
  )
  process.exit(2)
}

const pathToExtension = extDir
  ? path.resolve(extDir)
  : path.join(__dirname, TARGET_DIRS[target])
// One profile for every worktree, so the Clerk sign-in survives switching
// worktrees. Each production edition has its own profile so sessions and
// storage are isolated from development and from the other edition.
const profileTarget = target === 'prod' || target === 'prod-cn' ? target : 'dev'
const userDataDir = path.join(
  os.homedir(),
  `.local/share/enx/chrome-${profileTarget}-profile`
)
const tmpExtensionDir = `/tmp/enx-chrome-ext-${target}`
const isMac = os.platform() === 'darwin'

// Verify extension directory exists and has manifest.json
if (!fs.existsSync(pathToExtension)) {
  console.error('❌ Extension directory not found:', pathToExtension)
  console.log(`💡 Run "task chrome:build:${target}" (repo root) first`)
  process.exit(1)
}
if (!fs.existsSync(path.join(pathToExtension, 'manifest.json'))) {
  console.error('❌ manifest.json not found in:', pathToExtension)
  console.log(`💡 Run "task chrome:build:${target}" (repo root) first`)
  process.exit(1)
}

// Copy extension to /tmp to avoid sandbox restrictions on workspace paths
console.log('📋 Copying extension to /tmp for sandbox compatibility...')
fs.rmSync(tmpExtensionDir, { recursive: true, force: true })
fs.cpSync(pathToExtension, tmpExtensionDir, { recursive: true })
console.log('✅ Copied to', tmpExtensionDir)

/**
 * Find the Chromium/Chrome binary path.
 * macOS: looks for /Applications/Chromium.app
 * Linux: searches common binary names in PATH and known locations
 */
function findChromium() {
  if (isMac) {
    const macPath = '/Applications/Chromium.app/Contents/MacOS/Chromium'
    if (fs.existsSync(macPath)) return macPath
    console.error('❌ Chromium not found at /Applications/Chromium.app')
    console.log('💡 Install via: brew install --cask chromium')
    process.exit(1)
  }

  // Linux: require Chromium (not Google Chrome) for unpacked extension support.
  // Google Chrome's Linux build restricts loading unpacked extensions even with
  // --load-extension, causing the extension to silently not appear.
  const chromiumCandidates = ['chromium', 'chromium-browser']
  for (const bin of chromiumCandidates) {
    const result = spawnSync('which', [bin], { encoding: 'utf8' })
    if (result.status === 0 && result.stdout.trim()) {
      return result.stdout.trim()
    }
  }

  // Detect if Google Chrome is available, and warn the user.
  const chromeCandidates = ['google-chrome', 'google-chrome-stable']
  for (const bin of chromeCandidates) {
    const result = spawnSync('which', [bin], { encoding: 'utf8' })
    if (result.status === 0 && result.stdout.trim()) {
      console.error(
        '❌ Chromium is required on Linux to load unpacked extensions.'
      )
      console.error(
        '   Google Chrome was found but it restricts --load-extension and'
      )
      console.error('   the extension will not appear in chrome://extensions.')
      console.log('💡 Install Chromium:')
      console.log('     sudo pacman -S chromium          (Arch)')
      console.log('     sudo apt install chromium-browser  (Debian/Ubuntu)')
      process.exit(1)
    }
  }

  console.error('❌ Chromium not found. Tried:', chromiumCandidates.join(', '))
  console.log('💡 Install Chromium:')
  console.log('     sudo pacman -S chromium          (Arch)')
  console.log('     sudo apt install chromium-browser  (Debian/Ubuntu)')
  process.exit(1)
}

const chromiumBin = findChromium()

console.log('🚀 Launching Chromium with ENX extension...')
console.log('📦 Extension path:', tmpExtensionDir)
console.log('🌐 Opening URL:', url)
console.log('')

const chromeArgs = [
  `--user-data-dir=${userDataDir}`,
  `--load-extension=${tmpExtensionDir}`,
  `--disable-extensions-except=${tmpExtensionDir}`,
  '--no-default-browser-check',
  '--no-first-run',
  '--dns-over-https-mode=off',
]

// A Chromium already running on this profile would swallow the new launch
// (it just opens a window) and keep the extension it loaded at startup.
// Quit it first so the fresh build is the one that loads.
const profileFlag = `user-data-dir=${userDataDir}`
const isRunning = () =>
  spawnSync('pgrep', ['-f', profileFlag], { stdio: 'ignore' }).status === 0
if (isRunning()) {
  console.log('🔄 Closing the Chromium already running on the dev profile...')
  spawnSync('pkill', ['-f', profileFlag])
  for (let i = 0; i < 20 && isRunning(); i++) {
    spawnSync('sleep', ['0.5'])
  }
  if (isRunning()) spawnSync('pkill', ['-9', '-f', profileFlag])
}

if (reinstall || clearData) {
  if (isRunning()) {
    console.error(
      'Cannot reset ENX while the test Chromium profile is running.'
    )
    process.exit(1)
  }
  console.log('Resetting ENX in the HomeLab test profile...')
  await resetProfile(chromiumBin, [...chromeArgs, '--headless=new'], {
    extensionDirectory: tmpExtensionDir,
    origin: 'https://enx.wiloon.lab',
    reinstall,
    clearData,
  })
}
chromeArgs.push(url)

// Chromium keeps the extension's service worker in the profile's script cache
// and, while the manifest version stays the same, goes on running that old
// background bundle after a rebuild -- the new loader file is read, but the
// worker it imports is the cached one. Dropping the cache makes the fresh
// build's background the one that runs.
fs.rmSync(path.join(userDataDir, 'Default', 'Service Worker'), {
  recursive: true,
  force: true,
})

// On macOS the browser must be started as a child of this shell, not through
// `open -a`. LaunchServices makes Chromium its own responsible app, and the
// ungoogled Chromium build never gets the "Local Network" permission, so every
// LAN address (enx.wiloon.lab is 192.168.50.101) fails with
// ERR_ADDRESS_UNREACHABLE while public sites still load. A direct child
// inherits the terminal's permission instead.
// ENX_CHROME_VIA_OPEN=1 restores `open -a`, which was added so Chromium could
// use WireGuard's utun interface when reaching HomeLab from outside the LAN.
const viaOpen = isMac && process.env.ENX_CHROME_VIA_OPEN === '1'

let chromeProcess
if (viaOpen) {
  chromeProcess = spawn(
    'open',
    [
      '-a',
      '/Applications/Chromium.app',
      ...(detach ? [] : ['--wait-apps']),
      '--new',
      '--args',
      ...chromeArgs,
    ],
    { stdio: 'inherit' }
  )
} else {
  chromeProcess = spawn(chromiumBin, chromeArgs, {
    // Chromium on macOS prints display-link errors on every start
    stdio: detach || isMac ? 'ignore' : 'inherit',
    detached: detach,
  })
  if (detach) chromeProcess.unref()
}

if (detach) {
  // Without --wait-apps, `open` returns as soon as Chromium is launched.
  const done = code => {
    console.log('✅ Chromium started; close it yourself when done')
    process.exit(code ?? 0)
  }
  if (viaOpen) chromeProcess.on('exit', done)
  else done(0)
} else {
  chromeProcess.on('exit', () => {
    console.log('👋 Browser closed')
    process.exit(0)
  })
}

process.on('SIGINT', () => {
  console.log('\n👋 Stopping Chromium...')
  spawn('pkill', ['-f', `user-data-dir=${userDataDir}`])
  process.exit(0)
})
