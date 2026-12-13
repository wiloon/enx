// How the signed-in account is shown in the account menu and on /account
// (#211).

import type { BetaMembership, MeWithBeta } from '@/types/meBeta'

const firstChar = (word: string) => Array.from(word)[0] ?? ''

// What the avatar shows without a picture: the first letters of the first and
// last words of the name, or the email's first letter when there is no name.
export function initialsOf(name: string, email: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return firstChar(email.trim()).toUpperCase()
  const first = firstChar(words[0])
  const last = words.length > 1 ? firstChar(words[words.length - 1]) : ''
  return (first + last).toUpperCase()
}

// What the profile shows for beta (ADR-123 Decision 7): "tester" while any
// membership is active, "participant" once every one has ended, null when
// the user never joined. An older API without `betaMemberships` falls back to
// the active program names and never yields "participant".
export function betaStanding(
  me: Pick<MeWithBeta, 'betaPrograms' | 'betaMemberships'>
): 'tester' | 'participant' | null {
  if (!me.betaMemberships) return me.betaPrograms.length > 0 ? 'tester' : null
  if (me.betaMemberships.length === 0) return null
  return me.betaMemberships.some((m) => m.endedAt === null)
    ? 'tester'
    : 'participant'
}

// The status half of a Beta history row: "Ongoing, ends <date>", "Ongoing",
// or "Ended <date> (program ended | removed)".
export function betaStatusLabel(m: BetaMembership): string {
  if (m.endedAt === null) {
    const ends = m.programEndsAt ? joinDateLabel(m.programEndsAt) : null
    return ends ? `Ongoing, ends ${ends}` : 'Ongoing'
  }
  const on = joinDateLabel(m.endedAt)
  const reason = m.endReason === 'removed' ? 'removed' : 'program ended'
  return on ? `Ended ${on} (${reason})` : `Ended (${reason})`
}

// "March 4, 2026" for the account's join date, or null when the API sent
// none it can read.
export function joinDateLabel(createdAt: string): string | null {
  if (!createdAt) return null
  const date = new Date(createdAt)
  if (Number.isNaN(date.getTime())) return null
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })
}
