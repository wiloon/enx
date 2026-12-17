import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import RephrasePage from '../page'
import { apiService } from '@/services/api'

jest.mock('@/services/api', () => ({
  apiService: { rephrase: jest.fn() },
}))

const mockRephrase = apiService.rephrase as jest.Mock

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <RephrasePage />
    </QueryClientProvider>
  )
}

const okData = {
  idiomatic: 'Could you review this when you get a chance?',
  alternatives: [{ text: 'Mind reviewing this?', register: 'casual (Slack)' }],
  notes: ['用 when you get a chance 弱化催促。'],
}

beforeEach(() => {
  jest.clearAllMocks()
})

it('disables submit until there is input', () => {
  renderPage()
  const button = screen.getByRole('button', { name: 'Rephrase' })
  expect(button).toBeDisabled()

  fireEvent.change(screen.getByLabelText(/Type in Chinese or rough English/i), {
    target: { value: '帮我看下这个' },
  })
  expect(button).toBeEnabled()
})

it('shows the counter starting at 180 Unicode code points', () => {
  renderPage()
  const box = screen.getByRole('textbox', {
    name: 'Type in Chinese or rough English',
  })
  const belowThreshold = `😀${'字'.repeat(178)}`
  fireEvent.change(box, { target: { value: belowThreshold } })
  expect(screen.queryByText(/\d+ \/ 200/)).not.toBeInTheDocument()

  fireEvent.change(box, { target: { value: `${belowThreshold}字` } })
  expect(screen.getByText('180 / 200')).toHaveClass('text-muted-foreground')
})

it('marks 201 Unicode code points as destructive and blocks submission', () => {
  renderPage()
  const box = screen.getByLabelText(/Type in Chinese or rough English/i)
  fireEvent.change(box, { target: { value: `😀${'字'.repeat(200)}` } })

  expect(screen.getByText('201 / 200')).toHaveClass('text-destructive')
  const submit = screen.getByRole('button', { name: 'Rephrase' })
  expect(submit).toBeDisabled()
  fireEvent.click(submit)
  fireEvent.keyDown(box, { key: 'Enter' })
  expect(mockRephrase).not.toHaveBeenCalled()
})

it('submits exactly 200 Unicode code points', async () => {
  const input = `😀${'字'.repeat(199)}`
  mockRephrase.mockResolvedValue({ success: true, data: okData })
  renderPage()
  fireEvent.change(screen.getByLabelText(/Type in Chinese or rough English/i), {
    target: { value: input },
  })

  expect(screen.getByText('200 / 200')).toHaveClass('text-muted-foreground')
  const submit = screen.getByRole('button', { name: 'Rephrase' })
  expect(submit).toBeEnabled()
  fireEvent.click(submit)
  await screen.findByText(okData.idiomatic)
  expect(mockRephrase).toHaveBeenCalledWith(input)
})

