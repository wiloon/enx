import type { Page } from '@playwright/test'
import { test, expect, skipWithoutLogin } from './fixtures'
import { renderedLines } from './layout'
import { tokenColour } from './theme'
import type { MeData, WordData } from '@/types'
import {
  cc0ApiRecording,
  fullApiRecording,
} from '../src/test/pronunciationTestHelpers'

// What jsdom cannot see on /lookup: the word id is a one-line footnote that
// gives way (truncates) on a phone instead of wrapping or widening the page,
// a translation's line breaks show as separate lines, and Look Up looks
// pressed while held. The card's behaviour is covered by the jsdom tests next
// to it.

const scratchpad: WordData = {
  Id: '05d676fb-556e-4dc2-963c-4bfc2560a913',
  Key: 'scratchpad',
  English: 'scratchpad',
  Pronunciation: "'skrætʃpæd",
  Chinese: '便签簿,中间结果暂存器',
  LoadCount: 0,
  Known: false,
  WordType: 0,
}

const dogPossessive: WordData = {
  Id: 'w-dog',
  Key: 'dog’s',
  English: 'dog',
  Pronunciation: 'dɒɡ',
  Chinese: 'n. 狗',
  LoadCount: 0,
  Known: false,
  WordType: 0,
}

test.describe('word-lookup (signed in)', { tag: '@signed-in' }, () => {
  skipWithoutLogin(test)

  test.beforeEach(async ({ signedIn }) => {
    void signedIn
  })

  const viewer: MeData = {
    id: 'user-e2e',
    name: 'E2E Reader',
    email: 'e2e+clerk_test@example.com',
    status: 'active',
    isAdmin: false,
    avatarUrl: '',
    createdAt: '2026-03-04T10:00:00Z',
    betaPrograms: [],
  }

  const json = (body: unknown) => ({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ success: true, ...(body as object) }),
  })

  // The app layout asks for the account and the API version on every page, so
  // both are stubbed: otherwise they reach the dev relay, fail, and leave
  // console noise and Next's error overlay in screenshots (#306).
  async function stubLayoutApis(page: Page, me: MeData = viewer) {
    await page.route('**/api/me', (route) => route.fulfill(json(me)))
    await page.route('**/api/version', (route) =>
      route.fulfill(json({ version: 'e2e', commit: '', build_time: '' }))
    )
  }

  // Looks the word up with the API mocked; returns the bodies of the
  // POST /api/me/word-lookups the page sent and a live request counter, so no
  // request reaches a real API.
  async function lookUp(page: Page, word: WordData, me: MeData = viewer) {
    const recorded: unknown[] = []
    let lookupCalls = 0
    await stubLayoutApis(page, me)
    await page.route('**/api/dictionary/entries{,/query}', (route) => {
      lookupCalls++
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          {
            ...word,
            Word: word.Key,
            Status:
              word.Source === 'timeout'
                ? 'failed'
                : word.Chinese
                  ? 'found'
                  : 'not_found',
          },
        ]),
      })
    })
    await page.route('**/api/me/word-lookups', (route) => {
      recorded.push(route.request().postDataJSON())
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ queryCount: word.LoadCount + 1, known: false }),
      })
    })
    await page.goto('/lookup')
    await page.getByLabel('Enter English word').fill(word.Key || word.English)
    await page.getByRole('button', { name: 'Look Up' }).click()
    return {
      recorded,
      counts: () => ({ lookupCalls, recordCalls: recorded.length }),
    }
  }

  const lineHeightOf = (el: Element) =>
    parseFloat(getComputedStyle(el).lineHeight)

  test(
    'keeps the word id on one line on a phone',
    { tag: '@mobile' },
    async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 800 })
      await lookUp(page, scratchpad)

      const id = page.getByText(`ID ${scratchpad.Id}`)
      await expect(id).toBeVisible()
      const box = await id.boundingBox()
      expect(box!.height).toBeLessThanOrEqual(
        (await id.evaluate(lineHeightOf)) + 1
      )

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth
      )
      expect(overflow).toBeLessThanOrEqual(0)
    }
  )

  test('shows each line of a translation on its own line', async ({ page }) => {
    // ECDICT separates parts of speech with line breaks.
    await lookUp(page, {
      ...scratchpad,
      Chinese: 'n. 便签簿\nn. 中间结果暂存器',
    })

    const translation = page.getByText('n. 便签簿')
    await expect(translation).toBeVisible()
    expect(await translation.evaluate(renderedLines, true)).toBe(2)
  })

  test('records the lookup once, by the word id the lookup answered with', async ({
    page,
  }) => {
    const { recorded } = await lookUp(page, scratchpad)

    await expect(page.getByTitle('Looked up 1 time')).toBeVisible()
    expect(recorded).toEqual([{ wordId: scratchpad.Id }])
  })

  test(
    'says the dictionary did not answer in the error colour, on a phone, with nothing to count',
    { tag: '@mobile' },
    async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 800 })
      const { recorded } = await lookUp(page, {
        ...scratchpad,
        Id: '',
        Chinese: '',
        Source: 'timeout',
      })

      const message = page.getByText(
        "The dictionary didn't answer. Please look it up again."
      )
      await expect(message).toBeVisible()
      expect(await message.evaluate((el) => getComputedStyle(el).color)).toBe(
        await tokenColour(page, '--destructive')
      )
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth
        )
      ).toBeLessThanOrEqual(0)
      await expect(page.getByText(/No data found/)).toHaveCount(0)
      await expect(page.getByTitle(/^Looked up/)).toHaveCount(0)
      expect(recorded).toEqual([])
    }
  )

  test(
    'shows an admin the lookup source on the id line, muted, on a phone',
    { tag: '@mobile' },
    async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 800 })
      await lookUp(
        page,
        { ...scratchpad, Source: 'local' },
        {
          ...viewer,
          id: 'admin',
          name: 'Admin',
          email: 'admin@example.com',
          isAdmin: true,
        }
      )

      const source = page.getByTitle('Lookup source')
      const id = page.getByText(`ID ${scratchpad.Id}`)
      await expect(source).toHaveText('local')
      await expect(id).toBeVisible()
      const [s, i] = [await source.boundingBox(), await id.boundingBox()]
      expect(
        Math.abs(s!.y + s!.height / 2 - (i!.y + i!.height / 2))
      ).toBeLessThan(2)
      expect(s!.x).toBeLessThan(i!.x)
      expect(await source.evaluate((el) => getComputedStyle(el).color)).toBe(
        await tokenColour(page, '--muted-foreground')
      )
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth
        )
      ).toBeLessThanOrEqual(0)
    }
  )

  test(
    'fits the 中 / EN switch on a phone, in the brand colour, dimmed while it cannot run',
    { tag: '@mobile' },
    async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 800 })
      // A saved English preference makes "Always explain in Chinese" appear.
      await page.route('**/api/me/preferences', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            explanationLanguage: {
              value: 'en',
              effective: 'en',
              editable: true,
            },
          }),
        })
      )
      await lookUp(page, { ...scratchpad, ExplanationLanguage: 'zh-Hans' })
      await expect(page.getByTitle('Looked up 1 time')).toBeVisible()

      const save = page.getByRole('button', {
        name: 'Always explain in Chinese',
      })
      await expect(save).toBeVisible()
      const saveBox = (await save.boundingBox())!
      const switchBox = (await page
        .getByRole('group', { name: 'Explanation language' })
        .boundingBox())!
      // Beside the switch, inside the screen, in the brand colour.
      expect(saveBox.x + saveBox.width).toBeLessThanOrEqual(switchBox.x)
      expect(switchBox.x + switchBox.width).toBeLessThanOrEqual(375)
      expect(
        Math.abs(
          saveBox.y + saveBox.height / 2 - (switchBox.y + switchBox.height / 2)
        )
      ).toBeLessThan(switchBox.height)
      expect(await save.evaluate((el) => getComputedStyle(el).color)).toBe(
        await tokenColour(page, '--brand')
      )
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth
        )
      ).toBeLessThanOrEqual(0)

      const group = page.getByRole('group', { name: 'Explanation language' })
      const zh = group.getByRole('button', { name: '中' })
      const en = group.getByRole('button', { name: 'EN' })
      await expect(zh).toHaveAttribute('aria-pressed', 'true')
      for (const button of [zh, en]) {
        // Each label on one line, inside its segment and on screen.
        expect(
          await button.evaluate((el) => el.scrollWidth - el.clientWidth)
        ).toBeLessThanOrEqual(0)
        const box = (await button.boundingBox())!
        expect(box.height).toBeLessThan(
          2 * (await button.evaluate(lineHeightOf))
        )
        expect(box.x + box.width).toBeLessThanOrEqual(375)
      }
      await expect
        .poll(() => zh.evaluate((el) => getComputedStyle(el).backgroundColor))
        .toBe(await tokenColour(page, '--brand'))
      await expect(group).toHaveCSS('opacity', '1')

      // A switch read that never answers holds the switch disabled.
      await page.route('**/api/dictionary/entries{,/query}', () => {})
      await en.click()

      await expect(en).toBeDisabled()
      await expect(zh).toBeDisabled()
      await expect(group).toHaveCSS('opacity', '0.5')
    }
  )

  test('looks up the base form from its link, counting each lookup on its own word', async ({
    page,
  }) => {
    const words: Record<string, object> = {
      superseded: {
        Id: 'w-superseded',
        English: 'superseded',
        Chinese: 'v. 取代, 接替( supersede的过去式和过去分词 )',
        Lemma: 'supersede',
      },
      supersede: {
        Id: 'w-supersede',
        English: 'supersede',
        Chinese: 'vt. 代替, 接替',
      },
    }
    const reads: unknown[] = []
    const recorded: unknown[] = []
    await stubLayoutApis(page)
    await page.route('**/api/dictionary/entries{,/query}', (route) => {
      const body = route.request().postDataJSON() as { words: string[] }
      reads.push(body)
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          { ...words[body.words[0]], Word: body.words[0], Status: 'found' },
        ]),
      })
    })
    await page.route('**/api/me/word-lookups', (route) => {
      recorded.push(route.request().postDataJSON())
      return route.fulfill(json({ queryCount: 1, known: false }))
    })
    await page.goto('/lookup')
    const input = page.getByLabel('Enter English word')
    await input.fill('superseded')
    await page.getByRole('button', { name: 'Look Up' }).click()
    await expect(page.getByTitle('Looked up 1 time')).toBeVisible()

    const link = page.getByRole('button', { name: 'supersede', exact: true })
    expect(await link.evaluate((el) => getComputedStyle(el).color)).toBe(
      await tokenColour(page, '--brand')
    )
    await link.focus()
    await page.keyboard.press('Enter')

    await expect(
      page.getByRole('heading', { name: 'supersede', exact: true })
    ).toBeVisible()
    await expect(input).toHaveValue('supersede')
    await expect(
      page.getByText('ID w-supersede', { exact: true })
    ).toBeVisible()
    await expect(page.getByTitle('Looked up 1 time')).toBeVisible()
    expect(reads).toEqual([
      { words: ['superseded'], includeLemma: true },
      { words: ['supersede'], includeLemma: true },
    ])
    expect(recorded).toEqual([
      { wordId: 'w-superseded' },
      { wordId: 'w-supersede' },
    ])
  })

  test('shows Look Up pressed while the mouse is held down on it', async ({
    page,
  }) => {
    await stubLayoutApis(page)
    await page.goto('/lookup')
    const button = page.getByRole('button', { name: 'Look Up' })
    const pressed = () =>
      button.evaluate((el) => {
        const style = getComputedStyle(el)
        return { scale: style.scale, filter: style.filter }
      })

    // The input is empty, so releasing the button submits no lookup.
    await button.hover()
    await page.mouse.down()
    await expect
      .poll(pressed)
      .toEqual({ scale: '0.97', filter: 'brightness(0.9)' })

    await page.mouse.up()
    await expect.poll(pressed).toEqual({ scale: 'none', filter: 'none' })
  })

  function silentWavBuffer(): Buffer {
    const sampleRate = 8000
    const dataSize = 160
    const buf = Buffer.alloc(44 + dataSize)
    buf.write('RIFF', 0)
    buf.writeUInt32LE(36 + dataSize, 4)
    buf.write('WAVE', 8)
    buf.write('fmt ', 12)
    buf.writeUInt32LE(16, 16)
    buf.writeUInt16LE(1, 20)
    buf.writeUInt16LE(1, 22)
    buf.writeUInt32LE(sampleRate, 24)
    buf.writeUInt32LE(sampleRate, 28)
    buf.writeUInt16LE(1, 32)
    buf.writeUInt16LE(8, 34)
    buf.write('data', 36)
    buf.writeUInt32LE(dataSize, 40)
    buf.fill(0x80, 44)
    return buf
  }

  async function installMediaAndSpeechSpies(page: Page) {
    await page.addInitScript(() => {
      const spoken: string[] = []
      const audioStarted: string[] = []
      ;(
        window as unknown as {
          __spokenWords: string[]
          __audioStartedUrls: string[]
        }
      ).__spokenWords = spoken
      ;(
        window as unknown as {
          __spokenWords: string[]
          __audioStartedUrls: string[]
        }
      ).__audioStartedUrls = audioStarted
      Object.defineProperty(window, 'speechSynthesis', {
        configurable: true,
        value: {
          speak(utterance: { text: string }) {
            spoken.push(utterance.text)
          },
          cancel() {},
          getVoices: () => [],
        },
      })
      const origPlay = HTMLMediaElement.prototype.play
      HTMLMediaElement.prototype.play = function (...args) {
        const src = this.currentSrc || this.src
        const result = origPlay.apply(this, args)
        if (result && typeof result.then === 'function') {
          result.then(
            () => {
              audioStarted.push(src)
            },
            () => {}
          )
        }
        return result
      }
    })
    return {
      spokenWords: () =>
        page.evaluate(
          () => (window as unknown as { __spokenWords: string[] }).__spokenWords
        ),
      audioStartedUrls: () =>
        page.evaluate(
          () =>
            (window as unknown as { __audioStartedUrls: string[] })
              .__audioStartedUrls
        ),
    }
  }

  function recordingPayload(
    id: number,
    file: string,
    overrides: Record<string, unknown> = {}
  ) {
    return {
      status: 'available',
      recording: {
        ...cc0ApiRecording,
        ...overrides,
        id,
        url: `https://upload.wikimedia.org/wikipedia/commons/${file}`,
        sourceUrl: `https://commons.wikimedia.org/wiki/File:${file}`,
      },
    }
  }

  async function flushFrames(page: Page) {
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    )
  }

  test('plays direct Wikimedia audio with accessible attribution and no extra lookup requests', async ({
    page,
  }) => {
    const metadataBodies: unknown[] = []
    const mediaRequests: Array<{
      url: string
      headers: Record<string, string>
    }> = []
    await page.route('**/api/pronunciation/recording', (route) => {
      metadataBodies.push(route.request().postDataJSON())
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          recordingPayload(20, 'dog-s.wav', fullApiRecording)
        ),
      })
    })
    await page.route('https://upload.wikimedia.org/**', (route) => {
      mediaRequests.push({
        url: route.request().url(),
        headers: route.request().headers(),
      })
      return route.fulfill({
        status: 200,
        contentType: 'audio/wav',
        body: silentWavBuffer(),
      })
    })

    const { spokenWords, audioStartedUrls } =
      await installMediaAndSpeechSpies(page)
    const { counts } = await lookUp(page, dogPossessive)
    await expect(page.getByRole('heading', { name: 'dog' })).toBeVisible()
    await expect(page.getByTitle('Looked up 1 time')).toBeVisible()
    await page.getByRole('button', { name: 'Play pronunciation' }).click()

    const creditToggle = page.getByRole('button', { name: 'Audio credit' })
    await expect(creditToggle).toBeVisible()
    await expect(creditToggle).toHaveAttribute('aria-expanded', 'false')
    await creditToggle.click()
    await expect(creditToggle).toHaveAttribute('aria-expanded', 'true')

    const region = page.getByRole('region', {
      name: 'Pronunciation attribution',
    })
    await expect(region).toBeVisible()
    await expect(
      region.getByRole('link', { name: 'Wikimedia Commons' })
    ).toHaveAttribute(
      'href',
      'https://commons.wikimedia.org/wiki/File:dog-s.wav'
    )
    await expect(
      region.getByRole('link', { name: 'CC-BY-4.0' })
    ).toHaveAttribute('href', 'https://creativecommons.org/licenses/by/4.0/')
    await expect(region).toContainText('Credit as Reader')
    await expect(region).toContainText('Retain this notice')

    expect(metadataBodies).toEqual([{ word: 'dog’s' }])
    expect(mediaRequests).toHaveLength(1)
    expect(mediaRequests[0].url).toBe(
      'https://upload.wikimedia.org/wikipedia/commons/dog-s.wav'
    )
    expect(mediaRequests[0].headers['authorization']).toBeUndefined()
    expect(await audioStartedUrls()).toEqual([
      'https://upload.wikimedia.org/wikipedia/commons/dog-s.wav',
    ])
    expect(counts()).toEqual({ lookupCalls: 1, recordCalls: 1 })
    expect(await spokenWords()).toEqual([])
  })

  test('falls back once to browser speech on blocked or delayed media', async ({
    page,
  }) => {
    let click = 0
    const mediaUrls: string[] = []
    let markDelayedRequested!: () => void
    const delayedRequested = new Promise<void>((resolve) => {
      markDelayedRequested = resolve
    })
    let releaseDelayed!: () => void
    const delayedGate = new Promise<void>((resolve) => {
      releaseDelayed = resolve
    })
    let markDelayedSettled!: () => void
    const delayedSettled = new Promise<void>((resolve) => {
      markDelayedSettled = resolve
    })

    await page.route('**/api/pronunciation/recording', (route) => {
      click++
      const file = click === 1 ? 'blocked.wav' : 'delayed.wav'
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(recordingPayload(20 + click, file)),
      })
    })
    await page.route(
      'https://upload.wikimedia.org/wikipedia/commons/blocked.wav',
      (route) => {
        mediaUrls.push(route.request().url())
        return route.abort('blockedbyclient')
      }
    )
    // Hold delayed media through the 1500ms deadline, then release it to prove
    // no late playback or attribution occurs.
    await page.route(
      'https://upload.wikimedia.org/wikipedia/commons/delayed.wav',
      async (route) => {
        mediaUrls.push(route.request().url())
        markDelayedRequested()
        try {
          await delayedGate
          await route.fulfill({
            status: 200,
            contentType: 'audio/wav',
            body: silentWavBuffer(),
          })
        } catch {
          // Request was aborted when the 1500ms deadline canceled playback.
        } finally {
          markDelayedSettled()
        }
      }
    )

    const { spokenWords, audioStartedUrls } =
      await installMediaAndSpeechSpies(page)
    await lookUp(page, dogPossessive)
    await expect(page.getByRole('heading', { name: 'dog' })).toBeVisible()
    const speaker = page.getByRole('button', { name: 'Play pronunciation' })

    await speaker.click()
    await expect.poll(spokenWords).toEqual(['dog’s'])
    expect(mediaUrls).toEqual([
      'https://upload.wikimedia.org/wikipedia/commons/blocked.wav',
    ])
    expect(await audioStartedUrls()).toEqual([])
    await expect(
      page.getByRole('button', { name: 'Audio credit' })
    ).toHaveCount(0)

    await speaker.click()
    await delayedRequested
    await expect.poll(spokenWords).toEqual(['dog’s', 'dog’s'])
    expect(mediaUrls).toEqual([
      'https://upload.wikimedia.org/wikipedia/commons/blocked.wav',
      'https://upload.wikimedia.org/wikipedia/commons/delayed.wav',
    ])

    releaseDelayed()
    await delayedSettled
    await flushFrames(page)

    expect(await spokenWords()).toEqual(['dog’s', 'dog’s'])
    expect(await audioStartedUrls()).toEqual([])
    await expect(
      page.getByRole('button', { name: 'Audio credit' })
    ).toHaveCount(0)
  })

  test('ignores late audio and credit from a superseded speaker click', async ({
    page,
  }) => {
    let click = 0
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let markFirstSettled!: () => void
    const firstSettled = new Promise<void>((resolve) => {
      markFirstSettled = resolve
    })
    const mediaUrls: string[] = []

    await page.route('**/api/pronunciation/recording', async (route) => {
      click++
      if (click === 1) {
        try {
          await firstGate
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(
              recordingPayload(30, 'stale.wav', { author: 'Stale Reader' })
            ),
          })
        } catch {
          // Request was aborted when the second click superseded it.
        } finally {
          markFirstSettled()
        }
        return
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          recordingPayload(31, 'latest.wav', { author: 'Latest Reader' })
        ),
      })
    })
    await page.route('https://upload.wikimedia.org/**', (route) => {
      mediaUrls.push(route.request().url())
      return route.fulfill({
        status: 200,
        contentType: 'audio/wav',
        body: silentWavBuffer(),
      })
    })

    const { spokenWords, audioStartedUrls } =
      await installMediaAndSpeechSpies(page)
    await lookUp(page, dogPossessive)
    await expect(page.getByRole('heading', { name: 'dog' })).toBeVisible()
    const speaker = page.getByRole('button', { name: 'Play pronunciation' })

    const firstRequest = page.waitForRequest('**/api/pronunciation/recording')
    const firstFailed = page.waitForEvent('requestfailed', (req) =>
      req.url().includes('/api/pronunciation/recording')
    )
    await speaker.click()
    await firstRequest
    await speaker.click()

    const abortedFirst = await firstFailed
    expect(abortedFirst.failure()?.errorText).toContain('ERR_ABORTED')

    const creditToggle = page.getByRole('button', { name: 'Audio credit' })
    await expect(creditToggle).toBeVisible()
    releaseFirst()
    await firstSettled
    await flushFrames(page)

    await creditToggle.click()
    const region = page.getByRole('region', {
      name: 'Pronunciation attribution',
    })
    await expect(region).toContainText('Latest Reader')
    await expect(region).toContainText('CC0-1.0')
    await expect(region).not.toContainText('Stale Reader')
    expect(mediaUrls).toEqual([
      'https://upload.wikimedia.org/wikipedia/commons/latest.wav',
    ])
    expect(await audioStartedUrls()).toEqual([
      'https://upload.wikimedia.org/wikipedia/commons/latest.wav',
    ])
    expect(await spokenWords()).toEqual([])
  })
})
