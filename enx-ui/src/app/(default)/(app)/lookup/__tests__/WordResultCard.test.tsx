import { act, fireEvent, render, screen } from '@testing-library/react'
import WordResultCard from '../WordResultCard'
import { WordData } from '@/types'
import { playWebPronunciation } from '@/lib/webPronunciation'
import { fullApiRecording } from '@/test/pronunciationTestHelpers'

jest.mock('@/lib/webPronunciation', () => ({
  ...jest.requireActual('@/lib/webPronunciation'),
  playWebPronunciation: jest.fn(),
}))

const data: WordData = {
  Id: 'w1',
  Key: 'run',
  English: 'run',
  Pronunciation: 'rʌn',
  Chinese: 'v. 跑',
  LoadCount: 3,
  Known: false,
  WordType: 0,
}

const mockPlayWebPronunciation = playWebPronunciation as jest.Mock

beforeEach(() => {
  mockPlayWebPronunciation.mockReset()
})

it('plays the submitted form (data.Key) when the speaker button is clicked and clears stale credit on superseded clicks or word change', () => {
  const { rerender } = render(
    <WordResultCard data={{ ...data, Key: 'dog’s', English: 'dog' }} />
  )
  const speaker = screen.getByRole('button', { name: 'Play pronunciation' })
  fireEvent.click(speaker)
  expect(mockPlayWebPronunciation).toHaveBeenCalledWith(
    'dog’s',
    expect.objectContaining({ api: expect.anything() }),
    expect.any(Function)
  )

  const firstCallback = mockPlayWebPronunciation.mock.calls[0][2]
  fireEvent.click(speaker)
  const secondCallback = mockPlayWebPronunciation.mock.calls[1][2]

  // Superseded first click cannot publish credit.
  act(() => {
    firstCallback({ ...fullApiRecording, id: '20' })
  })
  expect(
    screen.queryByRole('button', { name: 'Audio credit' })
  ).not.toBeInTheDocument()

  // Latest click publishes credit, then changing word clears it.
  act(() => {
    secondCallback({ ...fullApiRecording, id: '20' })
  })
  expect(
    screen.getByRole('button', { name: 'Audio credit' })
  ).toBeInTheDocument()

  rerender(<WordResultCard data={{ ...data, Key: 'cat', English: 'cat' }} />)
  expect(
    screen.queryByRole('button', { name: 'Audio credit' })
  ).not.toBeInTheDocument()
})

it('shows the IPA between slashes even when ECDICT brackets it', () => {
  render(<WordResultCard data={{ ...data, Pronunciation: '[rʌn]' }} />)
  expect(screen.getByText('/rʌn/')).toBeInTheDocument()
})

it('keeps the word id as a small footnote, not a labelled field', () => {
  render(<WordResultCard data={data} />)
  expect(screen.queryByText('Word ID')).not.toBeInTheDocument()
  expect(screen.getByText('ID w1')).toBeInTheDocument()
})

it('shows the lookup source it is given in the footer, beside the id', () => {
  render(<WordResultCard data={data} source="ecdict" />)
  const source = screen.getByTitle('Lookup source')
  expect(source).toHaveTextContent(/^ecdict$/)
  expect(source).toHaveClass('text-muted-foreground')
  expect(source.parentElement).toContainElement(screen.getByText('ID w1'))
})

it('shows no lookup source when none is given', () => {
  render(<WordResultCard data={{ ...data, Source: 'local' }} />)
  expect(screen.queryByTitle('Lookup source')).not.toBeInTheDocument()
})

it('says how many times the word was looked up', () => {
  render(<WordResultCard data={data} />)
  expect(screen.getByTitle('Looked up 3 times')).toBeInTheDocument()
})

it('has no Known badge: a counted lookup always leaves the word in review', () => {
  render(<WordResultCard data={data} />)
  expect(screen.queryByText('Learning')).not.toBeInTheDocument()
  expect(screen.queryByText('Mastered')).not.toBeInTheDocument()
})

