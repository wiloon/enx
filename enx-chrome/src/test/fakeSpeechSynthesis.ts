class FakeSpeechSynthesisUtterance {
  text: string
  lang = ''
  voice: SpeechSynthesisVoice | null = null

  constructor(text: string) {
    this.text = text
  }
}

export function installFakeSpeechSynthesis(
  voices: SpeechSynthesisVoice[] = [
    { name: 'US', lang: 'en-US' } as SpeechSynthesisVoice,
  ]
) {
  const speakMock = jest.fn()
  const cancelMock = jest.fn()
  Object.defineProperty(window, 'speechSynthesis', {
    value: {
      speak: speakMock,
      cancel: cancelMock,
      getVoices: () => voices,
    },
    configurable: true,
  })
  globalThis.SpeechSynthesisUtterance =
    FakeSpeechSynthesisUtterance as unknown as typeof SpeechSynthesisUtterance
  return { speakMock, cancelMock }
}
