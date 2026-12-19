import { ApiService } from '../api'

const base = 'http://localhost:8090/api/admin/beta'

type Call = [string, unknown[], string, string, unknown]

const calls: Call[] = [
  ['adminListBetaPrograms', [], 'GET', `${base}/programs`, undefined],
  [
    'adminCreateBetaProgram',
    ['Spring', 250, 1798675199999, { kind: 'days', days: 30 }],
    'POST',
    `${base}/programs`,
    {
      name: 'Spring',
      join_credits: 250,
      ends_at: 1798675199999,
      join_credits_expiry: { kind: 'days', days: 30 },
    },
  ],
  [
    'adminExtendBetaProgram',
    [7, 1798675199999],
    'PATCH',
    `${base}/programs/7`,
    { ends_at: 1798675199999 },
  ],
  ['adminEndBetaProgram', [7], 'POST', `${base}/programs/7/end`, undefined],
  [
    'adminArchiveBetaProgram',
    [7],
    'POST',
    `${base}/programs/7/archive`,
    undefined,
  ],
  [
    'adminRestoreBetaProgram',
    [7],
    'POST',
    `${base}/programs/7/restore`,
    undefined,
  ],
  ['adminListBetaLinks', [7], 'GET', `${base}/programs/7/links`, undefined],
  [
    'adminCreateBetaLink',
    [7, { max_claims: 5, allowed_email: 'a@b.c' }],
    'POST',
    `${base}/programs/7/links`,
    { max_claims: 5, allowed_email: 'a@b.c' },
  ],
  ['adminRevokeBetaLink', [11], 'POST', `${base}/links/11/revoke`, undefined],
  ['adminListBetaMembers', [7], 'GET', `${base}/programs/7/members`, undefined],
  [
    'adminRemoveBetaMember',
    [21],
    'POST',
    `${base}/members/21/remove`,
    undefined,
  ],
]

describe('ApiService admin beta', () => {
  it.each(calls)('%s', async (method, args, verb, url, body) => {
    const service = new ApiService('http://localhost:8090')
    service.setAccessToken('access-token')
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({ success: true }),
    })
    ;(global.fetch as jest.Mock) = fetchMock

    const fn = (
      service as unknown as Record<
        string,
        (...a: unknown[]) => Promise<unknown>
      >
    )[method]
    await fn.apply(service, args)

    const [calledUrl, init] = fetchMock.mock.calls[0]
    expect(calledUrl).toBe(url)
    expect(init.method ?? 'GET').toBe(verb)
    expect(init.headers.Authorization).toBe('Bearer access-token')
    expect(init.body === undefined ? undefined : JSON.parse(init.body)).toEqual(
      body
    )
  })
})
