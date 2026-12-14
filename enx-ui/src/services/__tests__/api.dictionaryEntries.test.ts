import { ApiService } from '../api'

const reply = (status: number) => ({
  ok: status === 200,
  status,
  json: async () =>
    status === 200
      ? [{ Word: 'run', Status: 'found' }]
      : { message: 'Refused' },
})
beforeEach(() => {
  global.fetch = jest.fn()
  jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => jest.restoreAllMocks())
it.each([200, 400, 405, 415, 501, 'network', 401, 429, 500])(
  'reads definitions through the authenticated transport (%s)',
  async (status) => {
    const service = new ApiService()
    service.setAccessToken('token')
    const fetchMock = global.fetch as jest.Mock
    if (status === 'network')
      fetchMock.mockRejectedValueOnce(new TypeError('network'))
    else fetchMock.mockResolvedValueOnce(reply(status as number))
    fetchMock.mockResolvedValue(reply(200))
    const result = await service.dictionaryEntries('run')
    const fallback = [400, 405, 415, 501, 'network'].includes(status)
    expect(fetchMock).toHaveBeenCalledTimes(fallback ? 2 : 1)
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      '/api/dictionary/entries',
      expect.objectContaining({
        method: 'QUERY',
        body: '{"words":["run"],"includeLemma":true}',
        headers: expect.objectContaining({
          'Content-Type': 'application/json',
          Authorization: 'Bearer token',
          'X-Enx-Tz-Offset': expect.any(String),
        }),
      })
    )
    if (fallback)
      expect(fetchMock).toHaveBeenNthCalledWith(
        2,
        '/api/dictionary/entries/query',
        expect.objectContaining({
          method: 'POST',
          body: '{"words":["run"],"includeLemma":true}',
        })
      )
    expect(result.success).toBe(status === 200 || fallback)
  }
)

it('posts the AI word request and keeps the server message of a 429', async () => {
  const fetchMock = global.fetch as jest.Mock
  fetchMock.mockResolvedValueOnce({
    ok: false,
    status: 429,
    json: async () => ({ message: 'The AI is cooling down.' }),
  })

  const result = await new ApiService().aiWord('zorb', 'en')

  expect(fetchMock).toHaveBeenCalledWith(
    '/api/dictionary/ai-word',
    expect.objectContaining({
      method: 'POST',
      body: '{"word":"zorb","explanationLanguage":"en"}',
    })
  )
  expect(result).toMatchObject({
    success: false,
    status: 429,
    error: 'The AI is cooling down.',
  })
})

// ADR-103 Decision 1: the override travels in the body of both methods.
it.each(['en', 'zh-Hans'] as const)(
  'sends the explanation language %s in the QUERY body and its POST fallback',
  async (language) => {
    const fetchMock = global.fetch as jest.Mock
    fetchMock.mockResolvedValueOnce(reply(405)).mockResolvedValue(reply(200))

    await new ApiService().dictionaryEntries('run', language)

    expect(
      fetchMock.mock.calls.map(([path, init]) => [
        init.method,
        path,
        JSON.parse(init.body),
      ])
    ).toEqual([
      [
        'QUERY',
        '/api/dictionary/entries',
        { words: ['run'], explanationLanguage: language, includeLemma: true },
      ],
      [
        'POST',
        '/api/dictionary/entries/query',
        { words: ['run'], explanationLanguage: language, includeLemma: true },
      ],
    ])
  }
)
