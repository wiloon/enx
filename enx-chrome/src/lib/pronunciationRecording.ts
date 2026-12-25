import type { PronunciationRecording } from './pronunciation'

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

export interface ResolvedPronunciationRecording extends PronunciationRecording {
  credit: PronunciationCredit
}

export type PronunciationRecordingReply =
  | { status: 'available'; recording: ResolvedPronunciationRecording }
  | { status: 'missing' }
  | { status: 'unavailable' }
  | { status: 'aborted' }

export function isVettedWikimediaAudioUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return false
  }
  return (
    parsed.protocol === 'https:' &&
    parsed.hostname === 'upload.wikimedia.org' &&
    !parsed.username &&
    !parsed.password &&
    !parsed.port &&
    parsed.pathname.length > 1
  )
}

export function isSafeHttpUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return false
  }
  return parsed.protocol === 'https:' || parsed.protocol === 'http:'
}

function parseCreditText(raw: unknown): PronunciationCreditText {
  if (!raw || typeof raw !== 'object') return { text: '' }
  const record = raw as Record<string, unknown>
  const text = typeof record.text === 'string' ? record.text : ''
  const links = Array.isArray(record.links)
    ? record.links.filter(isSafeHttpUrl)
    : []
  return links.length > 0 ? { text, links } : { text }
}

function parseCredit(raw: unknown): PronunciationCredit {
  if (!raw || typeof raw !== 'object') {
    return {
      display: { text: '' },
      creator: { text: '' },
      source: { text: '' },
    }
  }
  const record = raw as Record<string, unknown>
  let notices: Record<string, PronunciationCreditText> | undefined
  if (record.notices && typeof record.notices === 'object' && !Array.isArray(record.notices)) {
    const parsedNotices: Record<string, PronunciationCreditText> = {}
    for (const [key, value] of Object.entries(
      record.notices as Record<string, unknown>
    )) {
      const parsed = parseCreditText(value)
      if (parsed.text || (parsed.links && parsed.links.length > 0)) {
        parsedNotices[key] = parsed
      }
    }
    if (Object.keys(parsedNotices).length > 0) {
      notices = parsedNotices
    }
  }
  return {
    display: parseCreditText(record.display),
    creator: parseCreditText(record.creator),
    source: parseCreditText(record.source),
    ...(notices ? { notices } : {}),
  }
}

export function parsePronunciationResponse(
  body: unknown
): PronunciationRecordingReply {
  if (!body || typeof body !== 'object') return { status: 'unavailable' }
  const data = body as Record<string, unknown>
  if (data.status === 'missing') return { status: 'missing' }
  if (data.status !== 'available' || !data.recording || typeof data.recording !== 'object') {
    return { status: 'unavailable' }
  }
  const rec = data.recording as Record<string, unknown>
  const id =
    typeof rec.id === 'number' && Number.isFinite(rec.id)
      ? String(rec.id)
      : typeof rec.id === 'string' && rec.id.trim()
        ? rec.id.trim()
        : ''
  if (
    !id ||
    !isVettedWikimediaAudioUrl(rec.url) ||
    typeof rec.source !== 'string' ||
    !rec.source ||
    !isSafeHttpUrl(rec.sourceUrl) ||
    typeof rec.license !== 'string' ||
    !rec.license ||
    !isSafeHttpUrl(rec.licenseUrl)
  ) {
    return { status: 'unavailable' }
  }

  const recording: ResolvedPronunciationRecording = {
    id,
    url: rec.url,
    source: rec.source,
    sourceUrl: rec.sourceUrl,
    author: typeof rec.author === 'string' ? rec.author : '',
    ...(isSafeHttpUrl(rec.authorUrl) ? { authorUrl: rec.authorUrl } : {}),
    license: rec.license,
    licenseUrl: rec.licenseUrl,
    credit: parseCredit(rec.credit),
  }
  return { status: 'available', recording }
}
