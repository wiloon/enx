import { formatPhonetic } from './phonetic'
import { cardHasSpeaker } from './speaker'
import type { WordCardData } from './panelHistory'

// Each caller supplies a single history scope. Keep the flat history intact.
export function groupWordCards<T extends WordCardData>(cards: T[]): T[][] {
  const groups: T[][] = []
  const words = new Map<string, T[]>()
  for (const card of cards) {
    const group =
      card.dictionaryStatus === 'none' ? undefined : words.get(card.key)
    if (group) {
      group.push(card)
    } else {
      const next = [card]
      groups.push(next)
      if (card.dictionaryStatus !== 'none') words.set(card.key, next)
    }
  }
  return groups
}

export function wordHeading(cards: WordCardData[]) {
  const english = cards.find(
    card =>
      card.explanationLanguage === 'en' && card.dictionaryStatus !== 'none'
  )
  const chinese = cards.find(card => card !== english)
  const phonetic =
    [
      english?.pronunciationUS && `US ${english.pronunciationUS}`,
      english?.pronunciationUK && `UK ${english.pronunciationUK}`,
    ]
      .filter(Boolean)
      .join(' · ') || formatPhonetic(chinese?.pronunciation)
  const counts = cards.flatMap(card =>
    card.loadCount === undefined ? [] : [card.loadCount]
  )
  return {
    phonetic,
    hasSpeaker: cards.some(cardHasSpeaker),
    // Lookup counts are cumulative across languages. The highest recorded
    // value is the latest available count, independent of presentation order.
    loadCount: counts.length ? Math.max(...counts) : undefined,
    loading: cards.every(card => card.dictionaryStatus === 'loading'),
  }
}
