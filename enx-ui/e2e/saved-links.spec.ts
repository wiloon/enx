import { expect, skipWithoutLogin, test } from './fixtures'
import { expectNoPageOverflow, renderedLines } from './layout'
import { tokenColour } from './theme'

const path = '/saved'

// Non-English browser locale + Pacific time so a timestamp just after midnight
// UTC proves both English month formatting and local-day conversion.
test.use({
  locale: 'zh-CN',
  timezoneId: 'America/Los_Angeles',
  viewport: { width: 1280, height: 900 },
})

test.describe('saved links desktop', { tag: '@signed-in' }, () => {
  skipWithoutLogin(test)

  test.beforeEach(async ({ page }) => {
    const me = {
      id: 'saved-reader',
      name: 'Saved Reader',
      email: 'reader@example.com',
      status: 'active',
    }
    await page.route('**/api/me', (route) => route.fulfill({ json: me }))
    await page.route('**/api/version', (route) =>
      route.fulfill({ json: { version: 'e2e' } })
    )
  })

  test('renders clickable rows, quiet delete icon, local English date, truncation and alignment', async ({
    page,
    context,
    signedIn,
  }) => {
    void signedIn
    const shortTitle = 'Understanding Event-Driven Systems'
    const shortUrl = 'https://www.infoq.com/articles/saved-link-demo'
    const longTitle =
      'Designing Resilient Distributed Systems Across Multiple Regions With Graceful Degradation and Clear Observability Signals'
    const longHost =
      'very-long-subdomain.deeply-nested-department.internal-documentation-portal.enterprise-example-organization-with-a-very-long-hostname.com'
    const longUrl = `https://${longHost}/articles/resilient-distributed-systems`

    await page.route('**/api/saved-pages', (route) =>
      route.fulfill({
        json: {
          success: true,
          pages: [
            {
              id: 'p-1',
              url: shortUrl,
              title: shortTitle,
              host: 'www.infoq.com',
              // 2026-10-15 01:30 UTC is 2026-10-14 18:30 PDT (America/Los_Angeles).
              createdAt: '2026-10-15T01:30:00Z',
            },
            {
              id: 'p-2',
              url: longUrl,
              title: longTitle,
              host: longHost,
              createdAt: '2026-10-14T12:00:00Z',
            },
          ],
        },
      })
    )
    await page.route('**/api/saved-pages/*', (route) =>
      route.fulfill({ json: { success: true } })
    )
    await context.route('https://www.infoq.com/**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<html><body><p>Saved target</p></body></html>',
      })
    )

    await page.goto(path)
    await expect(
      page.getByRole('heading', { name: 'Saved Links' })
    ).toBeVisible()

    const rows = page.getByRole('main').getByRole('listitem')
    await expect(rows).toHaveCount(2)

    const brandColor = await tokenColour(page, '--brand')
    const mutedColor = await tokenColour(page, '--muted-foreground')
    const destructiveColor = await tokenColour(page, '--destructive')

    // 1. Date formatting: English month in a zh-CN browser, local calendar day
    //    (Oct 14 in America/Los_Angeles, not UTC Oct 15).
    const firstRow = rows.nth(0)
    const firstLink = firstRow.getByRole('link', {
      name: new RegExp(`${shortTitle}.*opens in a new tab`, 'i'),
    })
    await expect(firstLink).toBeVisible()
    await expect(firstLink).toContainText('www.infoq.com · Saved Oct 14, 2026')

    // 2. Link title uses brand colour, and hover / pressed / focus-visible give
    //    visible feedback, while clicking opens the saved URL in a new tab.
    const firstTitleText = firstLink.getByText(shortTitle)
    await expect(firstTitleText).toHaveCSS('color', brandColor)

    const rowBgAtRest = await firstRow.evaluate(
      (el) => getComputedStyle(el).backgroundColor
    )
    await firstLink.hover()
    await expect
      .poll(() =>
        firstRow.evaluate((el) => getComputedStyle(el).backgroundColor)
      )
      .not.toBe(rowBgAtRest)
    await expect
      .poll(() =>
        firstTitleText.evaluate((el) => getComputedStyle(el).textDecorationLine)
      )
      .toContain('underline')

    const linkBox = (await firstLink.boundingBox())!
    await page.mouse.move(
      linkBox.x + linkBox.width / 2,
      linkBox.y + linkBox.height / 2
    )
    await page.mouse.down()
    await expect
      .poll(() =>
        firstLink.evaluate((el) => parseFloat(getComputedStyle(el).opacity))
      )
      .toBeLessThan(1)
    await page.mouse.move(0, 0)
    await page.mouse.up()

    // Keyboard focus via Tab then Shift+Tab triggers :focus-visible on the link.
    await firstLink.focus()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Shift+Tab')
    await expect(firstLink).toBeFocused()
    await expect
      .poll(() => firstLink.evaluate((el) => getComputedStyle(el).boxShadow))
      .not.toBe('none')

    // Forced-colors mode suppresses box-shadow, so keyboard focus must still
    // render a visible outline.
    await page.emulateMedia({ forcedColors: 'active' })
    await firstLink.focus()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Shift+Tab')
    await expect(firstLink).toBeFocused()
    const forcedFocusOutline = await firstLink.evaluate((el) => {
      const style = getComputedStyle(el)
      return {
        outlineStyle: style.outlineStyle,
        outlineWidth: parseFloat(style.outlineWidth),
      }
    })
    expect(forcedFocusOutline.outlineStyle).not.toBe('none')
    expect(forcedFocusOutline.outlineWidth).toBeGreaterThan(0)
    await page.emulateMedia({ forcedColors: 'none' })

    const [popup] = await Promise.all([
      page.waitForEvent('popup'),
      firstLink.click(),
    ])
    await expect(popup).toHaveURL(shortUrl)
    await popup.close()

    // 3. Long title truncates with ellipsis to one line while keeping the
    //    ExternalLink icon visible, and a long hostname truncates without
    //    hiding the Saved date suffix.
    const secondRow = rows.nth(1)
    const secondLink = secondRow.getByRole('link', {
      name: new RegExp(`${longTitle}.*opens in a new tab`, 'i'),
    })
    const longTitleText = secondLink.getByText(longTitle)
    await expect(longTitleText).toHaveCSS('text-overflow', 'ellipsis')
    await expect(longTitleText).toHaveCSS('overflow', 'hidden')
    await expect(longTitleText).toHaveCSS('white-space', 'nowrap')
    const truncation = await longTitleText.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }))
    expect(truncation.scrollWidth).toBeGreaterThan(truncation.clientWidth)
    expect(await longTitleText.evaluate(renderedLines, false)).toBe(1)

    const externalIcon = secondLink.locator('svg')
    await expect(externalIcon).toBeVisible()
    const externalIconBox = (await externalIcon.boundingBox())!
    const secondDeleteButton = secondRow.getByRole('button', {
      name: `Delete ${longTitle}`,
    })
    const secondDeleteBox = (await secondDeleteButton.boundingBox())!
    expect(externalIconBox.width).toBeGreaterThan(0)
    expect(externalIconBox.height).toBeGreaterThan(0)
    expect(externalIconBox.x + externalIconBox.width).toBeLessThanOrEqual(
      secondDeleteBox.x
    )

    const longHostText = secondLink.getByText(longHost, { exact: true })
    await expect(longHostText).toHaveCSS('text-overflow', 'ellipsis')
    await expect(longHostText).toHaveCSS('overflow', 'hidden')
    await expect(longHostText).toHaveCSS('white-space', 'nowrap')
    const hostTruncation = await longHostText.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }))
    expect(hostTruncation.scrollWidth).toBeGreaterThan(
      hostTruncation.clientWidth
    )
    expect(await longHostText.evaluate(renderedLines, false)).toBe(1)

    const savedDateSuffix = secondLink.getByText('· Saved Oct 14, 2026')
    await expect(savedDateSuffix).toBeVisible()
    const savedDateBox = (await savedDateSuffix.boundingBox())!
    expect(savedDateBox.width).toBeGreaterThan(0)
    expect(savedDateBox.height).toBeGreaterThan(0)
    expect(savedDateBox.x + savedDateBox.width).toBeLessThanOrEqual(
      secondDeleteBox.x
    )

    // 4. Edit and delete icons: muted at rest, delete aligned with row right
    //    padding and destructive on hover/focus, clicking delete never opens
    //    the link.
    const firstEditButton = firstRow.getByRole('button', {
      name: `Rename ${shortTitle}`,
    })
    const firstDeleteButton = firstRow.getByRole('button', {
      name: `Delete ${shortTitle}`,
    })
    const firstRowBox = (await firstRow.boundingBox())!
    const firstLinkBox = (await firstLink.boundingBox())!
    const trashSvgBox = (await firstDeleteButton.locator('svg').boundingBox())!
    const leftPadding = firstLinkBox.x - firstRowBox.x
    const rightGap =
      firstRowBox.x + firstRowBox.width - (trashSvgBox.x + trashSvgBox.width)
    expect(Math.abs(rightGap - leftPadding)).toBeLessThanOrEqual(1)

    await page.mouse.move(0, 0)
    await expect(firstEditButton).toHaveCSS('color', mutedColor)
    await expect(firstDeleteButton).toHaveCSS('color', mutedColor)
    expect(mutedColor).not.toBe(destructiveColor)

    await firstDeleteButton.hover()
    await expect(firstDeleteButton).toHaveCSS('color', destructiveColor)

    await page.mouse.move(0, 0)
    await expect(firstDeleteButton).toHaveCSS('color', mutedColor)

    await firstLink.focus()
    await page.keyboard.press('Tab')
    await expect(firstEditButton).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(firstDeleteButton).toBeFocused()
    await expect(firstDeleteButton).toHaveCSS('color', destructiveColor)

    let openedPopup = false
    page.on('popup', () => {
      openedPopup = true
    })
    await firstDeleteButton.click()
    await expect(page.getByRole('status')).toContainText(
      `Removed ${shortTitle}`
    )
    expect(openedPopup).toBe(false)

    await expectNoPageOverflow(page)
  })

  test('renames a saved link by mouse and by keyboard alone, restoring focus to the edit button', async ({
    page,
    signedIn,
  }) => {
    void signedIn
    const initialPages = [
      {
        id: 'r-1',
        url: 'https://martinfowler.com/articles/patterns-of-distributed-systems',
        title: 'Patterns of Distributed Systems',
        host: 'martinfowler.com',
        createdAt: '2026-10-16T08:00:00Z',
      },
      {
        id: 'r-2',
        url: 'https://example.com/untitled',
        title: '',
        host: 'example.com',
        createdAt: '2026-10-14T12:00:00Z',
      },
    ]
    const patchBodies: Array<{ id: string; body: unknown }> = []

    await page.route('**/api/saved-pages', (route) =>
      route.fulfill({ json: { success: true, pages: initialPages } })
    )
    await page.route('**/api/saved-pages/*', async (route) => {
      if (route.request().method() !== 'PATCH') {
        await route.fulfill({ json: { success: true } })
        return
      }
      const id = route.request().url().split('/').pop()!
      const body = route.request().postDataJSON() as Record<string, unknown>
      patchBodies.push({ id, body })
      const base = initialPages.find((p) => p.id === id)!
      await route.fulfill({
        json: {
          success: true,
          page: { ...base, title: body.title as string },
        },
      })
    })

    await page.goto(path)
    const rows = page.getByRole('main').getByRole('listitem')
    await expect(rows).toHaveCount(2)

    const mutedColor = await tokenColour(page, '--muted-foreground')
    const firstRow = rows.nth(0)
    const firstEditButton = firstRow.getByRole('button', {
      name: 'Rename Patterns of Distributed Systems',
    })
    const firstDeleteButton = firstRow.getByRole('button', {
      name: 'Delete Patterns of Distributed Systems',
    })
    await expect(firstEditButton).toHaveCSS('color', mutedColor)
    await expect(firstDeleteButton).toHaveCSS('color', mutedColor)

    // Mouse: rename and save.
    await firstEditButton.click()
    const firstInput = firstRow.getByRole('textbox', { name: 'Link title' })
    await expect(firstInput).toBeFocused()
    await expect(firstInput).toHaveValue('Patterns of Distributed Systems')
    await firstInput.fill('Distributed Systems Notes')
    await firstRow.getByRole('button', { name: 'Save' }).click()

    await expect(
      firstRow.getByRole('link', {
        name: /Distributed Systems Notes.*opens in a new tab/i,
      })
    ).toBeVisible()
    const renamedFirstEdit = firstRow.getByRole('button', {
      name: 'Rename Distributed Systems Notes',
    })
    await expect(renamedFirstEdit).toBeFocused()
    expect(patchBodies).toEqual([
      { id: 'r-1', body: { title: 'Distributed Systems Notes' } },
    ])

    // Mouse: cancel restores focus without sending a PATCH.
    await renamedFirstEdit.click()
    await firstRow
      .getByRole('textbox', { name: 'Link title' })
      .fill('Discarded Draft')
    await firstRow.getByRole('button', { name: 'Cancel' }).click()
    await expect(renamedFirstEdit).toBeFocused()
    expect(patchBodies).toHaveLength(1)

    // Keyboard alone: Escape cancels and Enter saves on an untitled link.
    const secondRow = rows.nth(1)
    const secondLink = secondRow.getByRole('link')
    const secondEditButton = secondRow.getByRole('button', {
      name: 'Rename https://example.com/untitled',
    })
    await secondLink.focus()
    await page.keyboard.press('Tab')
    await expect(secondEditButton).toBeFocused()

    await page.keyboard.press('Enter')
    const secondInput = secondRow.getByRole('textbox', { name: 'Link title' })
    await expect(secondInput).toBeFocused()
    await expect(secondInput).toHaveValue('')
    await page.keyboard.type('Temporary Draft')
    await page.keyboard.press('Escape')
    await expect(secondEditButton).toBeFocused()
    expect(patchBodies).toHaveLength(1)

    await page.keyboard.press('Enter')
    await expect(secondInput).toBeFocused()
    await page.keyboard.type('Keyboard Renamed Link')
    await page.keyboard.press('Enter')

    await expect(
      secondRow.getByRole('link', {
        name: /Keyboard Renamed Link.*opens in a new tab/i,
      })
    ).toBeVisible()
    await expect(
      secondRow.getByRole('button', { name: 'Rename Keyboard Renamed Link' })
    ).toBeFocused()
    expect(patchBodies).toEqual([
      { id: 'r-1', body: { title: 'Distributed Systems Notes' } },
      { id: 'r-2', body: { title: 'Keyboard Renamed Link' } },
    ])

    await expectNoPageOverflow(page)
  })
})
