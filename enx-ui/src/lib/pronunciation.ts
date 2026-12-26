// A copy of enx-chrome/src/lib/pronunciation.ts, so a word sounds the same in
// the extension and on the web. enx-ui's image builds from enx-ui/ alone, so it
// can't import the extension's file; change both together.

//
// Existing callers use browser speech synthesis; recording-enabled callers
// supply a resolver for the clicked form.

const langMatches = (pattern: RegExp) => (voice: SpeechSynthesisVoice) =>
  pattern.test(voice.lang.replace('_', '-'))

export function pickEnglishVoice(
  voices: readonly SpeechSynthesisVoice[]
): SpeechSynthesisVoice | undefined {
  return (
    voices.find(langMatches(/^en-US$/i)) ??
    voices.find(langMatches(/^en(-|$)/i))
  )
}

export interface PronunciationEvidence {
  ipa?: string
  accent?: string
  pronunciation?: string
  partOfSpeech?: string
}

export interface PronunciationRecording {
  id: string
  // Resolver supplies a vetted HTTPS media URL.
  url: string
  source: string
  sourceUrl: string
  author: string
  authorUrl?: string
  license: string
  licenseUrl: string
}

export interface RecordingPlayback {
  started: Promise<void>
  // Idempotently stop active playback and prevent any pending start.
  cancel(): void
}

export interface PronunciationOptions {
  evidence?: PronunciationEvidence
  resolve: (
    word: string,
    evidence: PronunciationEvidence | undefined,
    signal: AbortSignal
  ) => Promise<PronunciationRecording | null>
  audio?: (url: string) => RecordingPlayback
  onRecording?: (recording: PronunciationRecording) => void
}

function browserAudio(url: string): RecordingPlayback {
  const audio = new Audio(url)
  let cancelled = false
  return {
    started: audio.play(),
    cancel() {
      if (cancelled) return
      cancelled = true
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
    },
  }
}

let cancelRecording: (() => void) | undefined

export function stopPronunciation(): void {
  cancelRecording?.()
  cancelRecording = undefined
  // Interrupt speech even if the next request cannot synthesize or will play audio.
  if (typeof window !== 'undefined' && window.speechSynthesis) {
    window.speechSynthesis.cancel()
  }
}

export function playPronunciation(
  word: string,
  options?: PronunciationOptions
): void {
  if (!word) return

  stopPronunciation()
  if (!options) {
    speakPronunciation(word)
    return
  }

  const controller = new AbortController()
  let playback: RecordingPlayback | undefined
  const cancel = () => {
    if (controller.signal.aborted) return
    clearTimeout(deadline)
    controller.abort()
    playback?.cancel()
  }
  const fallback = () => {
    if (controller.signal.aborted) return
    cancel()
    speakPronunciation(word)
  }
  const deadline = setTimeout(fallback, 1500)
  cancelRecording = cancel

  async function startRecording(options: PronunciationOptions) {
    let recording: PronunciationRecording | null
    try {
      recording = await options.resolve(
        word,
        options.evidence,
        controller.signal
      )
      if (controller.signal.aborted) return
      if (!recording) {
        fallback()
        return
      }
      playback = (options.audio ?? browserAudio)(recording.url)
      await playback.started
    } catch {
      fallback()
      return
    }
    if (controller.signal.aborted) return
    clearTimeout(deadline)
    options.onRecording?.(recording)
  }

  void startRecording(options)
}

function speakPronunciation(word: string): void {
  if (
    typeof window === 'undefined' ||
    !window.speechSynthesis ||
    typeof SpeechSynthesisUtterance === 'undefined'
  )
    return
  const synth = window.speechSynthesis

  // Voices can load after the first call ('voiceschanged'), so read the list
  // every time. While it is still empty, let the browser pick from the lang.
  const voices = synth.getVoices()
  const voice = pickEnglishVoice(voices)
  if (voices.length > 0 && !voice) return

  const utterance = new SpeechSynthesisUtterance(word)
  utterance.lang = 'en-US'
  if (voice) utterance.voice = voice

  synth.speak(utterance)
}
