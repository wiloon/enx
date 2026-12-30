# Help screenshots

The published reading-help PNGs use the global English site in light mode. Keep the original pixel dimensions and use the responsive Help figure in the article. Crop away unrelated browser UI, account information, local paths and credentials.

## Reading-help sources

- Chrome Web Store 0.7.0 uses `chrome-v0.7.0` at `400970255088c1b380cd59f71b419697dc7d9d43`. Build its source as the ADR-119 `dist-e2e` variant so the extension reaches local enx-ui and enx-api.
- The global website and API verified in #2615 use `v0.17.0` at `ca24fd6682689e6a5c342726daec2248178d60ee`. Use its enx-ui, enx-api, fake AI service and built-in **The Quiet Power of a Short Walk** sample article.
- The extension tag supplies Playwright 1.65.1 and its `fixtures.ts`, `helpers.ts` and local stack configuration. The capture used Chromium 158.0.8127.88 with an English (US) browser, a 1440 × 900 CSS-pixel viewport and device scale factor 1.
- Use a fresh application database and a fresh Chromium profile, with vocabulary seeding disabled. The fixture signs in once through the website with `@clerk/testing` on the Clerk development instance (ADR-120). Keep the development key, test account configuration, session files and browser artifacts untracked.
- ECDICT is the read-only `stardict.db` fixture, SHA-256 `2b5b40c2bdba04da0a51c8672e090f166987d5d895f32eb3fbfc5a516455fc75`. Its `reliable` entry supplies the Chinese definition beginning “可靠的, 可信赖的”.
- Wiktionary is `wiktionary-2026-10-30_r3.db` (2026-10-30 Kaikki dump, builder 3), SHA-256 `e4809e0891e66f1ab3f58d6bd4a51945f48a048072f43c191bdd13a778565bf2`. Its `reliable` entry supplies the English senses. The capture waits for dictionary text and does not request live AI output.

### Local capture

From the repository root, extract the two source pins into a disposable directory. Put the development Clerk configuration in that directory's `enx-ui/.env.local`. Point `ECDICT_DB_PATH`, `WIKTIONARY_DB_PATH` and `E2E_CHROMIUM_PATH` to the inputs above, and set `E2E_CLERK_USER_EMAIL` to the development test account before running the hook.

```sh
capture="$PWD/.help-capture"
mkdir -p "$capture"
git archive 400970255088c1b380cd59f71b419697dc7d9d43 enx-chrome | tar -x -C "$capture"
git archive ca24fd6682689e6a5c342726daec2248178d60ee enx-ui enx-api enx-fake-ai | tar -x -C "$capture"
export HELP_CAPTURE_DIR="$PWD/enx-ui/public/help"
mkdir -p "$HELP_CAPTURE_DIR/get-started" "$HELP_CAPTURE_DIR/explanation-language"
```

Save the spec below as `enx-chrome/e2e/capture-reading-help.spec.ts` inside the disposable directory. The SER8 hook installs from the pinned lockfiles, runs `pnpm build:e2e` in the extracted enx-chrome, and invokes Playwright, which starts the extracted API, website and fixture services.

```sh
"$HOME/baton/hooks/e2e.sh" "$capture" enx-chrome/e2e/capture-reading-help.spec.ts --retries=0
```

| Published PNG | State and crop |
| --- | --- |
| `get-started/word-lookup.png` | On `/reader/sample`, explicitly save Simplified Chinese in Settings before the fresh profile's first click on `reliable`. ECDICT supplies the definition. The 573 × 188 px crop includes the released popover and nearby sample text. Reuse the image in Get started and Word lookup. |
| `explanation-language/settings-dropdown.png` | On `/settings`, capture the 704 × 168 px Explanations card with Simplified Chinese saved and visible in the dropdown. No word or dictionary lookup is needed for this shot. |
| `explanation-language/lookup-switch.png` | On `/lookup`, look up `reliable` and switch to EN while Simplified Chinese remains saved. Capture the switch, **Always explain in English** and Wiktionary senses. The 624 × 406 px crop ends above the generated record ID. |