it('renders an English-English answer with lemma note, senses and US IPA', () => {
  render(
    <WordResultCard
      data={{
        ...data,
        Chinese: '',
        Pronunciation: '',
        ExplanationLanguage: 'en',
        LemmaNote: 'past tense of leave',
        PronunciationUS: '/lɛft/',
        PronunciationUK: '/left/',
        Senses: [
          { pos: 'n', gloss: 'The west side.', example: 'On the left.' },
          { pos: 'n', gloss: 'Permission to go.' },
          { pos: 'n', gloss: 'A leftover.' },
          { pos: 'adj', gloss: 'Remaining.' },
          { pos: 'adj', gloss: 'Of the left hand.' },
          { pos: 'v', gloss: 'Past of leave.' },
        ],
      }}
    />
  )
  expect(screen.getByTestId('lookup-lemma-note')).toHaveTextContent(
    'past tense of leave'
  )
  expect(screen.getByText('/lɛft/')).toBeInTheDocument()
  const senses = screen.getByTestId('lookup-senses')
  expect(senses.children).toHaveLength(4)
  expect(senses).toHaveTextContent('n The west side.')
  expect(senses).toHaveTextContent('On the left.')
  expect(senses).not.toHaveTextContent('A leftover.')
  expect(senses).not.toHaveTextContent('Past of leave.')
})

it('shows the base form of a Chinese result as a link below the pronunciation', () => {
  const onLookUp = jest.fn()
  render(
    <WordResultCard
      data={{ ...data, English: 'superseded', Lemma: 'supersede' }}
      onLookUp={onLookUp}
    />
  )
  const link = screen.getByRole('button', { name: 'supersede' })
  expect(link.parentElement).toHaveTextContent(/^Base form: supersede$/)
  expect(
    screen
      .getByRole('button', { name: 'Play pronunciation' })
      .compareDocumentPosition(link)
  ).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  fireEvent.click(link)
  expect(onLookUp).toHaveBeenCalledWith('supersede')
})

it('shows no base-form line on a Chinese result without Lemma', () => {
  render(<WordResultCard data={data} onLookUp={jest.fn()} />)
  expect(screen.queryByText(/Base form/)).not.toBeInTheDocument()
})

const english: WordData = {
  ...data,
  Chinese: '',
  ExplanationLanguage: 'en',
  Senses: [{ pos: 'v', gloss: 'To move fast.' }],
}

it.each([
  ['past tense of run', 'run'],
  ['also past tense of see', 'see'],
])('links the lemma within the note "%s"', (note, lemma) => {
  const onLookUp = jest.fn()
  render(
    <WordResultCard
      data={{ ...english, LemmaNote: note, Lemma: lemma }}
      onLookUp={onLookUp}
    />
  )
  const link = screen.getByRole('button', { name: lemma })
  const line = screen.getByTestId('lookup-lemma-note')
  expect(line).toContainElement(link)
  expect(line.textContent).toBe(note)
  expect(screen.queryByText(/Base form/)).not.toBeInTheDocument()
  fireEvent.click(link)
  expect(onLookUp).toHaveBeenCalledWith(lemma)
})

it('keeps a note without Lemma as plain text', () => {
  render(
    <WordResultCard
      data={{ ...english, LemmaNote: 'abbreviation of as soon as possible' }}
      onLookUp={jest.fn()}
    />
  )
  const line = screen.getByTestId('lookup-lemma-note')
  expect(line).toHaveTextContent('abbreviation of as soon as possible')
  expect(line.querySelector('button')).toBeNull()
})

it('shows no base-form link on an English result without a note', () => {
  render(
    <WordResultCard data={{ ...english, Lemma: 'run' }} onLookUp={jest.fn()} />
  )
  expect(screen.queryByRole('button', { name: 'run' })).not.toBeInTheDocument()
  expect(screen.queryByText(/Base form/)).not.toBeInTheDocument()
})
