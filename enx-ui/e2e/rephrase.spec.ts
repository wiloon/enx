import { test, expect, skipWithoutLogin } from './fixtures'
import { me } from './admin-me'
import { tokenColour } from './theme'

const answer = {
  idiomatic: 'Could you review this when you get a chance?',
  alternatives: [{ text: 'Mind reviewing this?', register: 'Casual' }],
  notes: ['用 when you get a chance 弱化催促。'],
}
const inputLabel = 'Type in Chinese or rough English'

test.describe('Rephrase (signed in)', { tag: '@signed-in' }, () => {
  skipWithoutLogin(test)

  test.beforeEach(async ({ page, signedIn }) => {
    void signedIn
    await page.route('**/api/me', (route) =>
      route.fulfill({
        json: { ...me, id: 'user-e2e', name: 'E2E Reader', isAdmin: false },
      })
    )
    await page.route('**/api/version', (route) =>
      route.fulfill({ json: { version: 'e2e', commit: '', build_time: '' } })
    )
    await page.route('**/api/rephrase', (route) =>
      route.fulfill({ json: { success: true, ...answer } })
    )
    await page.goto('/rephrase')
  })

  test('frames the editor once and grows the textarea up to its height limit', async ({
    page,
  }) => {
    const input = page.getByRole('textbox', { name: inputLabel })
    const composer = page.locator('form').filter({ has: input })
    const label = page.locator('label').filter({ hasText: inputLabel })
    const submit = composer.getByRole('button', { name: 'Rephrase' })

    await expect(input).toHaveValue('')
    await expect(submit).toBeDisabled()
    await expect(composer).toHaveCSS('border-width', '1px')
    expect(
      await composer.evaluate((el) =>
        parseFloat(getComputedStyle(el).borderRadius)
      )
    ).toBeGreaterThan(0)
    await expect(
      page.locator('[data-slot="card"]').filter({ has: composer })
    ).toHaveCount(0)
    await expect(label).toHaveCSS('clip-path', 'inset(50%)')
    await expect(label).toHaveCSS('height', '1px')
    await expect(input).toHaveCSS('border-width', '0px')
    await expect(input).toHaveCSS('resize', 'none')
    await expect(input).toHaveCSS('box-shadow', 'none')
    const ring = await tokenColour(page, '--ring')
    const composerShadow = () =>
      composer.evaluate((el) => getComputedStyle(el).boxShadow)
    expect(await composerShadow()).not.toContain(`${ring} 0px 0px 0px 2px`)
    const empty = (await input.boundingBox())!

    await input.focus()
    await expect(input).toBeFocused()
    await expect(composer).toHaveCSS('border-width', '1px')
    await expect(input).toHaveCSS('border-width', '0px')
    await expect(input).toHaveCSS('box-shadow', 'none')
    await expect(input).toHaveCSS('outline-style', 'none')
    await expect.poll(composerShadow).toContain(`${ring} 0px 0px 0px 2px`)

    await input.fill('word\n'.repeat(7))
    const multiline = (await input.boundingBox())!
    expect(multiline.height).toBeGreaterThan(empty.height)
    await expect(submit).toHaveCSS(
      'background-color',
      await tokenColour(page, '--brand')
    )

    await input.fill('word\n'.repeat(35))
    const { height, maxHeight, scrollHeight } = await input.evaluate((el) => ({
      height: el.getBoundingClientRect().height,
      maxHeight: parseFloat(getComputedStyle(el).maxHeight),
      scrollHeight: el.scrollHeight,
    }))
    expect(height).toBeGreaterThan(multiline.height)
    expect(height).toBeCloseTo(maxHeight, 0)
    expect(scrollHeight).toBeGreaterThan(height)
    await expect(input).toHaveCSS('overflow-y', 'auto')
  })

  test('puts the idiomatic sentence and Copy first in a separate result card below the editor', async ({
    page,
  }) => {
    const input = page.getByRole('textbox', { name: inputLabel })
    const composer = page.locator('form').filter({ has: input })
    await input.fill('帮我看下这个')
    await composer.getByRole('button', { name: 'Rephrase' }).click()

    const idiomatic = page.getByText(answer.idiomatic, { exact: true })
    const result = page.locator('[data-slot="card"]').filter({ has: idiomatic })
    await expect(result).toHaveCSS('border-width', '1px')
    const editorBox = (await composer.boundingBox())!
    const resultBox = (await result.boundingBox())!
    expect(resultBox.y).toBeGreaterThan(editorBox.y + editorBox.height)

    const copy = result
      .getByRole('button', { name: 'Copy', exact: true })
      .first()
    const alternatives = result.getByRole('heading', { name: 'Alternatives' })
    const notes = result.getByRole('heading', { name: 'Notes' })
    await expect(result.getByText(answer.alternatives[0].text)).toBeVisible()
    await expect(result.getByText(answer.notes[0])).toBeVisible()
    const sentenceBox = (await idiomatic.boundingBox())!
    const copyBox = (await copy.boundingBox())!
    const alternativesBox = (await alternatives.boundingBox())!
    const notesBox = (await notes.boundingBox())!
    expect(copyBox.x).toBeGreaterThan(sentenceBox.x)
    expect(copyBox.y).toBeCloseTo(sentenceBox.y)
    expect(alternativesBox.y).toBeGreaterThan(
      Math.max(sentenceBox.y + sentenceBox.height, copyBox.y + copyBox.height)
    )
    expect(notesBox.y).toBeGreaterThan(alternativesBox.y)
  })
})
