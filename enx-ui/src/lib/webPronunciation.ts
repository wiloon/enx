import type { ApiResponse } from '@/types'
import {
  playPronunciation,
  type PronunciationOptions,
  type PronunciationRecording,
} from './pronunciation'

export interface PronunciationCreditText {
  text: string
  links?: string[]
}

export interface PronunciationCredit {
  display: PronunciationCreditText
  creator: PronunciationCreditText
  source: PronunciationCreditText
  notices?: Record<string, PronunciationCreditText>
}

export interface WebPronunciationRecording extends PronunciationRecording {
  credit: PronunciationCredit
}

export interface WebPronunciationApi {
  pronunciationRecording(
    word: string,
    signal?: AbortSignal
  ): Promise<ApiResponse<unknown>>
}

export interface WebPronunciationDeps {
  api: WebPronunciationApi
  play?: typeof playPronunciation
  audio?: PronunciationOptions['audio']
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isHttpUrl(value: unknown, httpsOnly = false): value is string {
  if (typeof value !== 'string' || !value.trim()) return false
  try {
    const parsed = new URL(value)
    return httpsOnly
      ? parsed.protocol === 'https:'
      : parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

function parseCreditText(value: unknown): PronunciationCreditText | null {
  if (!isRecord(value) || typeof value.text !== 'string') return null
  if (value.links !== undefined && !Array.isArray(value.links)) return null
  const links = value.links?.filter((link): link is string => isHttpUrl(link))
  return links && links.length > 0
    ? { text: value.text, links }
    : { text: value.text }
}

function parseCredit(value: unknown): PronunciationCredit | null {
  if (!isRecord(value)) return null
  const display = parseCreditText(value.display)
  const creator = parseCreditText(value.creator)
  const source = parseCreditText(value.source)
  if (!display || !creator || !source) return null
  if (value.notices !== undefined && !isRecord(value.notices)) return null
  let notices: Record<string, PronunciationCreditText> | undefined
  if (value.notices) {
    const parsed: Record<string, PronunciationCreditText> = {}
    for (const [key, entry] of Object.entries(value.notices)) {
      const notice = parseCreditText(entry)
      if (!notice) return null
      parsed[key] = notice
    }
    if (Object.keys(parsed).length > 0) notices = parsed
  }
  return notices
    ? { display, creator, source, notices }
    : { display, creator, source }
}

function isWebPronunciationRecording(
  recording: PronunciationRecording
): recording is WebPronunciationRecording {
  return (
    'credit' in recording &&
    isRecord((recording as WebPronunciationRecording).credit)
  )
}

export function pronunciationSourceLabel(source: string): string {
  return source === 'wikimedia-commons' ? 'Wikimedia Commons' : source
}

export function parsePronunciationRecording(
  data: unknown
): WebPronunciationRecording | null {
  if (!isRecord(data) || data.status !== 'available') return null
  const rec = data.recording
  if (!isRecord(rec)) return null
  if (
    typeof rec.id !== 'number' ||
    !Number.isSafeInteger(rec.id) ||
    rec.id <= 0
  ) {
    return null
  }
  if (!isHttpUrl(rec.url, true)) return null
  if (typeof rec.source !== 'string' || !rec.source.trim()) return null
  if (!isHttpUrl(rec.sourceUrl)) return null
  if (typeof rec.author !== 'string') return null
  if (typeof rec.license !== 'string' || !rec.license.trim()) return null
  if (!isHttpUrl(rec.licenseUrl)) return null
  const credit = parseCredit(rec.credit)
  if (!credit) return null
  const authorUrl = isHttpUrl(rec.authorUrl) ? rec.authorUrl : undefined
  return {
    id: String(rec.id),
    url: rec.url,
    source: rec.source,
    sourceUrl: rec.sourceUrl,
    author: rec.author,
    ...(authorUrl ? { authorUrl } : {}),
    license: rec.license,
    licenseUrl: rec.licenseUrl,
    credit,
  }
}

export function createWebPronunciationResolver(
  api: WebPronunciationApi
): PronunciationOptions['resolve'] {
  return async (word, _evidence, signal) => {
    const response = await api.pronunciationRecording(word, signal)
    if (signal.aborted || !response.success) return null
    return parsePronunciationRecording(response.data)
  }
}

export function playWebPronunciation(
  word: string,
  deps: WebPronunciationDeps,
  onRecording?: (recording: WebPronunciationRecording) => void
): void {
  const resolve = createWebPronunciationResolver(deps.api)
  const play = deps.play ?? playPronunciation
  play(word, {
    resolve,
    ...(deps.audio ? { audio: deps.audio } : {}),
    onRecording: onRecording
      ? (recording) => {
          if (isWebPronunciationRecording(recording)) {
            onRecording(recording)
          }
        }
      : undefined,
  })
}
