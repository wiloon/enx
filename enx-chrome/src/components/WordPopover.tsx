import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type MutableRefObject,
  type RefObject,
} from 'react'
import { useAtom } from 'jotai'
import {
  ArrowPathRoundedSquareIcon,
  CheckCircleIcon,
  SpeakerWaveIcon,
  XMarkIcon,
} from '@heroicons/react/20/solid'
import {
  ArrowLeftIcon,
  BookOpenIcon,
  ChatBubbleLeftEllipsisIcon,
  ClipboardDocumentIcon,
} from '@heroicons/react/24/outline'
import SidePanelTranslateIcon from '@/components/icons/SidePanelTranslateIcon'
import { AiDefinition, AiMissPanel, AiNotice } from '@/components/AiLookup'
import { useAutomaticAiStop } from '@/components/useAutomaticAiStop'
import DefinitionReportForm from '@/components/DefinitionReportForm'
import { useFeedbackToast } from '@/components/useFeedbackSend'
import { FEEDBACK_SENT_MESSAGE, type PageFeedbackContext } from '@/lib/feedback'
import { useExplanationLanguage } from '@/hooks/useExplanationLanguage'
import { explanationLanguageSwitchEnabled } from '@/lib/explanationLanguage'
import type { PreferencesResult } from '@/lib/serverPreferences'
import ExplanationLanguageSwitch from '@/components/ExplanationLanguageSwitch'
import SaveExplanationLanguage from '@/components/SaveExplanationLanguage'
import LoadingSkeleton from '@/components/LoadingSkeleton'
import { billingUrl } from '@/lib/aiLookup'
import type { ExplanationLanguage } from '@/lib/assumedExplanationLanguage'
import type { WordData } from '@/types'
import { SUPPORT_EMAIL } from '@/lib/definitionFeedback'
import { DefinitionText } from './DefinitionText'
import { externalDictionaryUrl } from '@/lib/externalDictionary'
import { offersUpgrade } from '@/lib/rateLimit'
import { lookupCountLabel } from '@/lib/lookupCount'
import {
  currentWordAtom,
  explanationLanguageSwitchEnabledAtom,
  lookupNoticeAtom,
  isTranslatingAtom,
  errorAtom,
  errorNeedsReloadAtom,
  sentencePanelHintAtom,
  sessionUnverifiedAtom,
  signedOutAtom,
  anonymousMissLanguageAtom,
  anonymousNoticeAtom,
} from '@/store/atoms'
import SignedOutNotice from '@/components/SignedOutNotice'
import { ANONYMOUS_SAVE_PROMPT } from '@/lib/anonymousLookup'
import { SESSION_UNVERIFIED_MESSAGE } from '@/lib/signedOut'
import {
  englishPronunciation,
  selectPopoverSenses,
  type Sense,
} from '@/lib/englishSenses'
import { formatPhonetic } from '@/lib/phonetic'
import { playChromePronunciation } from '@/lib/chromePronunciation'
import type { ResolvedPronunciationRecording } from '@/lib/pronunciationRecording'
import { popoverHasSpeaker } from '@/lib/speaker'
import PronunciationCredit from '@/components/PronunciationCredit'

