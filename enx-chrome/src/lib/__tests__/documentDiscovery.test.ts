import { createRequire } from 'node:module'
import { deferred } from '@/test/deferred'
import {
  DOCUMENT_DISCOVERY_MARKER,
  discoverSelectedDocument,
  domDiscoveryBrowser,
  readDocumentDiscoveryMarker,
  type DiscoveredFrame,
} from '@/lib/documentDiscovery'
import type { FrameSelection } from '@/lib/siteAdapters'

const load = createRequire(
  require.resolve('jest-environment-jsdom/package.json')
)
const { JSDOM } = load('jsdom') as new (
  html: string,
  options: { url: string }
) => { window: { document: Document } }

const PARENT = 'https://mail.163.com/js6/main.jsp'
const CHILD = 'https://mail.163.com/js6/read/readhtml3.jsp'

function mailDocument(url = CHILD): Document {
  return new JSDOM('<!DOCTYPE html><html><body></body></html>', { url }).window
    .document
}

function mountedFrame(document = mailDocument()) {
  const parent = new JSDOM(
    '<!DOCTYPE html><div id="wrap"><iframe id="frameBody"></iframe></div>',
    { url: PARENT }
  )
  const iframe = parent.window.document.getElementById(
    'frameBody'
  ) as HTMLIFrameElement
  let current: Document | null = document
  Object.defineProperty(iframe, 'contentDocument', {
    configurable: true,
    get: () => current,
  })
  const selected: FrameSelection = { iframe, document }
  const state = {
    eligible: true,
    selection: selected as FrameSelection | null,
  }
  return {
    iframe,
    document,
    selected,
    wrap: parent.window.document.getElementById('wrap') as HTMLElement,
    state,
    setDocument: (next: Document | null) => {
      current = next
    },
    discover: (probeFrames: () => Promise<readonly DiscoveredFrame[]>) =>
      discoverSelectedDocument(
        selected,
        () => ({ eligible: state.eligible, selection: state.selection }),
        domDiscoveryBrowser(probeFrames)
      ),
  }
}

function hit(
  document: Document,
  fields: Partial<DiscoveredFrame> &
    Pick<DiscoveredFrame, 'documentId' | 'frameId'>
): DiscoveredFrame {
  return {
    url: CHILD,
    token: document.documentElement.getAttribute(DOCUMENT_DISCOVERY_MARKER),
    ...fields,
  }
}

