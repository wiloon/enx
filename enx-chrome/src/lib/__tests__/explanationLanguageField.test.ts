// ADR-146 Decision 3: every page-originated openSentencePanel message (popover,
// drag-select, hover button, phrase) carries the page's explanation language,
// and none when the page has no switch.

import {
  createVisitLanguage,
  explanationLanguageField,
} from '@/lib/explanationLanguage'

describe('explanationLanguageField', () => {
  it('carries the visit language once the page has one', () => {
    const visit = createVisitLanguage()
    visit.set('zh-Hans')
    expect({ type: 'openSentencePanel', ...explanationLanguageField(visit.get()) })
      .toEqual({ type: 'openSentencePanel', explanationLanguage: 'zh-Hans' })
  })

  it('leaves the key out when the page has no language', () => {
    const message = {
      type: 'openSentencePanel',
      ...explanationLanguageField(createVisitLanguage().get()),
    }
    expect('explanationLanguage' in message).toBe(false)
  })
})