function SupportEmail() {
  const [copied, showCopied] = useFeedbackToast({ restartOnShow: true })
  const [failed, setFailed] = useState(false)
  const [pending, setPending] = useState(false)
  // The button keeps focus while this guard blocks even same-tick activations.
  const inFlight = useRef(false)
  const showConfirmation = copied && !failed
  const confirmation = 'Copied'
  const manualCopy = 'Copy manually'
  const guidance = 'Select the email address and copy it manually.'
  const copy = async () => {
    if (inFlight.current) return
    inFlight.current = true
    setPending(true)
    try {
      await navigator.clipboard.writeText(SUPPORT_EMAIL)
      setFailed(false)
      showCopied()
    } catch {
      setFailed(true)
    } finally {
      inFlight.current = false
      setPending(false)
    }
  }
  return (
    <div className="@container mt-1 w-full border-t border-border pt-3">
      <p className="text-muted-foreground">Or contact us by email</p>
      {/* At large text sizes in a narrow card, give the address its own line. */}
      <div className="flex items-center gap-1 @max-[12em]:flex-wrap">
        <a
          href={`mailto:${SUPPORT_EMAIL}`}
          className="min-w-0 select-text break-all text-brand hover:underline active:text-brand/80 focus-visible:outline-2 focus-visible:outline-brand @max-[12em]:w-full"
        >
          {SUPPORT_EMAIL}
        </a>
        <button
          type="button"
          aria-label="Copy support email"
          title="Copy support email"
          aria-disabled={pending}
          onClick={() => void copy()}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-brand hover:bg-brand-muted active:brightness-90 focus-visible:outline-2 focus-visible:outline-brand aria-disabled:opacity-50"
        >
          <ClipboardDocumentIcon className="h-4 w-4" aria-hidden="true" />
        </button>
        {/* Both labels size the same grid cell, including while hidden. */}
        <div
          aria-hidden="true"
          className="grid max-w-1/2 min-w-min shrink-0 items-center text-muted-foreground [&>span]:[grid-area:1/1]"
        >
          <span style={{ visibility: showConfirmation ? 'visible' : 'hidden' }}>
            {confirmation}
          </span>
          <span style={{ visibility: failed ? 'visible' : 'hidden' }}>
            {manualCopy}
          </span>
        </div>
      </div>
      <p role="status" className="sr-only">
        {failed ? guidance : showConfirmation ? confirmation : ''}
      </p>
    </div>
  )
}

// Renders the selected English senses and drops whole ones from the end
// when the scroll area is short of room (ADR-137). Remount via `key` when
// the senses change so the fit count starts fresh.
function EnglishSensesList({
  senses,
  contentRef,
  renderedRef,
}: {
  senses: Sense[]
  contentRef: RefObject<HTMLDivElement | null>
  // Receives the senses actually on screen, for a definition report.
  renderedRef: MutableRefObject<Sense[]>
}) {
  const [visibleCount, setVisibleCount] = useState(senses.length)

  useLayoutEffect(() => {
    const content = contentRef.current
    if (!content || visibleCount <= 1) return
    if (content.scrollHeight > content.clientHeight + 1) {
      setVisibleCount(count => Math.max(1, count - 1))
    }
  }, [visibleCount, contentRef, senses])

  useLayoutEffect(() => {
    renderedRef.current = senses.slice(0, visibleCount)
  }, [renderedRef, senses, visibleCount])

  const visible = senses.slice(0, visibleCount)
  if (visible.length === 0) return null
  return (
    <ul
      data-testid="word-popover-senses"
      className="space-y-2 text-sm leading-relaxed text-foreground"
    >
      {visible.map((sense, index) => (
        <li
          key={`${sense.pos}-${index}-${sense.gloss}`}
          data-testid="word-popover-sense"
        >
          <DefinitionText text={sense.gloss ?? ''} pos={sense.pos ?? ''} />
          {sense.example && (
            <span className="mt-0.5 block text-muted-foreground italic">
              {sense.example}
            </span>
          )}
        </li>
      ))}
    </ul>
  )
}

interface WordPopoverProps {
  word: string
  onClose: () => void
  onMarkKnown: (word: string) => void
  onOpenSentencePanel: () => void
  // The "Look up with AI" button after a lookup that found nothing (ADR-045).
  onAiLookup?: () => void
  // The "Reload page" button under an error that only a reload fixes (an
  // extension reload or update cut this tab's script off).
  onReloadPage?: () => void
  // The "Sign in" button of the signed-out state (#236) and of the
  // unverified state (#686).
  onSignIn?: () => void
  // The "Retry" button of the unverified state (#686): re-sends the lookup
  // or AI lookup that came back unverified.
  onRetryUnverified?: () => void
  // 中 / EN: re-read the open word in the chosen language with no
  // recordWordLookup, saving nothing (ADR-129, ADR-138). Absent: no switch.
  // The promise settles when the re-read ends.
  onExplanationLanguageChanged?: (
    language: ExplanationLanguage
  ) => Promise<void> | void
  // An anonymous reader (ADR-129 Decision 4): the switch stays, the
  // "Always explain in …" save control and its preferences read do not, and
  // the switch waits while the lookup is pending.
  anonymous?: boolean
  // Welcome owns the passive account invitation (ADR-162 Decision 9).
  deferAnonymousInvitation?: boolean
  readLanguagePreferences?: () => Promise<PreferencesResult>
  // 'hint': renders only the sentencePanelHint text, no dictionary UI.
  // Used by the drag-select translation flow (ADR-007 Decision §4) when
  // there's nothing to define -- either the selection was rejected for
  // being too long, or chrome.sidePanel.open() needs a manual fallback.
  variant?: 'dictionary' | 'hint'
  // The page's half of a definition report's context, from the content
  // script's own session, adapter and article choice.
  getPageContext?: () => Promise<PageFeedbackContext>
}

