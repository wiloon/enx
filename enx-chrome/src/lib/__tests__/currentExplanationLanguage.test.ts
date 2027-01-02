// The content script's side of the tab's current explanation language
// (ADR-147): it answers the side panel and announces every set.

import { sentenceTranslationMessage } from '@/content/openSentencePanelMessages'
import {
  createVisitLanguage,
  currentLanguageReply,
  setCurrentLanguageReply,
  showsThisPageOnlyNote,
} from '@/lib/explanationLanguage'

describe('createVisitLanguage onChange', () => {
  it('announces each accepted set, and nothing for an unknown language', () => {
    const heard: (string | undefined)[] = []
    const visit = createVisitLanguage(language => heard.push(language))
    visit.set('zh-Hans')
    visit.set('fr')
    visit.set('en')
    expect(heard).toEqual(['zh-Hans', 'en'])
    expect(visit.get()).toBe('en')
  })
})

describe('current language replies', () => {
  it('answers get with the language, absent after a reload', () => {
    const visit = createVisitLanguage()
    expect(currentLanguageReply(visit)).toEqual({ switchEnabled: true })
    visit.set('zh-Hans')
    expect(currentLanguageReply(visit)).toEqual({ explanationLanguage: 'zh-Hans', switchEnabled: true })
  })

  it('applies set so the next sentence message carries it', () => {
    const heard: (string | undefined)[] = []
    const visit = createVisitLanguage(language => heard.push(language))
    const reply = setCurrentLanguageReply({ explanationLanguage: 'en' }, visit)
    expect(reply).toEqual({ success: true })
    expect(visit.get()).toBe('en')
    expect(heard).toEqual(['en'])
    expect(sentenceTranslationMessage('Hi.', {}, visit.get())).toMatchObject({
      explanationLanguage: 'en',
    })
  })
})

describe('showsThisPageOnlyNote', () => {
  it.each([
    ['en', 'zh-Hans', true],
    ['zh-Hans', 'zh-Hans', false],
    [undefined, 'zh-Hans', false],
    ['en', undefined, false],
  ] as const)('current %s, preference %s: %s', (current, preference, shown) => {
    expect(showsThisPageOnlyNote(current, preference)).toBe(shown)
  })
})
