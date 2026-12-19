# Sentence translation, popover and side panel: current behaviour

How enx-chrome turns a selected or hovered sentence into a card in the side panel, and how that card's words and phrases are looked up, as the code on `main` does it today. This is a **module doc** ([what goes in one](../agents/domain.md#module-docs)): it says what the code does, not why or how it got here. The reasons and the history are in the ADRs linked in the rules table. The code is the final authority; where this doc and the code disagree, the doc is the bug. A PR that changes a rule described here updates this doc in the same PR.

Out of scope: click-to-lookup itself ([word-lookup.md](word-lookup.md)), reading position and pinned sentences. Which language the AI answers in, and the side-panel language rules, are in [explanation-language.md](explanation-language.md); who may use AI and how it is billed is in [credits-and-ai-access.md](credits-and-ai-access.md). This doc links to those and does not restate them.

The code: the triggers in `enx-chrome/src/content/content.tsx` (`handleTextSelection`, `triggerSelectionTranslation`, `triggerPhraseContextLookup`) and `enx-chrome/src/content/hoverSentenceSession.tsx` (`createHoverSentenceSession`); the popover entry in `enx-chrome/src/lib/wordPopoverCallbacks.ts` (`createWordPopoverCallbacks`); the background handlers in `enx-chrome/src/background/background.ts`; the side panel `enx-chrome/src/sidepanel/SidePanel.tsx`; the card state in `enx-chrome/src/lib/panelHistoryStore.ts` and `enx-chrome/src/lib/panelHistory.ts`; the server handlers in `enx-api/aitranslate/handler.go`.

## 1. What the user gets

On an article page the user can send a sentence, or a few words of it, to the side panel and read an AI translation there. Three things are different from click-to-lookup:

- **A sentence translation** becomes a *sentence card*: the translation (its language: [explanation-language.md](explanation-language.md)), optionally with paired spans, and the words the user looked up in that sentence nested under it.
- **An English phrase** (2 to 5 words, no sentence punctuation) becomes a *phrase card* that explains the phrase in its surrounding sentence.
- **A word looked up earlier from the popover** can be folded into the sentence translation, so the panel does not ask the AI twice about the same word.

The panel is per tab ([ADR-050](../architecture/adr-050-tab-scoped-side-panel.md)): it opens next to the page that asked, and in split view both tabs share one panel ([ADR-089](../architecture/adr-089-split-view-shared-side-panel.md)). Its cards survive a panel reload because they live in session storage ([ADR-090](../architecture/adr-090-panel-history-in-session-storage.md)).

**Anonymous mode** ([ADR-095](../architecture/adr-095-anonymous-lookup.md) Decision 1): the side panel is for accounts. In every flow below, an anonymous user who triggers it sees the sign-in prompt instead, and no panel request, storage write or AI call is made. A single-word selection stays a word popover (the anonymous popover is in [word-lookup.md](word-lookup.md)). Only access `anonymous` gets the prompt and no request; a browser that has signed in before is not anonymous and still sends the panel request (`mayOpenAccountSidePanel` is false only for `anonymous`).

## 2. Main flows

### 2.1 Whole-sentence translation

| Entry point | What happens | Code |
| --- | --- | --- |
| Drag-select ([ADR-007](../architecture/adr-007-drag-select-sentence-translation.md)) | A selection containing Han characters, English sentence punctuation (`.`, `?`, `!`), or more than five words offers sentence translation. Clicking the button calls `triggerSelectionTranslation` with the full trimmed selection. The 400-code-point limit applies before choosing any selection action. | `handleTextSelection`, `triggerSelectionTranslation` in `enx-chrome/src/content/content.tsx` |
| Hover button ([ADR-150](../architecture/adr-150-hover-sentence-translate-button.md)) | After `DWELL_MS` (400 ms) over a sentence a button appears; it stays for `GRACE_MS` (700 ms) after the pointer leaves the sentence. The two settings (translate button, shade) are booleans in `chrome.storage.local`; the translate button is off by default (the user turns it on in Options) and the shade is on by default. A click sends the sentence as the selection does, after `recordReadingPosition` and `setActiveSentenceHighlight`. | `createHoverSentenceSession` in `enx-chrome/src/content/hoverSentenceSession.tsx`; `DWELL_MS`, `GRACE_MS` in `enx-chrome/src/lib/hoverSentenceTranslate.ts`; `getHoverSentenceTranslateEnabled`, `getHoverSentenceShadeEnabled` in `enx-chrome/src/config/preferences.ts` |
| Sentence action in the word popover | The popover's sentence button reads the sentence around the word (`WordProcessor.extractSentenceContext`, falling back to the word itself), highlights it, and sends `openSentencePanel` with the clicked word. The popover closes only when the background reports `panelOpened` ([ADR-085](../architecture/adr-085-popover-closes-on-sentence-translate-and-clicked-word-mark.md)); otherwise a hint tells the user to open the panel from the toolbar icon. | `openSentencePanel` in `enx-chrome/src/lib/wordPopoverCallbacks.ts` |
| Panel retry | The retry button on a failed sentence card calls `retrySentence` in the store (see 2.2 for its rules). | `sidepanel-retry-sentence` in `enx-chrome/src/sidepanel/SidePanel.tsx`; `handleRetrySentence` in the same file |