export default function WordPopover({
  word,
  onClose,
  onMarkKnown,
  onOpenSentencePanel,
  onAiLookup = () => {},
  onReloadPage = () => window.location.reload(),
  onSignIn = () => {},
  onRetryUnverified = () => {},
  onExplanationLanguageChanged,
  anonymous = false,
  deferAnonymousInvitation = false,
  readLanguagePreferences,
  variant = 'dictionary',
  getPageContext = async () => ({ learningMode: false }),
}: WordPopoverProps) {
  const aiStop = useAutomaticAiStop()
  const [currentWord] = useAtom(currentWordAtom)
  const [isTranslating] = useAtom(isTranslatingAtom)
  const [error] = useAtom(errorAtom)
  const [errorNeedsReload] = useAtom(errorNeedsReloadAtom)
  const [lookupNotice] = useAtom(lookupNoticeAtom)
  const [signedOut] = useAtom(signedOutAtom)
  const [sessionUnverified] = useAtom(sessionUnverifiedAtom)
  const [anonymousNotice] = useAtom(anonymousNoticeAtom)
  const [anonymousMissLanguage] = useAtom(anonymousMissLanguageAtom)
  const [sentencePanelHint] = useAtom(sentencePanelHintAtom)
  const rootRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  // No switch next to a notice saying there is no usable session.
  const usableSession = !(
    signedOut ||
    sessionUnverified ||
    lookupNotice?.sessionExpired ||
    lookupNotice?.sessionUnverified
  )
  const [tabSwitchEnabled] = useAtom(explanationLanguageSwitchEnabledAtom)
  const languageEditor = useExplanationLanguage(
    readLanguagePreferences,
    variant === 'dictionary' && !anonymous && !!onExplanationLanguageChanged
  )
  const showLanguageSwitch = usableSession && (
    anonymous || (readLanguagePreferences
      ? tabSwitchEnabled
      : explanationLanguageSwitchEnabled(
          languageEditor.state.read === 'ready' ? languageEditor.state.preferences : null
        ))
  )
  const shownExplanationLanguage = currentWord
    ? (currentWord.ExplanationLanguage ?? 'zh-Hans')
    : anonymousMissLanguage
  const englishMode = currentWord?.ExplanationLanguage === 'en'
  const phonetic = formatPhonetic(
    englishMode
      ? englishPronunciation(currentWord ?? {})
      : currentWord?.Pronunciation
  )
  const hasSpeaker = popoverHasSpeaker({
    word: currentWord,
    isTranslating,
    error,
  })
  const englishSenses = englishMode
    ? selectPopoverSenses(currentWord?.Senses ?? [])
    : []
  // The senses EnglishSensesList rendered; read when the report form opens.
  const renderedSensesRef = useRef<Sense[]>([])
  // The definition on screen when the report form opened, word and senses
  // together, so a lookup that lands while the form is open (a stale-cache
  // retry, a preference re-read) cannot change what is reported; null: form
  // closed.
  const [report, setReport] = useState<{
    // The `word` prop it opened on: another word leaves the form behind.
    requested: string
    word: WordData
    senses: Sense[]
    // A found anonymous lookup: sign-in and email paths, no form.
    anonymous: boolean
  } | null>(null)
  const [sentToast, showSentToast] = useFeedbackToast()
  const [activePronunciation, setActivePronunciation] = useState<{
    word: string
    recording: ResolvedPronunciationRecording
  } | null>(null)
  const activeRecording =
    activePronunciation?.word === word ? activePronunciation.recording : null
  const attributionId = useId()
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  // A word's definition on screen: a signed-in one opens the form, a found
  // anonymous lookup (anonymousNotice set with the word) the sign-in view.
  // The unverified screen keeps currentWord, so it is
  // checked on its own; a count-failure notice leaves the definition on
  // screen and keeps the entry.
  const canReport =
    variant === 'dictionary' &&
    !!currentWord &&
    (englishMode ? englishSenses.length > 0 : !!currentWord.Chinese) &&
    !isTranslating &&
    !error &&
    !signedOut &&
    !sessionUnverified

  useEffect(() => {
    // Auto-focus for keyboard navigation. Uses a ref rather than
    // document.getElementById: this component renders inside a shadow root,
    // and document.getElementById cannot reach across the shadow boundary.
    rootRef.current?.focus()
  }, [])

  const definition = <DefinitionText text={currentWord?.Chinese ?? ''} />

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      onClose()
    } else if (
      e.key === 'Enter' &&
      currentWord?.Id &&
      e.target === e.currentTarget
    ) {
      onMarkKnown(currentWord.English)
    }
  }

  if (variant === 'hint') {
    return (
      <div
        ref={rootRef}
        className="bg-background rounded-lg shadow-xl border border-border p-3 w-full outline-hidden"
        tabIndex={-1}
        onKeyDown={handleKeyDown}
      >
        <div className="flex justify-between items-start">
          <span className="text-sm text-muted-foreground">
            Selection translation
          </span>
          <button
            data-testid="word-popover-close"
            onClick={onClose}
            className="text-muted-foreground hover:text-destructive ml-2"
            title="Close"
            aria-label="Close"
          >
            <XMarkIcon className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        {sentencePanelHint && (
          <div
            data-testid="word-popover-sentence-panel-hint"
            className="mt-2 p-2 bg-brand-muted border border-brand/25 rounded-sm text-brand text-xs"
          >
            {sentencePanelHint}
          </div>
        )}
      </div>
    )
  }

  if (report && report.requested === word && variant === 'dictionary') {
    if (report.anonymous) {
      return (
        <div
          ref={rootRef}
          className="bg-background rounded-lg shadow-xl border border-border p-3 w-full outline-hidden flex flex-col min-h-0 overflow-y-auto"
          tabIndex={-1}
          onKeyDown={handleKeyDown}
        >
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label="Back"
              onClick={() => setReport(null)}
              className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:text-foreground active:bg-muted focus-visible:outline-2 focus-visible:outline-brand"
            >
              <ArrowLeftIcon className="h-4 w-4" aria-hidden="true" />
            </button>
            <h4 className="flex-1 text-sm font-semibold text-foreground">
              Report a problem
            </h4>
          </div>
          <div className="mt-3 flex flex-col items-start gap-2 text-xs">
            <p className="text-foreground">Sign in to report a dictionary issue.</p>
            <button
              type="button"
              onClick={onSignIn}
              className="rounded-md bg-brand px-3 py-1 font-medium text-brand-foreground hover:bg-brand/90 active:brightness-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
            >
              Sign in
            </button>
            <SupportEmail />
          </div>
        </div>
      )
    }
    return (
      <div
        ref={rootRef}
        className="bg-background rounded-lg shadow-xl border border-border p-3 w-full outline-hidden flex flex-col min-h-0 overflow-y-auto"
        tabIndex={-1}
        onKeyDown={handleKeyDown}
      >
        <DefinitionReportForm
          word={report.word}
          senses={report.senses}
          getPageContext={getPageContext}
          onBack={() => setReport(null)}
          onSent={() => {
            setReport(null)
            showSentToast()
          }}
        />
      </div>
    )
  }

  return (
    <div
      ref={rootRef}
      className="relative bg-background rounded-lg shadow-xl border border-border p-3 w-full outline-hidden flex flex-col min-h-0"
      tabIndex={-1}
      onKeyDown={handleKeyDown}
    >
      {/* Header: word details and grouped controls can wrap independently. */}
      <div
        data-testid="word-popover-header"
        className="flex flex-wrap justify-between items-center gap-2 mb-2 shrink-0"
      >
        <div className="flex flex-1 basis-36 flex-wrap items-baseline gap-x-2 gap-y-0.5 min-w-0">
          <h3 className="text-lg font-bold text-foreground leading-tight min-w-0 max-w-full break-words">
            {currentWord?.English || word}
          </h3>
          {(phonetic || hasSpeaker) && (
            // With no phonetic text the speaker alone has no baseline to
            // share with the heading, so it is centred on the row instead.
            <span
              className={`inline-flex items-center gap-1 text-sm text-muted-foreground${phonetic ? '' : ' self-center'}`}
            >
              {phonetic}
              {hasSpeaker && (
                <button
                  data-testid="word-popover-play-pronunciation"
                  type="button"
                  onClick={() => {
                    if (!currentWord) return
                    playChromePronunciation(word, {
                      onRecording: recording => {
                        if (mountedRef.current) {
                          setActivePronunciation({ word, recording })
                        }
                      },
                      onStop: () => {
                        if (mountedRef.current) setActivePronunciation(null)
                      },
                    })
                  }}
                  className="text-muted-foreground hover:text-brand leading-none p-1 -m-1"
                  aria-label="Play pronunciation"
                  aria-describedby={activeRecording ? attributionId : undefined}
                  title="Play pronunciation"
                >
                  <SpeakerWaveIcon
                    className="h-3.5 w-3.5 block"
                    aria-hidden="true"
                  />
                </button>
              )}
            </span>
          )}
          {currentWord?.Id && currentWord.LoadCount !== undefined && (
            <span
              className="inline-flex items-center gap-0.5 text-xs text-muted-foreground"
              title={lookupCountLabel(currentWord.LoadCount)}
            >
              <ArrowPathRoundedSquareIcon
                className="h-3 w-3"
                aria-hidden="true"
              />
              <span aria-hidden="true">{currentWord.LoadCount}</span>
              <span className="sr-only">
                {lookupCountLabel(currentWord.LoadCount)}
              </span>
            </span>
          )}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {showLanguageSwitch && onExplanationLanguageChanged && (
            <ExplanationLanguageSwitch
              shown={shownExplanationLanguage}
              disabled={anonymous && isTranslating}
              onChoose={onExplanationLanguageChanged}
            />
          )}
          {canReport && (
            <button
              data-testid="word-popover-report"
              type="button"
              onClick={() =>
                setReport({
                  requested: word,
                  word: currentWord,
                  senses: renderedSensesRef.current,
                  anonymous: !!anonymousNotice,
                })
              }
              className="inline-flex size-7 items-center justify-center rounded-sm text-muted-foreground hover:text-brand active:bg-brand-muted focus-visible:outline-2 focus-visible:outline-brand"
              title="Report a problem"
              aria-label="Report a problem"
            >
              <ChatBubbleLeftEllipsisIcon
                className="h-4 w-4"
                aria-hidden="true"
              />
            </button>
          )}
          <button
            data-testid="word-popover-close"
            onClick={onClose}
            className="inline-flex size-7 items-center justify-center rounded-sm text-muted-foreground hover:text-destructive active:bg-muted focus-visible:outline-2 focus-visible:outline-brand"
            title="Close"
            aria-label="Close"
          >
            <XMarkIcon className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {activeRecording && (
        <div className="mb-2 shrink-0">
          <PronunciationCredit
            id={attributionId}
            recording={activeRecording}
          />
        </div>
      )}

      {/* Appears under the header only after a 中 / EN switch away from the
          saved language; nothing takes room in the common state. */}
      {showLanguageSwitch && onExplanationLanguageChanged && !anonymous && (
        <SaveExplanationLanguage
          editor={languageEditor}
          shown={
            currentWord && !isTranslating && !error
              ? (currentWord.ExplanationLanguage ?? 'zh-Hans')
              : null
          }
        />
      )}

      {/* Only this part scrolls when the overlay is short of room; the
          header above and the actions below always stay in view. */}
      <div
        ref={contentRef}
        data-testid="word-popover-content"
        className="min-h-0 overflow-y-auto"
      >
        {sentToast && (
          <div
            role="status"
            className="absolute inset-x-3 top-3 z-10 flex items-center gap-2 rounded-lg bg-foreground px-3 py-2 text-sm font-medium text-background shadow-lg"
          >
            <CheckCircleIcon
              className="h-4 w-4 shrink-0 text-brand"
              aria-hidden="true"
            />
            {FEEDBACK_SENT_MESSAGE}
          </div>
        )}

        {/* The session ended: the signed-out state replaces the definition. */}
        {signedOut && (
          <SignedOutNotice
            testId="word-popover-signed-out"
            onSignIn={onSignIn}
            className="p-3 mb-3 text-sm"
          />
        )}

        {/* enx-api refused a fresh token: the unverified notice replaces
            the definition, with Retry for the request that failed. */}
        {sessionUnverified && (
          <SignedOutNotice
            testId="word-popover-unverified"
            message={SESSION_UNVERIFIED_MESSAGE}
            onRetry={onRetryUnverified}
            onSignIn={onSignIn}
            className="p-3 mb-3 text-sm"
          />
        )}

        {/* ADR-160: a lookup without an account says what signing
            in adds -- under the definition, or in place of one. */}
        {anonymousNotice && !isTranslating && !currentWord && (
          <SignedOutNotice
            testId="word-popover-anonymous"
            message={anonymousNotice}
            onSignIn={onSignIn}
            className="p-3 mb-3 text-sm"
          />
        )}

        {/* Loading state */}
        {isTranslating && (
          <LoadingSkeleton
            label="Loading translation"
            testId="word-popover-loading"
          />
        )}

        {/* Error state */}
        {error && !isTranslating && (
          <div
            data-testid="word-popover-error"
            className="p-3 bg-destructive/10 border border-destructive/25 rounded-sm mb-3"
          >
            <p className="text-destructive text-sm">{error}</p>
            {errorNeedsReload && (
              <button
                data-testid="word-popover-reload-page"
                type="button"
                onClick={onReloadPage}
                className="mt-2 px-3 py-1 text-xs font-medium rounded-sm bg-brand text-brand-foreground hover:bg-brand/90"
              >
                Reload page
              </button>
            )}
          </div>
        )}

        {/* Word content */}
        {currentWord && !isTranslating && !error && !sessionUnverified && (
          <div className="space-y-2">
            {englishMode ? (
              <>
                {currentWord.LemmaNote && (
                  <p
                    data-testid="word-popover-lemma-note"
                    className="text-sm text-muted-foreground"
                  >
                    {currentWord.LemmaNote}
                  </p>
                )}
                {englishSenses.length > 0 ? (
                  currentWord.Origin === 'ai' ? (
                    <AiDefinition action={aiStop}>
                      <EnglishSensesList
                        key={`${currentWord?.LemmaNote ?? ''}:${englishSenses.map(s => s.gloss).join('|')}`}
                        senses={englishSenses}
                        contentRef={contentRef}
                        renderedRef={renderedSensesRef}
                      />
                    </AiDefinition>
                  ) : (
                    <EnglishSensesList
                      key={`${currentWord?.LemmaNote ?? ''}:${englishSenses.map(s => s.gloss).join('|')}`}
                      senses={englishSenses}
                      contentRef={contentRef}
                      renderedRef={renderedSensesRef}
                    />
                  )
                ) : anonymousNotice ? null : (
                  <AiMissPanel onLookup={onAiLookup} english />
                )}
              </>
            ) : /* Chinese translation; a definition a model wrote is marked as
                such (ADR-045). With none, the AI fallback's state is shown. */
            currentWord.Chinese ? (
              <div>
                {currentWord.Origin === 'ai' ? (
                  <AiDefinition action={aiStop}>{definition}</AiDefinition>
                ) : (
                  <p className="text-sm leading-relaxed text-foreground">
                    {definition}
                  </p>
                )}
              </div>
            ) : anonymousNotice ? null : (
              <AiMissPanel onLookup={onAiLookup} />
            )}
            <AiNotice action={aiStop} />
            {anonymousNotice &&
              !(
                deferAnonymousInvitation &&
                anonymousNotice === ANONYMOUS_SAVE_PROMPT
              ) && (
                <SignedOutNotice
                  testId="word-popover-anonymous"
                  message={anonymousNotice}
                  onSignIn={onSignIn}
                  variant="invitation"
                  className="px-2 py-1 text-xs"
                />
              )}
            {lookupNotice &&
              (lookupNotice.sessionExpired || lookupNotice.sessionUnverified ? (
                <SignedOutNotice
                  testId="word-popover-lookup-notice"
                  message={
                    lookupNotice.sessionUnverified
                      ? SESSION_UNVERIFIED_MESSAGE
                      : undefined
                  }
                  onSignIn={onSignIn}
                  onRetry={
                    lookupNotice.sessionUnverified
                      ? onRetryUnverified
                      : undefined
                  }
                  className="p-2 text-sm"
                />
              ) : (
                <div
                  data-testid="word-popover-lookup-notice"
                  className="p-2 rounded-sm bg-warning-muted border border-warning text-warning-foreground text-sm"
                >
                  {offersUpgrade(lookupNotice)
                    ? "You've used up today's free lookups"
                    : lookupNotice.error}
                  {offersUpgrade(lookupNotice) && (
                    <a
                      href={billingUrl('lookup-miss')}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="ml-2 text-brand underline hover:text-brand/80 active:text-brand/70 focus-visible:outline-2 focus-visible:outline-brand"
                    >
                      Upgrade
                    </a>
                  )}
                </div>
              ))}

            {/* Known status */}
            {currentWord.Known && (
              <div className="text-success text-sm font-medium">✓ Known</div>
            )}
          </div>
        )}
      </div>

      {/* Action buttons */}
      <div className="shrink-0">
        <div className="flex justify-between items-center gap-2 mt-3 pt-3 border-t border-border">
          <div className="flex items-center gap-3 min-w-0">
            <a
              href={externalDictionaryUrl(
                currentWord?.English || word,
                shownExplanationLanguage
              )}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center text-brand hover:text-brand/80 active:text-brand/70 focus-visible:outline-2 focus-visible:outline-brand"
              title="Open in Cambridge Dictionary"
              aria-label="Open in Cambridge Dictionary"
            >
              <BookOpenIcon className="h-4 w-4" aria-hidden="true" />
            </a>
            <button
              data-testid="word-popover-sentence-translation"
              onClick={onOpenSentencePanel}
              className="inline-flex items-center gap-1 text-xs text-brand hover:text-brand/80 active:text-brand/70 focus-visible:outline-2 focus-visible:outline-brand"
              title="Translate this sentence in the side panel"
              aria-label="Translate sentence in side panel"
            >
              <SidePanelTranslateIcon className="h-5 w-5 shrink-0" />
              Translate sentence
            </button>
          </div>

          {currentWord?.Id && !currentWord.Known && (
            <button
              data-testid="word-popover-mark-known"
              onClick={() => onMarkKnown(currentWord.English)}
              className="shrink-0 bg-brand hover:bg-brand/90 active:bg-brand/80 focus-visible:outline-2 focus-visible:outline-brand text-brand-foreground text-sm px-3 py-1 rounded-sm transition-colors"
              title="Mark as known"
            >
              ✓ Know It
            </button>
          )}
        </div>

        {/* Trigger path③ (see spec §3.2) best-effort hint: shown when
            chrome.sidePanel.open() couldn't be triggered directly because the
            click's user gesture didn't survive being forwarded through
            runtime.sendMessage -- not an error, just guidance to a reliable
            fallback path. */}
        {sentencePanelHint && (
          <div
            data-testid="word-popover-sentence-panel-hint"
            className="mt-2 p-2 bg-brand-muted border border-brand/25 rounded-sm text-brand text-xs"
          >
            {sentencePanelHint}
          </div>
        )}
      </div>
    </div>
  )
}