it('submits the trimmed input and renders the idiomatic rendering, alternatives, and notes', async () => {
  mockRephrase.mockResolvedValue({ success: true, data: okData })
  renderPage()

  fireEvent.change(screen.getByLabelText(/Type in Chinese or rough English/i), {
    target: { value: '  帮我看下这个  ' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Rephrase' }))

  await waitFor(() =>
    expect(
      screen.getByText('Could you review this when you get a chance?')
    ).toBeInTheDocument()
  )
  expect(mockRephrase).toHaveBeenCalledWith('帮我看下这个')
  expect(screen.getByText('Mind reviewing this?')).toBeInTheDocument()
  expect(screen.getByText('casual (Slack)')).toBeInTheDocument()
  expect(
    screen.getByText('用 when you get a chance 弱化催促。')
  ).toBeInTheDocument()
})

it('shows the backend error message when the request fails', async () => {
  mockRephrase.mockResolvedValue({
    success: false,
    error: 'Insufficient credits. Top up or subscribe to continue.',
  })
  renderPage()

  fireEvent.change(screen.getByLabelText(/Type in Chinese or rough English/i), {
    target: { value: '帮我看下这个' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Rephrase' }))

  await waitFor(() =>
    expect(
      screen.getByText('Insufficient credits. Top up or subscribe to continue.')
    ).toBeInTheDocument()
  )
})

it('clears the box and the previous result via the Clear button', async () => {
  mockRephrase.mockResolvedValue({ success: true, data: okData })
  renderPage()

  const box = screen.getByLabelText(/Type in Chinese or rough English/i)
  fireEvent.change(box, { target: { value: '帮我看下这个' } })
  fireEvent.click(screen.getByRole('button', { name: 'Rephrase' }))
  await waitFor(() =>
    expect(
      screen.getByText('Could you review this when you get a chance?')
    ).toBeInTheDocument()
  )

  fireEvent.click(screen.getByRole('button', { name: 'Clear' }))

  expect(box).toHaveValue('')
  expect(
    screen.queryByText('Could you review this when you get a chance?')
  ).not.toBeInTheDocument()
})

it.each([
  ['result', { success: true, data: okData }, okData.idiomatic],
  ['error', { success: false, error: 'Rephrase failed' }, 'Rephrase failed'],
] as const)(
  'can clear a retained %s after erasing the input',
  async (_, response, message) => {
    mockRephrase.mockResolvedValue(response)
    renderPage()

    const box = screen.getByRole('textbox', {
      name: 'Type in Chinese or rough English',
    })
    fireEvent.change(box, { target: { value: '你好' } })
    fireEvent.click(screen.getByRole('button', { name: 'Rephrase' }))
    const feedback = await screen.findByText(message)

    fireEvent.change(box, { target: { value: '' } })
    expect(feedback).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))

    expect(feedback).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Clear' })
    ).not.toBeInTheDocument()
    expect(box).toHaveValue('')
    expect(box).toHaveFocus()
  }
)

it('Escape clears the box, but not while composing an IME candidate', () => {
  renderPage()
  const box = screen.getByLabelText(/Type in Chinese or rough English/i)

  fireEvent.change(box, { target: { value: '帮我看下这个' } })
  fireEvent.keyDown(box, { key: 'Escape', isComposing: true })
  expect(box).toHaveValue('帮我看下这个')

  fireEvent.keyDown(box, { key: 'Escape' })
  expect(box).toHaveValue('')
})

it('shows Clear only when there is input on a fresh page', () => {
  renderPage()
  expect(
    screen.queryByRole('button', { name: 'Clear' })
  ).not.toBeInTheDocument()

  fireEvent.change(screen.getByLabelText(/Type in Chinese or rough English/i), {
    target: { value: '你好' },
  })
  expect(screen.getByRole('button', { name: 'Clear' })).toBeEnabled()
})

it('selects the whole input on focus once a result is showing', async () => {
  mockRephrase.mockResolvedValue({ success: true, data: okData })
  renderPage()

  const box = screen.getByLabelText(
    /Type in Chinese or rough English/i
  ) as HTMLTextAreaElement
  const select = jest.spyOn(box, 'select')

  fireEvent.change(box, { target: { value: '帮我看下这个' } })
  fireEvent.focus(box)
  expect(select).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole('button', { name: 'Rephrase' }))
  await waitFor(() =>
    expect(
      screen.getByText('Could you review this when you get a chance?')
    ).toBeInTheDocument()
  )

  fireEvent.focus(box)
  expect(select).toHaveBeenCalled()
})

it('copies a rendering to the clipboard', async () => {
  const writeText = jest.fn().mockResolvedValue(undefined)
  Object.assign(navigator, { clipboard: { writeText } })
  mockRephrase.mockResolvedValue({ success: true, data: okData })
  renderPage()

  fireEvent.change(screen.getByLabelText(/Type in Chinese or rough English/i), {
    target: { value: '帮我看下这个' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Rephrase' }))
  await waitFor(() =>
    expect(
      screen.getByText('Could you review this when you get a chance?')
    ).toBeInTheDocument()
  )

  fireEvent.click(screen.getAllByRole('button', { name: 'Copy' })[0])
  expect(writeText).toHaveBeenCalledWith(
    'Could you review this when you get a chance?'
  )
  expect(
    await screen.findByRole('button', { name: 'Copied' })
  ).toBeInTheDocument()
})
