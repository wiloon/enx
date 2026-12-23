import { fireEvent, render, screen } from '@testing-library/react'
import SaveLinkCard from '../SaveLinkCard'

const URL_SHOWN = 'https://www.infoq.com/articles/kube?id=7'

const setup = (
  props: Partial<React.ComponentProps<typeof SaveLinkCard>> = {}
) => {
  const onSave = jest.fn()
  const onRemove = jest.fn()
  render(
    <SaveLinkCard
      url={URL_SHOWN}
      saved={false}
      busy={null}
      savedListUrl="https://catglish.test/saved"
      onSave={onSave}
      onRemove={onRemove}
      {...props}
    />
  )
  return { onSave, onRemove }
}

describe('SaveLinkCard', () => {
  it('offers Save as an outline action beside the visible disclosure', () => {
    setup()
    const save = screen.getByRole('button', { name: 'Save' })
    expect(save).not.toHaveClass('bg-brand')
    expect(save).toHaveClass('border', 'border-brand/40', 'text-brand')
    expect(save).not.toHaveClass('shadow-sm')
    expect(save.parentElement).toContainElement(
      screen.getByText('Link and title, not content')
    )
  })

  it('shows the exact address and says only the link is saved, saving nothing on render', () => {
    const { onSave } = setup()

    expect(screen.getByTestId('save-link-url')).toHaveTextContent(URL_SHOWN)
    expect(screen.getByText('Save this link')).toBeInTheDocument()
    expect(screen.getByText('Link and title, not content')).toBeInTheDocument()
    expect(onSave).not.toHaveBeenCalled()
  })

  it.each([false, true])(
    'keeps a long address in sans-serif on one line with full native hover text (saved=%s)',
    saved => {
      const longUrl = `https://www.infoq.com/news/2026/10/x/?${'utm_term=a&'.repeat(20)}`
      setup({ url: longUrl, saved })

      const address = screen.getByTestId('save-link-url')
      expect(address).toHaveClass('truncate', 'font-sans')
      expect(address).toHaveAttribute('title', longUrl)
      expect(
        screen.queryByRole('tooltip', { hidden: true })
      ).not.toBeInTheDocument()
    }
  )

  it('saves with a single click on its Save button, with no confirmation step', () => {
    const { onSave } = setup()

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(onSave).toHaveBeenCalledTimes(1)
  })

  it('cannot be clicked again while saving', () => {
    setup({ busy: 'saving' })

    expect(screen.getByText('Saving…')).toBeInTheDocument()
    expect(screen.getByTestId('save-link-save')).toBeDisabled()
  })

  it('once saved, says so and offers Remove', () => {
    const { onRemove, onSave } = setup({ saved: true })

    expect(screen.getByRole('status')).toHaveTextContent('Link saved')
    fireEvent.click(screen.getByTestId('save-link-remove'))

    expect(onRemove).toHaveBeenCalledTimes(1)
    expect(onSave).not.toHaveBeenCalled()
  })

  it('once saved, links to the full Saved list on the website in a new tab', () => {
    setup({ saved: true })

    const link = screen.getByTestId('save-link-view-all')
    expect(link).toHaveAttribute('href', 'https://catglish.test/saved')
    expect(link).toHaveAttribute('target', '_blank')
  })

  it('does not offer the Saved list before the link is saved', () => {
    setup()

    expect(screen.queryByTestId('save-link-view-all')).not.toBeInTheDocument()
  })

  it('shows the error it is given', () => {
    setup({ error: 'You can save up to 1000 pages.' })

    expect(screen.getByRole('alert')).toHaveTextContent(
      'You can save up to 1000 pages.'
    )
  })
})
