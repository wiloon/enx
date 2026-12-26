export const fullApiRecording = {
  id: 20,
  url: 'https://upload.wikimedia.org/wikipedia/commons/example.ogg',
  source: 'wikimedia-commons',
  sourceUrl: 'https://commons.wikimedia.org/wiki/File:example.ogg',
  author: 'Reader',
  license: 'CC-BY-4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
  credit: {
    display: {
      text: 'Credit as Reader',
      links: ['https://example.org/credit'],
    },
    creator: {
      text: 'Reader',
      links: ['https://example.org/reader'],
    },
    source: {
      text: 'Original archive',
      links: ['https://example.org/archive'],
    },
    notices: {
      Permission: {
        text: 'Retain this notice',
        links: ['https://example.org/notice'],
      },
    },
  },
}

export const cc0ApiRecording = {
  id: 21,
  url: 'https://upload.wikimedia.org/wikipedia/commons/cc0.ogg',
  source: 'wikimedia-commons',
  sourceUrl: 'https://commons.wikimedia.org/wiki/File:cc0.ogg',
  author: '',
  license: 'CC0-1.0',
  licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
  credit: {
    display: { text: '' },
    creator: { text: '' },
    source: { text: '' },
  },
}

export function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

export function installSpeechMock() {
  const speak = jest.fn()
  const cancel = jest.fn()
  Object.defineProperty(window, 'speechSynthesis', {
    configurable: true,
    value: {
      speak,
      cancel,
      getVoices: () => [] as SpeechSynthesisVoice[],
    },
  })
  class FakeUtterance {
    lang = ''
    voice: SpeechSynthesisVoice | null = null
    constructor(public text: string) {}
  }
  Object.defineProperty(globalThis, 'SpeechSynthesisUtterance', {
    configurable: true,
    value: FakeUtterance,
  })
  return { speak, cancel }
}
