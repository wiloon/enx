// The content script's side of the tab's current explanation language
// (ADR-147): it answers the side panel and announces every set.

import { sentenceTranslationMessage } from '@/content/openSentencePanelMessages'
import {
  answerCurrentLanguageRequest,
  createVisitLanguage,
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

describe('answerCurrentLanguageRequest', () => {
  it('answers get with the language, absent after a reload', () => {
    const visit = createVisitLanguage()
    expect(
      answerCurrentLanguageRequest(
        { action: 'getCurrentExplanationLanguage' },
        visit
      )
    ).toEqual({ switchEnabled: true })
    visit.set('zh-Hans')
    expect(
      answerCurrentLanguageRequest(
        { action: 'getCurrentExplanationLanguage' },
        visit
      )
    ).toEqual({ explanationLanguage: 'zh-Hans', switchEnabled: true })
  })

  it('applies set so the next sentence message carries it', () => {
    const heard: (string | undefined)[] = []
    const visit = createVisitLanguage(language => heard.push(language))
    const reply = answerCurrentLanguageRequest(
      { action: 'setCurrentExplanationLanguage', explanationLanguage: 'en' },
      visit
    )
    expect(reply).toEqual({ success: true })
    expect(visit.get()).toBe('en')
    expect(heard).toEqual(['en'])
    expect(sentenceTranslationMessage('Hi.', {}, visit.get())).toMatchObject({
      explanationLanguage: 'en',
    })
  })

  it('leaves other messages alone', () => {
    expect(
      answerCurrentLanguageRequest({ action: 'enxStop' }, createVisitLanguage())
    ).toBeUndefined()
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