**Selection limit.** Count up to 400 Unicode code points after trimming the selection, including any internal whitespace and punctuation. A longer selection shows the hint “Selection is too long. Narrow it down (at most 400 characters).” and sends no dictionary lookup or translation. Empty selections and selections in excluded regions such as editable fields are ignored.

**Request.** The content script sends one `openSentencePanel` message (`word` is empty for drag-select and hover). The background calls `chrome.sidePanel.open()` synchronously inside the forwarded user gesture (`openSentencePanelForGesture`), then `handleOpenSentencePanel` writes a `PendingSentenceContext` (`word`, `sentence`, `phrase`, `eventId`, `wordStates`, optional `source`) to `pendingSentenceKey(tabId)` in session storage. The panel reads that key on mount and on `chrome.storage.onChanged`, claims the event once (`claimSentenceEvent`; the claim makes a repeated event idempotent), and the store returns a plan of requests that `dispatchPlan` sends through the background: a plain sentence goes to `translateSentence`, then `POST /api/translate/sentence` (`TranslateSentence` in `enx-api/aitranslate/handler.go`).

**Sentence source.** The three page gestures capture the exact sentence Range through `readingPositionRecorder.sentenceSource`, using the article coordinates and book identity of [ADR-081](../architecture/adr-081-local-reading-position-and-pinned-sentences.md) and the validation limits of [ADR-082](../architecture/adr-082-reading-position-amendments.md). The comparison with the outgoing translation text folds whitespace and NEL; the anchor retains the original article coordinates. The worker adds the sender's tab, document and frame identifiers to the validated source in the owning tab's pending event. Translation proceeds with the source omitted when validation or sender metadata is incomplete. The source stays in extension session storage.

**Resulting card.** A `SentenceEntry` on top of the list, `status: 'loading'`, then `'loaded'` with the translation (and `pairs` when the server returned them, see rule R9) or `'error'`. The sentence id is a hash of the normalised text plus a language suffix (`sentenceCardId(sentence, language)`), so selecting the same sentence again in the same language finds the same card, and the other language gets its own card. A card stored before the suffix carries the bare hash; a claim in language L reuses it when its `chineseLanguage` (or, if absent, the assumed language) is L. The popover sentence action, drag-select, hover and phrase triggers carry the current visit language as `explanationLanguage` when set by the `中 / EN` switch. Without a visit override, the server uses the saved preference for a new card, and the answer’s language is stored on the card. When the reply is in a language other than the one the card was filed under, the card is re-keyed to `sentenceCardId(sentence, replyLanguage)` (`rekeySentence` / `patchSentenceReply` in `panelHistoryStore.ts`); if a card already exists under that id the two merge, and words absorbed into the card keep their own language. Retrying a card sends its stored `chineseLanguage`.

**Anonymous.** `mayOpenAccountSidePanel` in `enx-chrome/src/lib/learningAccess.ts` is false, so `showAnonymousSentencePrompt` in `enx-chrome/src/lib/anonymousLookup.ts` shows the sign-in notice. This holds for all four triggers: the drag-select button, the phrase button, the hover button and the popover sentence action.

### 2.2 Combined translation with absorbed words