describe('discoverSelectedDocument', () => {
  it('leaves the newer discovery marker in place when an obsolete probe finishes', async () => {
    const frame = mountedFrame()
    const first = deferred<DiscoveredFrame[]>()
    const second = deferred<DiscoveredFrame[]>()
    const obsolete = frame.discover(() => first.promise)
    const obsoleteHit = hit(frame.document, { documentId: 'obsolete', frameId: 7 })
    const winner = frame.discover(() => second.promise)
    const winnerHit = hit(frame.document, { documentId: 'winner', frameId: 7 })
    first.resolve([obsoleteHit])
    await expect(obsolete).resolves.toEqual({ ok: false, reason: 'invalidated' })
    expect(frame.document.documentElement.getAttribute(DOCUMENT_DISCOVERY_MARKER)).toBe(winnerHit.token)
    second.resolve([winnerHit])
    await expect(winner).resolves.toMatchObject({ ok: true, documentId: 'winner' })
  })

  it('returns the one frame whose fresh token matches when two frames share a URL', async () => {
    const frame = mountedFrame()
    const seen: string[] = []
    const probe = jest.fn(async () => {
      seen.push(
        frame.document.documentElement.getAttribute(
          DOCUMENT_DISCOVERY_MARKER
        ) ?? ''
      )
      return [
        hit(frame.document, {
          documentId: 'other-message',
          frameId: 4,
          token: null,
        }),
        hit(frame.document, { documentId: 'mail-body', frameId: 7 }),
      ]
    })

    const first = await frame.discover(probe)
    const second = await frame.discover(probe)

    expect(first).toEqual({ ok: true, documentId: 'mail-body', frameId: 7 })
    expect(second).toEqual({ ok: true, documentId: 'mail-body', frameId: 7 })
    expect(seen[0]).toEqual(expect.any(String))
    expect(seen[0]?.length).toBeGreaterThan(0)
    expect(seen[1]).not.toBe(seen[0])
    expect(
      frame.document.documentElement.getAttribute(DOCUMENT_DISCOVERY_MARKER)
    ).toBeNull()
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled()
  })

  it.each([
    ['no frame has the token', () => null, 'no-match'],
    ['two frames have the token', (token: string | null) => token, 'ambiguous'],
  ] as const)(
    'fails with %s and removes the marker',
    async (_name, otherToken, reason) => {
      const frame = mountedFrame()
      const result = await frame.discover(async () => {
        const token = frame.document.documentElement.getAttribute(
          DOCUMENT_DISCOVERY_MARKER
        )
        return [
          hit(frame.document, {
            documentId: 'mail-body',
            frameId: 7,
            token: otherToken(token),
          }),
          hit(frame.document, {
            documentId: 'other-message',
            frameId: 4,
            token: otherToken(token),
          }),
        ]
      })

      expect(result).toEqual({ ok: false, reason })
      expect(
        frame.document.documentElement.getAttribute(DOCUMENT_DISCOVERY_MARKER)
      ).toBeNull()
    }
  )

  it.each([
    [
      'navigates',
      (frame: ReturnType<typeof mountedFrame>) => {
        frame.setDocument(mailDocument())
      },
    ],
    [
      'is replaced',
      (frame: ReturnType<typeof mountedFrame>) => {
        frame.iframe.replaceWith(
          frame.iframe.ownerDocument.createElement('iframe')
        )
      },
    ],
    [
      'is hidden',
      (frame: ReturnType<typeof mountedFrame>) => {
        frame.iframe.hidden = true
      },
    ],
    [
      'is hidden by an ancestor',
      (frame: ReturnType<typeof mountedFrame>) => {
        frame.wrap.hidden = true
      },
    ],
    [
      'is hidden by an ancestor style',
      (frame: ReturnType<typeof mountedFrame>) => {
        frame.wrap.style.display = 'none'
      },
    ],
    [
      'is deselected',
      (frame: ReturnType<typeof mountedFrame>) => {
        frame.state.selection = null
      },
    ],
    [
      'is no longer eligible',
      (frame: ReturnType<typeof mountedFrame>) => {
        frame.state.eligible = false
      },
    ],
  ])(
    'returns nothing when the selected iframe %s during discovery',
    async (_name, change) => {
      const frame = mountedFrame()
      const result = await frame.discover(async () => {
        change(frame)
        return [hit(frame.document, { documentId: 'mail-body', frameId: 7 })]
      })

      expect(result).toEqual({ ok: false, reason: 'invalidated' })
      expect(frame.document.documentElement.isConnected).toBe(true)
      expect(
        frame.document.documentElement.getAttribute(DOCUMENT_DISCOVERY_MARKER)
      ).toBeNull()
    }
  )

  it('removes the marker when the probe is rejected', async () => {
    const frame = mountedFrame()
    let seen = ''
    const result = await frame.discover(async () => {
      seen =
        frame.document.documentElement.getAttribute(
          DOCUMENT_DISCOVERY_MARKER
        ) ?? ''
      throw new Error('Cannot access contents of url')
    })

    expect(result).toEqual({ ok: false, reason: 'probe-rejected' })
    expect(seen.length).toBeGreaterThan(0)
    expect(
      frame.document.documentElement.getAttribute(DOCUMENT_DISCOVERY_MARKER)
    ).toBeNull()
  })

  it.each([
    ['about:blank', 'about:blank'],
    ['another origin', 'https://evil.example/read'],
  ])('does not probe a %s document', async (_name, url) => {
    const document =
      url === 'about:blank'
        ? new JSDOM('<!DOCTYPE html><html><body></body></html>').window.document
        : mailDocument(url)
    const frame = mountedFrame(document)
    const probe = jest.fn(async () => [])

    expect(await frame.discover(probe)).toEqual({
      ok: false,
      reason: 'ineligible',
    })
    expect(probe).not.toHaveBeenCalled()
    expect(
      document.documentElement.getAttribute(DOCUMENT_DISCOVERY_MARKER)
    ).toBeNull()
  })
})

it('reads the discovery marker and the frame URL and nothing else', () => {
  document.documentElement.setAttribute(DOCUMENT_DISCOVERY_MARKER, 'token-1')
  expect(readDocumentDiscoveryMarker(DOCUMENT_DISCOVERY_MARKER)).toEqual({
    token: 'token-1',
    url: location.href,
  })
  document.documentElement.removeAttribute(DOCUMENT_DISCOVERY_MARKER)
})