```ts
import { UI_ORIGIN } from './auth'
import { test, expect } from './fixtures'
import { clickWord, enableLearningMode, waitForContentScript } from './helpers'
import sharp from 'sharp'

const output = process.env.HELP_CAPTURE_DIR!
test.use({ viewport: { width: 1440, height: 900 }, seedsVocabulary: false })

test('capture the released reading help controls', async ({
  page,
  extensionId,
  signedIn: _signedIn,
}) => {
  test.setTimeout(90_000)
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto(`${UI_ORIGIN}/settings`)
  const language = page.getByRole('combobox', { name: 'Explanation language' })
  await expect(language).toBeEnabled()
  if ((await language.inputValue()) !== 'en') {
    await language.selectOption('en')
    await expect(language).toBeEnabled()
  }
  await language.selectOption('zh-Hans')
  await expect(language).toBeEnabled()
  await page.reload()
  await expect(language).toHaveValue('zh-Hans')
  await page
    .locator('[data-slot="card"]')
    .filter({ has: language })
    .screenshot({
      animations: 'disabled',
      path: `${output}/explanation-language/settings-dropdown.png`,
    })

  await page.goto(`${UI_ORIGIN}/reader/sample`)
  await expect(
    page.getByRole('heading', { name: 'The Quiet Power of a Short Walk' })
  ).toBeVisible()
  await enableLearningMode(page, extensionId)
  await waitForContentScript(page, { emptyReviewList: true })
  const overlay = await clickWord(page, 'reliable')
  const popover = overlay.getByTestId('word-popover-content')
  await expect(popover).toContainText('可靠的')
  await expect(overlay.getByRole('button', { name: /know it/i })).toBeVisible()
  await page.mouse.move(0, 0)
  const sample = await page.screenshot({ animations: 'disabled' })
  const popoverBox = (await overlay.boundingBox())!
  const left = Math.max(0, Math.floor(popoverBox.x) - 148)
  const top = Math.max(0, Math.floor(popoverBox.y) - 56)
  const right = Math.min(1440, Math.ceil(popoverBox.x + popoverBox.width) + 24)
  const bottom = Math.min(900, Math.ceil(popoverBox.y + popoverBox.height) + 48)
  await sharp(sample)
    .extract({ left, top, width: right - left, height: bottom - top })
    .toFile(`${output}/get-started/word-lookup.png`)

  await page.goto(`${UI_ORIGIN}/lookup`)
  await page
    .getByRole('textbox', { name: 'Enter English word' })
    .fill('reliable')
  await page.getByRole('button', { name: 'Look Up', exact: true }).click()
  const toggle = page.getByRole('group', { name: 'Explanation language' })
  await expect(
    toggle.getByRole('button', { name: '中', exact: true })
  ).toHaveAttribute('aria-pressed', 'true')
  const english = toggle.getByRole('button', { name: 'EN', exact: true })
  await english.click()
  await expect(english).toHaveAttribute('aria-pressed', 'true')
  await expect(
    page.getByRole('button', { name: 'Always explain in English' })
  ).toBeVisible()
  const result = page
    .locator('[data-slot="card"]')
    .filter({
      has: page.getByRole('heading', { name: 'reliable', exact: true }),
    })
  await expect(result).toContainText('Suitable or fit to be relied on')
  await page.mouse.move(0, 0)
  const toggleBox = (await toggle.boundingBox())!
  const resultBox = (await result.boundingBox())!
  const footer = (await result.getByText(/^ID /).boundingBox())!
  await page.screenshot({
    animations: 'disabled',
    clip: {
      x: Math.floor(resultBox.x) - 8,
      y: Math.floor(toggleBox.y) - 8,
      width: Math.ceil(resultBox.width) + 16,
      height: Math.floor(footer.y - toggleBox.y),
    },
    path: `${output}/explanation-language/lookup-switch.png`,
  })
})
```

## Native Chrome captures for #2617

| File relative to this directory | Capture |
| --- | --- |
| `install/store-listing.png` | The extension's listing with its name and Add to Chrome visible. |
| `install/add-extension.png` | The permission confirmation with Add extension visible. |
| `offline/release-assets.png` | An extension release with Assets expanded and the installable ZIP highlighted. Crop out the repository header. |
| `offline/extracted-folder.png` | The extracted extension folder with manifest.json visible directly inside it. |
| `offline/load-unpacked.png` | chrome://extensions with Developer mode enabled and Load unpacked visible. |
| `get-started/pin-extension.png` | The puzzle-piece menu showing the pin beside the extension. |
| `get-started/enable-reading.png` | The extension popup on the sample article showing Read with Catglish. |
| `word-lookup/docked-side-panel.png` | The docked Chrome side panel with a translation from the sample article. |