When the user looked up words from the sentence in the popover first, the panel holds a page-lookup card for each (dictionary loaded, no context yet). Sending the sentence *absorbs* them: `absorbablePageCards` in `enx-chrome/src/lib/panelHistory.ts` takes, from the top of the list down to the first sentence card, every page-lookup card in the language of the existing sentence card (its stored `chineseLanguage`, `zh-Hans` when absent; the event's language only for a new sentence) whose key matches a word of the sentence. Absorbed cards become nested words of the sentence card (`absorbed: true`, `contextStatus: 'loading'`) and take part in one request ([ADR-023](../architecture/adr-023-sidepanel-unified-history-list-nested-sentence-words.md) Decision 9). [ADR-024](../architecture/adr-024-word-context-dictionary-first-why.md) Decision 1 is cited only for this exception: a word with a loaded dictionary result rides along with the sentence, while single-word contextual lookup stays dictionary-first (2.3).

**Submission** (`claimSentence` in `enx-chrome/src/lib/panelHistoryStore.ts`) has three outcomes:

1. **A new sentence, or an errored one sent again, with participants** (newly absorbed page cards, or failed absorbed cards restarted by `restartAbsorbed`): one `translateSentenceWithWords` request.
2. **A new or restarted sentence without participants** (`combined.length === 0`): a plain `translateSentence`, as in 2.1.
3. **A sentence that is already loaded or loading**: no sentence request. Each newly absorbed card gets its own `fetchContextTranslation` (2.3).

**Retry** (`retrySentence` in `enx-chrome/src/lib/panelHistoryStore.ts`) has its own rules: nothing is sent when the card is gone or still loading. Otherwise it restarts the failed absorbed cards that are eligible (`isRetryableAbsorbed`, `restartAbsorbed`) and sends `translateSentenceWithWords`, or `translateSentence` when there are none. Other failed nested cards follow `retryCard`, the same path as a single card retry.

**Request.** `dispatchPlan` sends `translateSentenceWithWords` with the sentence and a `sentenceWords` list. Each item always carries `word` and `dictionaryDefinition`; `dictionarySenses` and `lemmaNote` are added only when the card has at least one sense, and `lemmaNote` only for an English card. The background `handleTranslateSentenceWithWords` posts it to `POST /api/translate/sentence-with-words` (`TranslateSentenceWithWords` in `enx-api/aitranslate/handler.go`, route in `enx-api/server/router.go`). The server removes duplicate words (`DedupeWords`), answers with the sentence translation and one entry per word (`word`, `chinese`, `why`, optionally `sense`, `synonym`), plus `pairs` when span pairs are on; an empty sentence or empty word list is a 400.

**Resulting card.** `applyCombined` in `enx-chrome/src/lib/panelHistoryStore.ts` writes the sentence result and each word's gloss by request token, so a result for a card that was cleared or replaced is dropped. A word the server left without a gloss is marked `contextFallbackPending` and gets its own `fetchContextTranslation`; if it is only in the Clear stash the request is deferred until Undo. A failed combined call marks the sentence and every participant card `error`.

**Anonymous.** Same as 2.1: the flow starts from the same triggers, so nothing is sent. The page-lookup cards that could be absorbed exist only for accounts.

### 2.3 Contextual lookup

`POST /api/translate/word-in-context` (`TranslateWordInContext` in `enx-api/aitranslate/handler.go`; background `handleTranslateWordInContext`) explains a word or phrase inside a sentence. The side panel sends it as `translateWordInContext` from `fetchContextTranslation`. Which request leads to it:

- **A single word** is dictionary-first ([ADR-024](../architecture/adr-024-word-context-dictionary-first-why.md)): `fetchWordContext` loads the dictionary entry, and the context request follows with the dictionary senses as input.
- **A phrase** has no dictionary step: its card is created with `dictionaryStatus: 'none'` and goes straight to `fetchContextTranslation`.

**Page phrase** (a 2 to 5 word English selection without sentence punctuation): the selection shows the same translate button as a sentence, and a click on it calls `triggerPhraseContextLookup` in `enx-chrome/src/content/content.tsx`. That function collapses a clone of the selection range to its start, takes the surrounding sentence with `WordProcessor.extractSentenceContext` ([ADR-008](../architecture/adr-008-phrase-selection-context-translation.md); the collapsed `Range` replaces the highlighted-element anchor, [ADR-011](../architecture/adr-011-word-highlight-css-highlight-api-and-feature-split.md) Decision 5), and sends `openSentencePanel` with `phrase` and `sentence`. If no sentence can be identified a hint says so. `claimSentence` makes a top-level phrase card (`topLevelPhraseCardKey`): the card is per language (its id is `wordCardId(topLevelPhraseCardKey(...), language)`), so a selection under the other language adds a second card; an existing card moves to the top, and is retried when its context failed. Panel retry of a context is `retryContext`.

**In-card selection** (`handleSentenceSelection` in `enx-chrome/src/sidepanel/SidePanel.tsx`, on mouse-up in the sentence text). The selection snaps to whole words, then the branches run in this order:

1. **No words**: nothing happens.
2. **Exactly one word**: if `panelLookupAt` in `enx-chrome/src/lib/panelWordLookup.ts` accepts it (a single Latin-script word, not a definition label; [ADR-103](../architecture/adr-103-sidepanel-reading-aids.md) Decision 4), it is looked up as a nested word through `onWordClick` (dictionary-first); otherwise (for example `2026`) nothing is looked up. Either way the handler returns. This runs before the whole-sentence guard, so the only word of a one-word sentence is still looked up when eligible.
3. **As many words as the whole sentence** (`wordCount` at least the sentence's word count): no request.
4. **A partial multi-word selection that already has a card** (`wordCardKey` found in the entry's `words`): no confirm button; the card is shown again through `onPhraseConfirm`.
5. **Any other partial multi-word selection**: a confirm button (`PhraseConfirmButton`) appears; confirming calls `upsertPhraseCard`, which runs `upsertPhrase` in the store: a direct contextual request (`dictionaryStatus: 'none'`, [ADR-017](../architecture/adr-017-sidepanel-sentence-drag-select-phrase-lookup.md) Decision 3).

**Limits.** The request timeout is `PANEL_REQUEST_TIMEOUT_MS` (120 s): a card still loading after that is marked failed by `sweepTimedOut`.

**Anonymous.** A page phrase uses the same account check as 2.1 and shows the sign-in prompt. The in-card flows exist only inside the panel, which anonymous users cannot open.

## 3. Data and state

| What | Where | Detail |
| --- | --- | --- |
| Panel history | `chrome.storage.session`, key `enx-panel-history:<tabId>` | `StoredPanelHistory`: `entries`, `cleared` (the Clear stash), `nextToken`, `claimedSentenceEventIds`, `claimedPageWordEventIds`, `clearGeneration` (`StoredPanelHistory` in `enx-chrome/src/lib/panelHistoryStore.ts`) |
| Limits | `enx-chrome/src/lib/panelHistoryStore.ts`, `enx-chrome/src/lib/panelHistory.ts` | `PANEL_HISTORY_MAX_ENTRIES` (100 cards), `PANEL_HISTORY_MAX_CLAIMS` (20 remembered event ids), `PANEL_HISTORY_UNDO_MS` (5 s to undo Clear) in `enx-chrome/src/lib/panelHistoryStore.ts`; `PANEL_REQUEST_TIMEOUT_MS` (120 s) in `enx-chrome/src/lib/panelHistory.ts` |
| Pending sentence event | session storage, `pendingSentenceKey(tabId)` | written by `handleOpenSentencePanel`; read and claimed once by the panel |
| Latest page word | session storage, `latestPageWordKey(tabId)` | written by `handleRecordPageWordLookup` when the popover looks a word up; the panel adds a page-lookup card (`claimPageWordEvent`) |
| Writers | `navigator.locks`, one lock per tab (`panelHistoryLockName`) | every write is read-modify-write under the lock, so two panel documents (split view) do not overwrite each other |
| Request tokens | `token` on each card | a response is applied only if its token still matches the card, so a stale response is ignored |
| Card ids | `enx-chrome/src/lib/panelHistory.ts` | sentence id is a hash of the normalised sentence plus a language suffix (bare hash for legacy cards); word cards use `wordCardKey` and `wordCardId` (card language: [explanation-language.md](explanation-language.md)) |
| Tab end | `clearTabSidePanelSession` in `enx-chrome/src/background/background.ts` | removes the pending-sentence key, the latest-page-word key and the history |
| Preferences | `chrome.storage.local` | hover button and shade booleans; the server reads the explanation language and `sentenceSpanPairs` from the account preferences; when a sentence endpoint's request carries a valid `explanationLanguage`, it reads only `sentenceSpanPairs` (JSON `null` counts as absent and falls back to the saved language; `word-in-context` reads no preferences with a valid override) |

Nothing about a sentence is stored on the server except billing usage.

## 4. Rules

| # | Rule | Owner | Code |
| --- | --- | --- | --- |
| R1 | Trim the selection and reject it above 400 Unicode code points. Within the limit, Han characters, sentence punctuation or more than five words offer sentence translation. Without those features, two to five words offer a phrase lookup and one word opens the dictionary popover. | [ADR-152](../architecture/adr-152-reading-actions-language-scope.md), [ADR-007](../architecture/adr-007-drag-select-sentence-translation.md), [ADR-008](../architecture/adr-008-phrase-selection-context-translation.md) | `selectionLookupKind` in `enx-chrome/src/lib/selectionLookup.ts`, `handleTextSelection` in `enx-chrome/src/content/content.tsx` |
| R2 | The hover button appears after 400 ms and stays 700 ms after leaving; the translate button defaults to off and the shade to on | [ADR-150](../architecture/adr-150-hover-sentence-translate-button.md) | `enx-chrome/src/lib/hoverSentenceTranslate.ts` (`DWELL_MS`, `GRACE_MS`) |
| R3 | Anonymous users never open the side panel: only access `anonymous` is stopped: the four triggers (drag-select, phrase, hover, popover sentence action) show the sign-in prompt and send nothing | [ADR-095](../architecture/adr-095-anonymous-lookup.md) | `mayOpenAccountSidePanel` in `enx-chrome/src/lib/learningAccess.ts`; `handleTextSelection`, `triggerPhraseContextLookup` in `enx-chrome/src/content/content.tsx`; `enx-chrome/src/content/hoverSentenceSession.tsx`; `openSentencePanel` in `enx-chrome/src/lib/wordPopoverCallbacks.ts` |
| R4 | The side panel is scoped to one tab; `sidePanel.open()` runs inside the forwarded user gesture; split view shares one panel | [ADR-050](../architecture/adr-050-tab-scoped-side-panel.md), [ADR-089](../architecture/adr-089-split-view-shared-side-panel.md) | `openSentencePanelForGesture` in `enx-chrome/src/background/background.ts`; `openTabSidePanel` in `enx-chrome/src/lib/sidePanel.ts` |
| R5 | The popover closes on the sentence action only when the panel really opened | [ADR-085](../architecture/adr-085-popover-closes-on-sentence-translate-and-clicked-word-mark.md) | `openSentencePanel` in `enx-chrome/src/lib/wordPopoverCallbacks.ts` |
| R6 | Panel history is one list per tab in session storage, capped at 100 cards, written under a per-tab lock; Clear can be undone for 5 s | [ADR-090](../architecture/adr-090-panel-history-in-session-storage.md) | `PANEL_HISTORY_MAX_ENTRIES`, `PANEL_HISTORY_UNDO_MS` in `enx-chrome/src/lib/panelHistoryStore.ts` |
| R7 | Page-lookup cards of words in the sentence are absorbed into the sentence request; the request has three submission outcomes and its own retry rules | [ADR-023](../architecture/adr-023-sidepanel-unified-history-list-nested-sentence-words.md) Decision 9 | `claimSentence`, `retrySentence` in `enx-chrome/src/lib/panelHistoryStore.ts` |
| R8 | A single word is looked up dictionary-first; a phrase goes straight to the contextual request | [ADR-024](../architecture/adr-024-word-context-dictionary-first-why.md), [ADR-017](../architecture/adr-017-sidepanel-sentence-drag-select-phrase-lookup.md) | `fetchWordContext` (word) in `enx-chrome/src/sidepanel/SidePanel.tsx`; `upsertPhrase` (phrase) in `enx-chrome/src/lib/panelHistoryStore.ts` |
| R9 | Paired spans are returned and drawn only when the account preference is on | [ADR-103](../architecture/adr-103-sidepanel-reading-aids.md) Decision 5 | `sentenceSettings` in `enx-api/aitranslate/handler.go` (omits `pairs` unless the preference is on); the panel draws the stored pairs in `enx-chrome/src/sidepanel/SidePanel.tsx` |
| R10 | In-card single-word selection looks the word up only when `panelLookupAt` accepts it | [ADR-103](../architecture/adr-103-sidepanel-reading-aids.md) Decision 4 | `panelLookupAt` in `enx-chrome/src/lib/panelWordLookup.ts` |
| R11 | The clicked word and the sentence are marked on the page with CSS Custom Highlights; the marks clear on the next click or key | [ADR-025](../architecture/adr-025-active-sentence-highlight-on-word-click-panel.md), [ADR-085](../architecture/adr-085-popover-closes-on-sentence-translate-and-clicked-word-mark.md) | `setActiveSentenceHighlight` in `enx-chrome/src/lib/wordProcessor.ts` |
| R12 | The panel marks the anchor word in its own sentence text | [ADR-053](../architecture/adr-053-sidepanel-word-highlight.md) | `enx-chrome/src/sidepanel/SidePanel.tsx` (`ANCHOR_HIGHLIGHT_NAME`) |
| R13 | Billing of the combined call: see [credits-and-ai-access.md](credits-and-ai-access.md) | [ADR-014](../architecture/adr-014-sidepanel-clicked-word-and-token-billing.md) | `TranslateSentenceWithWords` in `enx-api/aitranslate/handler.go` |
| R14 | Card language: see [explanation-language.md](explanation-language.md) | [ADR-138](../architecture/adr-138-sidepanel-cards-keep-lookup-language.md), [ADR-139](../architecture/adr-139-ai-explanations-follow-explanation-language.md) | `wordCardId` in `enx-chrome/src/lib/panelHistory.ts` |

## 5. Code map and tests

| Part | Code | Tests |
| --- | --- | --- |
| Selection and phrase triggers | `enx-chrome/src/content/content.tsx`, `enx-chrome/src/lib/selectionLookup.ts` | `enx-chrome/src/content/__tests__/sentenceTranslateButton.test.tsx`, `enx-chrome/src/content/__tests__/extractSentenceContext.test.ts` |
| Hover button | `enx-chrome/src/content/hoverSentenceSession.tsx`, `enx-chrome/src/lib/hoverSentenceTranslate.ts` | `enx-chrome/src/content/__tests__/hoverSentenceSession.test.ts`, `enx-chrome/src/lib/__tests__/hoverSentenceTranslate.test.ts`, `enx-chrome/e2e/hover-sentence-translate.spec.ts` |
| Popover entry and anonymous prompt | `enx-chrome/src/lib/wordPopoverCallbacks.ts`, `enx-chrome/src/lib/anonymousLookup.ts`, `enx-chrome/src/lib/learningAccess.ts` | `enx-chrome/src/lib/__tests__/wordPopoverCallbacks.test.ts`, `enx-chrome/src/lib/__tests__/anonymousLookup.test.ts`, `enx-chrome/src/lib/__tests__/learningAccess.test.ts`, `enx-chrome/src/content/__tests__/sentencePanelPopover.test.ts` |
| Background handlers and panel opening | `enx-chrome/src/background/background.ts`, `enx-chrome/src/lib/sidePanel.ts`, `enx-chrome/src/lib/splitViewSidePanel.ts` | `enx-chrome/src/lib/__tests__/sidePanel.test.ts`, `enx-chrome/e2e/split-view-side-panel.spec.ts` |
| Card state, absorption, retries | `enx-chrome/src/lib/panelHistoryStore.ts`, `enx-chrome/src/lib/panelHistory.ts` | `enx-chrome/src/lib/__tests__/panelHistoryStore.test.ts`, `enx-chrome/src/lib/__tests__/panelHistoryStoreCardClick.test.ts`, `enx-chrome/src/lib/__tests__/panelHistory.test.ts` |
| Side panel UI, in-card selection | `enx-chrome/src/sidepanel/SidePanel.tsx`, `enx-chrome/src/lib/panelWordLookup.ts` | `enx-chrome/src/sidepanel/__tests__/SidePanel.test.tsx`, `enx-chrome/src/sidepanel/__tests__/SidePanelClickInCard.test.tsx`, `enx-chrome/src/lib/__tests__/panelWordLookup.test.ts`, `enx-chrome/e2e/sidepanel-click-in-card.spec.ts` |
| Shared history across panels | `enx-chrome/src/lib/panelHistorySession.ts` | `enx-chrome/src/sidepanel/__tests__/SidePanelSharedHistory.test.tsx`, `enx-chrome/e2e/sidepanel-shared-history.spec.ts` |
| Span pairs | `enx-chrome/src/lib/spanPairs.ts` | `enx-chrome/src/lib/__tests__/spanPairs.test.ts`, `enx-chrome/src/sidepanel/__tests__/SidePanelSpanPairs.test.tsx`, `enx-chrome/e2e/sidepanel-sentence-pairs.spec.ts` |
| Server | `enx-api/aitranslate/handler.go`, `enx-api/server/router.go` | `enx-api/aitranslate/handler_test.go` |

## 6. Work in progress

- #1777: the parent issue (one module doc per large module, ADR-142). No sentence-translation rule is in flight in it.
