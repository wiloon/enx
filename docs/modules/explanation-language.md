# Explanation language: current behaviour

How the language of word and sentence explanations is chosen, inferred, stored and used across enx-api, enx-chrome and enx-ui, as the code on `main` does it today. This is a **module doc** ([what goes in one](../agents/domain.md#module-docs)) for a cross-cutting dimension: it says what the code does, not why or how it got here. It owns the cross-cutting rules; the capability docs link here instead of restating them. The definition is [ADR-129](../architecture/adr-129-explanation-language-preference.md) and the glossary entry 解释语言 in `GLOSSARY.md`; the reasons and the history are in the ADRs listed in the rules table. The code is the final authority; where this doc and the code disagree, the doc is the bug. A PR that changes a rule described here updates this doc in the same PR.

The explanation language is **not** the UI language: that is the site's `/zh` choice under [ADR-096](../architecture/adr-096-ui-language.md), set from a different control and read by different code. What a surface shows in English (for example the Wiktionary entry layout) belongs to that surface's doc.

## 1. What it does for the user

- A signed-in user has one **explanation language**, `en` or `zh-Hans`, stored on the server. Definitions, in-context explanations and sentence translations come in that language. With `en` the user gets English explanations of English words and never sees Chinese.
- The first time the server needs it for a user with no saved value, it infers one from the browser's language and saves it. After that only the saved value is used, in every browser and on every device.
- The user can change the saved value in three places: the enx-ui settings dropdown, the extension's Options dropdown and the word popover's "Always explain in …" control.
- The word popover and Word Lookup (`/lookup`) have a `中 / EN` switch. It shows the word in the other language for the rest of the page visit and saves nothing.
- An anonymous reader (no account) has no preference. An anonymous lookup is answered in the language its own request names or infers, and the popover has no switch yet (see the rules table).
- Not every surface follows the current preference: side-panel cards keep the language they were looked up in, the extension's local dictionary cache holds both languages, and the review session sends no cards to a user whose preference is `en`.

## 2. Main flows

**Server: choosing the language for a request.** `preferences.Service.Get` loads the user's stored values. When there is no `explanationLanguage` row it reads the request's `Accept-Language` (put in the request context by `middleware.AcceptLanguage` on the `/api` group), infers a value from the first tag (`zh…` gives `zh-Hans`, any other tag `en`) and stores it with insert-if-absent, then reads the rows again so concurrent first requests agree. A missing, empty or malformed header infers nothing and stores nothing; that request is answered with the default `en`. Every server feature reads the language through `dictionary.ExplanationLanguages` (`ExplanationLanguage` in `enx-api/dictionary/adapters/adapters.go`), which returns the preference's effective value.

**Server: the request-level override.** `QUERY /api/dictionary/entries` (and its `POST …/query` fallback) and `POST /api/dictionary/ai-word` accept an optional `explanationLanguage` (`zh-Hans` or `en`). When present it is used for that request and the preference is neither read nor written; any other value is `400 invalid_value`. Nothing else accepts it: the in-context and sentence endpoints in `enx-api/aitranslate/handler.go`, the word list and the review session always follow the preference.

**Server: a language that cannot be read.** No reader treats a failed preference read as Chinese: the entries batch marks every word failed, `ai-word` answers `503 ai_unavailable`, the AI endpoints answer an internal error, the word list and the review session fail, and the legacy `GET /api/translate` refuses. `POST /api/me/word-lookups` is the exception: it still records the lookup and answers 200 without `explanationLanguage`. A lookup answered in `en` comes from Wiktionary, then the shared English AI table for a user who may use AI, and never from the Chinese `words` / ECDICT definition ([ADR-133](../architecture/adr-133-english-lookup.md)).

**Extension: a click on a word (signed in).** The content script asks the worker for `getOneWord`. With no visit language the worker uses its *assumed language* (from the cached preferences, then from every entries answer; `zh-Hans` until it has learned one), looks in the local dictionary cache under `(language, word)`, and otherwise asks the server, which answers in the preference. The answer's `ExplanationLanguage` updates the assumed language and the cache entry is stored under it. The counted lookup's answer carries the saved preference; when it differs from the definition shown, the shown one is re-read under the preference, except under a visit language.

**Extension: the `中 / EN` switch.** Choosing a language sets the page's *visit language* (content-script memory), re-reads the open word with `explanationLanguage` in the request, records no lookup and saves nothing. Later popovers on the same page open in the visit language, and their AI word fallback asks in it too. The visit language is not shared with other tabs or the worker and survives a learning-mode re-arm; a page reload returns to the preference. A re-read that arrives after a newer switch or for a replaced popover is dropped.

**Extension: saving.** The popover shows "Always explain in English / Chinese" only after a successful preference read and only when the saved preference differs from the language of the definition on screen; it is disabled while a save is in flight. The Options page has the same preference as a dropdown. Both write `PUT /api/me/preferences`, whose answer sets the worker's assumed language.

**Extension: the side panel.** A page lookup card is created with the language of the definition it was looked up in. Switching languages never rewrites an old card. A `中 / EN` re-read adds a card in the new language only when the panel already has a top-level card for that word (in either language), and switching back merges into the card of that language that already exists; re-reads count nothing. AI calls made from a card (in-context explanation, sentence card) follow the saved preference and the answer names its language, which the card stores.

**enx-ui: Word Lookup.** The first submit reads under the saved preference. After the first response the page shows the `中 / EN` switch; choosing a language re-reads the submitted word with `explanationLanguage` and later submits on the same visit use that language. The switch saves nothing and the page has no control to save it. A reload returns to the preference.

**enx-ui: Settings and Word List.** The Settings page has the dropdown that saves the preference; saving refreshes the word list. The word list endpoint follows the preference and names the language it answered in.

**Anonymous lookup.** `POST /api/anonymous/dictionary/entry` resolves the word for `NoUser` in the language of that request: an optional body `explanationLanguage` (`en` or `zh-Hans`; anything else is 400 `invalid_value`, before any count), else the one `ExplanationLanguageFromAcceptLanguage` infers from the request's own `Accept-Language`, else `en`. Nothing is stored and `preferences.Service` is not used. The answer names the language in `ExplanationLanguage`; in English it is the Wiktionary entry, and a miss is `not_found` with no AI call. The extension's popover does not show the switch for anonymous access and caches nothing for anonymous clicks. Today this differs from [ADR-129](../architecture/adr-129-explanation-language-preference.md) Decision 4 only in that the anonymous popover has no page-scoped switch yet.

## 3. Data and state

| What | Where | Notes |
| --- | --- | --- |
| The saved preference | server table behind `preferences.Store`, key `explanationLanguage` | Values `zh-Hans`, `en`. No row means unset and the effective value is `en`. A stored value outside the list reads as unset. Editable by every signed-in user. |
| The inferred value | the same row | Written once by insert-if-absent; indistinguishable from a chosen value afterwards. |
| Cached preferences | `chrome.storage.local`, `PREFERENCES_CACHE_KEY` | The Options page and the worker read it; the Options dropdown shows it read-only while the server is unreachable. |
| Assumed language | extension worker memory | `zh-Hans` until a preference or an entries answer says otherwise; reset on sign-out. |
| Visit language | content-script memory (`createVisitLanguage`) | Per page, not saved, not shared. |
| Local dictionary cache | IndexedDB `entries`, key `language:wordKey` | 5000 entries and 30 days per language; a `zh-Hans` entry may be up to 1 KB, an `en` one 16 KB. Both languages of a word coexist. Cleared on explicit sign-out. |
| Side-panel cards | session storage, `panelHistory` | A word card's identity includes its language (`en` cards use the key plus `\ten`; a card with no language is `zh-Hans`). Cards also record the language of their in-context and sentence text. |
| `/lookup` visit state | enx-ui memory (`createLookupFlow`) | The language chosen with the switch, for that page visit. |

The languages the clients understand are `zh-Hans` and `en`. A value the server returns that a client does not know selects nothing in its dropdown and is never rewritten.

## 4. Rules

| Rule | ADR | Code |
| --- | --- | --- |
| One server-side enum preference `explanationLanguage`, values `zh-Hans` and `en`, default `en` for everyone, editable by every signed-in user; `PUT null` clears it; a value outside the list is `400 invalid_value`; a stored value outside the list reads as unset | ADR-129 (Decision 1), ADR-044 | `ExplanationLanguage` registry entry in `enx-api/preferences/preferences.go`, `Update` in `enx-api/preferences/httpapi/handler.go` |
| A signed-in user with no saved value gets one inferred once from the first `Accept-Language` tag (`zh…` gives `zh-Hans`, any other tag `en`) and stored; a missing or malformed header stores nothing and that request is answered `en`; the write is insert-if-absent | ADR-129 (Decision 2) | `inferExplanationLanguage` in `enx-api/preferences/preferences.go`, `ExplanationLanguageFromAcceptLanguage` in `enx-api/preferences/acceptlanguage.go` |
| The header reaches the preference read through the request context of the `/api` group | ADR-129 (Decision 2) | `AcceptLanguage` in `enx-api/middleware/accept_language.go` |
| Entries and `ai-word` accept a request-level `explanationLanguage` that wins over the preference without reading or writing it; an unsupported value is `400 invalid_value` | ADR-129 (Decision 3), ADR-103 | `ParseExplanationLanguageOverride` in `enx-api/dictionary/httpapi/entries.go`, `Lookup` in `enx-api/dictionary/entries.go`, `AIWord` in `enx-api/translate/ai_word.go` |
| A preference that cannot be read is never answered in Chinese by default: readers fail the request, except `POST /api/me/word-lookups`, which records the lookup and omits `explanationLanguage` | ADR-133 | `Lookup` in `enx-api/dictionary/entries.go`, `explanationLanguage` in `enx-api/translate/ai_word.go`, `english` in `enx-api/aitranslate/handler.go`, `wantsChinese` in `enx-api/translate/service.go`, the word-lookup handler in `enx-api/handlers/word_lookup.go` |
| With `en`, word definitions come from Wiktionary, then the shared English AI table for a user who may use AI, and never from the Chinese definition | ADR-133 | `Resolve` in `enx-api/dictionary/resolve.go` calling `resolveEnglish` in `enx-api/dictionary/english.go` |
| The legacy `GET /api/translate` and `GET /api/word/:word` answer Chinese only and refuse a user whose preference is not `zh-Hans` | ADR-133 | `wantsChinese` in `enx-api/translate/service.go` |
| Anonymous lookup answers in the body's `explanationLanguage`, else the language inferred from its own `Accept-Language`, else `en`; nothing is stored | ADR-129 (Decision 4) | `language` in `enx-api/dictionary/httpapi/anonymous.go` |
| The popover's `中 / EN` switch is not offered for anonymous access (ADR-129 Decision 4 gives anonymous access the page-scoped switch) | ADR-129 (Decision 4) | `offersLanguageSwitch` in `enx-chrome/src/lib/wordPopoverCallbacks.ts` |
| The popover switch re-reads the open word in the chosen language, counts nothing, saves nothing and sets the page's visit language, which later popovers and the AI word fallback use | ADR-129 (Decision 3) | `rereadForExplanationLanguage` in `enx-chrome/src/lib/explanationLanguageReread.ts`, `createVisitLanguage` in `enx-chrome/src/lib/explanationLanguage.ts`, `explanationLanguageChanged` in `enx-chrome/src/lib/wordPopoverCallbacks.ts` |
| The popover's "Always explain in …" control appears only after a successful preference read, only when the saved preference differs from the language shown, and saves the language shown | ADR-129 (Decision 3) | `saveShownLanguageOffer` in `enx-chrome/src/lib/explanationLanguage.ts`, `SaveExplanationLanguage` in `enx-chrome/src/components/SaveExplanationLanguage.tsx` |
| The extension Options dropdown and the enx-ui Settings dropdown save the preference | ADR-129 (Decision 3) | `ExplanationLanguageSetting` in `enx-chrome/src/components/ExplanationLanguageSetting.tsx`, `saveLanguage` in `enx-ui/src/app/(default)/(app)/settings/page.tsx` |
| Word Lookup's `中 / EN` switch lasts for the page visit and saves nothing; the page has no "use this language from now on" control (ADR-129 Decision 3 puts one there) | ADR-129 (Decision 3), ADR-103 (Decision 1) | `createLookupFlow` in `enx-ui/src/lib/lookupFlow.ts`, `enx-ui/src/app/(default)/(app)/lookup/page.tsx` |
| A counted lookup's answer carries the saved preference; a shown definition in another language is re-read under it, except under a visit language | ADR-140 | `countedAnswerNeedsReread` in `enx-chrome/src/lib/explanationLanguage.ts`, `runDictionaryLookup` in `enx-chrome/src/lib/dictionaryLookup.ts` |
| In-context explanations and sentence cards follow the saved preference only (no override) and report the language they were written in; with `en` they are written in simple English | ADR-139 | `english` and `answeredIn` in `enx-api/aitranslate/handler.go` |
| The word list follows the saved preference; with `en` each row has the first English sense and no Chinese | ADR-137 (Decision 3) | `List` in `enx-api/wordlist/handler.go` |
| A side-panel card keeps the language it was looked up in; the two languages of a word are two cards | ADR-138 | `wordCardId` and `cardDefinition` in `enx-chrome/src/lib/panelHistory.ts` |
| The extension's local dictionary cache is keyed by `(language, word)`; each language has its own 5000-entry and 30-day cap | ADR-140 | `cacheKey`, `MAX_ENTRIES_PER_LANGUAGE` and `MAX_AGE_MS` in `enx-chrome/src/lib/dictionaryCache.ts` |
| Batch prefetch asks under the preference (no override) and stores under the language the server answered in | ADR-140, ADR-079 | `createDefinitionPrefetcher` in `enx-chrome/src/lib/definitionPrefetch.ts` |
| A review session returns no cards when the preference is `en`: a card needs a Chinese definition | ADR-141 | `Session` and `hasDefinition` in `enx-api/review/httpapi/handler.go` |

## 5. Code map and tests

| Part | Code | Tests |
| --- | --- | --- |
| Preference registry, inference, storage | `enx-api/preferences/preferences.go`, `enx-api/preferences/acceptlanguage.go`, `enx-api/preferences/adapters/adapters.go`, `enx-api/preferences/httpapi/handler.go` | `enx-api/preferences/preferences_test.go`, `enx-api/preferences/acceptlanguage_test.go` (`TestFirstReadInfersAndStoresTheExplanationLanguage`, `TestConcurrentFirstReadsLeaveOneStoredValue`), `enx-api/preferences/httpapi/handler_test.go` |
| Header to context | `enx-api/middleware/accept_language.go` | `enx-api/middleware/accept_language_test.go` (`TestAcceptLanguageReachesThePreferenceRead`) |
| Language for a request, override | `enx-api/dictionary/language.go`, `enx-api/dictionary/entries.go`, `enx-api/dictionary/httpapi/entries.go`, `enx-api/dictionary/adapters/adapters.go` | `enx-api/dictionary/entries_test.go` (`TestEntriesAnswersInAnExplicitLanguageWithoutReadingThePreference`, `TestEntriesFailsEveryWordWhenTheExplanationLanguageCannotBeRead`), `enx-api/dictionary/httpapi/entries_test.go` (`TestEntriesRejectsAnUnsupportedExplanationLanguage`) |
| Anonymous lookup | `enx-api/dictionary/anonymous.go` | `enx-api/dictionary/anonymous_test.go` (`TestAnonymousLookupResolvesForNoUser`), `enx-api/server/anonymous_language_e2e_test.go` |
| AI word fallback | `enx-api/translate/ai_word.go` | `enx-api/translate/ai_word_test.go` (`TestAIWordExplanationLanguageOverridesThePreference`, `TestAIWordRefusesWhenTheExplanationLanguageCannotBeRead`) |
| AI explanations | `enx-api/aitranslate/handler.go` | `enx-api/aitranslate/explanation_language_test.go` (`TestEachCallSendsThePromptOfTheExplanationLanguage`, `TestAFailedExplanationLanguageReadIsAnInternalError`) |
| English definitions | `enx-api/dictionary/resolve.go`, `enx-api/dictionary/english.go`, `enx-api/dictionary/english_ai.go` | `enx-api/dictionary/wiktionary_test.go`, `enx-api/dictionary/english_ai_test.go` (`TestResolveInEnglishPrefersWiktionaryOverAStoredAIRow`) |
| Word-lookup record | `enx-api/handlers/word_lookup.go` | `enx-api/handlers/word_lookup_test.go` (`TestWordLookupOmitsAnUnreadableExplanationLanguage`) |
| Legacy translate | `enx-api/translate/service.go` | `enx-api/translate/handler_test.go` (`TestHandlerRefusesWhenTheExplanationLanguageCannotBeRead`) |
| Word list | `enx-api/wordlist/handler.go` | `enx-api/wordlist/explanation_test.go` (`TestListHandlerFailsWhenTheLanguageCannotBeRead`) |
| Review session | `enx-api/review/httpapi/handler.go` | `enx-api/review/httpapi/handler_test.go` (`TestSessionNeverSendsChineseToAnEnglishUser`) |
| Extension rules (save offer, visit language, re-read check) | `enx-chrome/src/lib/explanationLanguage.ts`, `enx-chrome/src/lib/assumedExplanationLanguage.ts`, `enx-chrome/src/lib/explanationLanguageReread.ts` | `enx-chrome/src/lib/__tests__/saveShownExplanationLanguage.test.ts`, `enx-chrome/src/lib/__tests__/assumedExplanationLanguage.test.ts`, `enx-chrome/src/lib/__tests__/explanationLanguageReread.test.ts` |
| Popover wiring and switch | `enx-chrome/src/lib/wordPopoverCallbacks.ts`, `enx-chrome/src/components/ExplanationLanguageSwitch.tsx`, `enx-chrome/src/components/SaveExplanationLanguage.tsx`, `enx-chrome/src/components/WordPopover.tsx` | `enx-chrome/src/lib/__tests__/wordPopoverCallbacks.test.ts` (`offers the switch to signed-in users only`), `enx-chrome/src/components/__tests__/WordPopoverExplanationLanguage.test.tsx` |
| Options dropdown | `enx-chrome/src/components/ExplanationLanguageSetting.tsx`, `enx-chrome/src/hooks/useExplanationLanguage.ts` | `enx-chrome/src/options/__tests__/OptionsExplanationLanguage.test.tsx` |
| Worker: assumed language, prefetch | `enx-chrome/src/background/background.ts`, `enx-chrome/src/lib/definitionPrefetch.ts`, `enx-chrome/src/lib/dictionaryEntries.ts` | `enx-chrome/src/background/__tests__/dictionaryCache.test.ts` |
| Local dictionary cache | `enx-chrome/src/lib/dictionaryCache.ts` | `enx-chrome/src/lib/__tests__/dictionaryCache.test.ts`, `enx-chrome/e2e/dictionary-cache.spec.ts` |
| Side-panel cards | `enx-chrome/src/lib/panelHistory.ts`, `enx-chrome/src/lib/panelHistoryStore.ts`, `enx-chrome/src/sidepanel/SidePanel.tsx` | `enx-chrome/src/lib/__tests__/panelHistoryExplanationLanguage.test.ts`, `enx-chrome/src/sidepanel/__tests__/SidePanelExplanationLanguage.test.tsx` |
| Word Lookup | `enx-ui/src/lib/lookupFlow.ts`, `enx-ui/src/app/(default)/(app)/lookup/ExplanationLanguageSwitch.tsx`, `enx-ui/src/app/(default)/(app)/lookup/page.tsx` | `enx-ui/src/lib/__tests__/lookupFlow.test.ts`, `enx-ui/e2e/word-lookup.spec.ts` |
| Settings dropdown | `enx-ui/src/lib/explanationLanguage.ts`, `enx-ui/src/app/(default)/(app)/settings/page.tsx` | `enx-ui/src/app/(default)/(app)/settings/__tests__/page.test.tsx` |

## 6. Work in progress

- [#1777](https://github.com/wiloon/enx/issues/1777): module docs for the large modules (ADR-142).
