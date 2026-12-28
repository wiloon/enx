import {
  BUILD_ASSET_PATTERN,
  createChromeEventFilter,
} from '../chromeEventFilter'

const OWN_ID = 'abcdefghijklmnopabcdefghijklmnop'
const OWN = `chrome-extension://${OWN_ID}`
const SECRET = 'enx-secret-phrase'

const { sanitizeEvent, beforeBreadcrumb } = createChromeEventFilter({
  extensionId: OWN_ID,
  assetPattern: BUILD_ASSET_PATTERN,
})

function eventWithFrames(...filenames: string[]) {
  return {
    exception: {
      values: [
        {
          type: 'Error',
          value: 'boom',
          stacktrace: {
            frames: filenames.map(filename => ({ filename, lineno: 1 })),
          },
        },
      ],
    },
  }
}

function framesOf(event: unknown): { filename?: string }[] {
  return (
    event as {
      exception: { values: { stacktrace: { frames: { filename?: string }[] } }[] }
    }
  ).exception.values[0].stacktrace.frames
}

describe('sanitizeEvent', () => {
  it('removes the message and keeps only the user id', () => {
    const out = sanitizeEvent({
      message: `${SECRET} failed`,
      user: { id: 'u1', email: 'a@b.c', ip_address: '1.2.3.4' },
    }) as { message: string; user: unknown }
    expect(out.message).toBe('error message removed')
    expect(out.user).toEqual({ id: 'u1' })
    expect(JSON.stringify(out)).not.toContain(SECRET)
  })

  it('drops an own-extension filename that is not a known build asset', () => {
    const event = eventWithFrames(
      `${OWN}/${SECRET}.js`,
      `${OWN}/assets/${SECRET}.html?x=1`,
      `${OWN}/${SECRET}/popup-1.js#frag`,
      `${OWN}/assets/popup-1.js/${SECRET}`,
      `${OWN}/assets/${SECRET}.js`,
      `${OWN}/assets/${SECRET}-Ab1_x9Zq.js`
    )
    const out = sanitizeEvent(event)
    expect(framesOf(out).map(frame => frame.filename)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ])
    expect(JSON.stringify(out)).not.toContain(SECRET)
  })

  it('keeps a known build asset without its query and fragment', () => {
    const out = sanitizeEvent(
      eventWithFrames(
        `${OWN}/assets/Ab1_x9Zq.js?v=${SECRET}#${SECRET}`,
        `${OWN}/assets/bootstrap.ts-loader-C4KQ992-.js?v=${SECRET}#${SECRET}`
      )
    )
    expect(framesOf(out).map(frame => frame.filename)).toEqual([
      `${OWN}/assets/Ab1_x9Zq.js`,
      `${OWN}/assets/bootstrap.ts-loader-C4KQ992-.js`,
    ])
    expect(JSON.stringify(out)).not.toContain(SECRET)
  })

  it('reduces a host-page frame URL to origin and redacted path', () => {
    const out = sanitizeEvent(
      eventWithFrames(
        'https://example.com/read/me@x.org/123e4567-e89b-12d3-a456-426614174000/a.js?q=1#frag'
      )
    )
    expect(framesOf(out)[0].filename).toBe(
      'https://example.com/read/:redacted/:redacted/a.js'
    )
  })

  it('drops a host frame that is not an http(s) page', () => {
    expect(
      framesOf(sanitizeEvent(eventWithFrames('file:///home/me/x.js')))[0]
        .filename
    ).toBeUndefined()
  })
})

describe('beforeBreadcrumb', () => {
  it('drops every breadcrumb', () => {
    expect(beforeBreadcrumb()).toBeNull()
  })
})
