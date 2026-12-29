export const book = 'https://standardebooks.org/ebooks/author/book/text'

export const pins = [
  ['chapter-1', 'Lights came on.'],
  ['chapter-2', 'The train pulled in.'],
  ['single-page', 'The station was quiet.'],
].map(([id, sentence]) => {
  const sourceUrl = `${book}/${id}`
  return {
    id,
    bookKey: id === 'single-page' ? sourceUrl : book,
    anchor: { sentence, sourceUrl },
  }
})
