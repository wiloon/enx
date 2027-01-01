// Shared message payload and reply types used by lib/messageContract.ts and
// by sender/handler modules. Keeping them here lets the contract stay free of
// imports from modules that send messages.

import type { ArticleChoiceStatus } from '@/lib/articleChoice'
import type { EnableFailureReason } from '@/lib/enableOutcome'
import type { LearningModeStatus } from '@/lib/learningModeStatus'

export type ApiRequestResult = {
  success: boolean
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data?: any
  error?: string
  sessionExpired?: boolean
  // The forced replay carried a freshly minted token and still got a 401
  // (#686): the account session is left alone.
  sessionUnverified?: boolean
  // With sessionUnverified: the account generation the request ran under,
  // so the side panel can tell at delivery whether the account has changed.
  accountGeneration?: number
  // HTTP status of a failed response (undefined for network-level failures
  // that never got a response at all). Lets callers distinguish billing
  // errors -- 402 insufficient AI credit, 429 daily dictionary quota
  // exceeded -- from a generic failure, so the UI can point the user at
  // /billing instead of just showing "translation failed" (TASK-SPEC
  // §4.1/§4.2, Phase 4).
  status?: number
  // The failed response's own `code`, when enx-api gave one. The 429s are
  // told apart by it, not by status (ADR-060 Decision 4): too_many_requests
  // (request rate limit), lookup_quota_exceeded, trial_limit_day/_minute,
  // rate_limited (AI lookups).
  code?: string
  // The failed response said `upgrade: true`: a free user's quota refusal
  // (lib/rateLimit.ts).
  upgrade?: true
  // Retry-After, in milliseconds, when the response carried one.
  retryAfterMs?: number
  // fetch itself failed, so there was no response at all.
  networkError?: boolean
  // A scoped request lost its initiating account or session.
  fenced?: true
}

export interface EnxRunMetadata {
  attemptId: string
  currentness: 'current' | 'superseded'
}

// Older content scripts and injection failures may lack attempt metadata.
export interface EnxRunResponse extends Partial<EnxRunMetadata> {
  completed?: boolean
  success: boolean
  reason?: EnableFailureReason
  error?: string
  adapter?: string
}

export interface PageActionResponse extends EnxRunResponse {
  available?: boolean
  choice?: ArticleChoiceStatus | null
  picking?: boolean
}

export interface ActivationEvidence {
  document: string
  navigation: number
  owner: { id: string; generation: number } | null
}

export interface TargetLossEvidence {
  before: ActivationEvidence
  after: ActivationEvidence
}

export interface SelectedStartup {
  topDocumentId: string
  activationId: string
  generation: number
}

export interface ActivationOrigin {
  tabId?: number
  windowId?: number
  documentId?: string
  evidence?: ActivationEvidence
  source?: 'popup' | 'shortcut'
}

export type ActivationRequest =
  | { operation: 'capture' | 'observe'; origin: ActivationOrigin }
  | {
      operation: 'current' | 'enable' | 'complete' | 'invalidate' | 'status' | 'stop'
      epoch?: string
    }
  | { operation: 'publish'; epoch: string; transportFailed?: boolean }

export type LearningModeStopResult =
  | { success: true }
  | { success: false; error: string }

export type ActivationOutcome =
  | { kind: 'success'; response: EnxRunResponse }
  | {
      kind: 'failure'
      failure:
        'content' | 'injection-blocked' | 'receiver-exhausted' | 'transport'
      response?: EnxRunResponse
    }
  | { kind: 'cancelled' }

export type ActivationResult = ActivationOutcome & {
  // A popup-local failure is only for the initiating popup. Document feedback
  // may include status, badge, completion and the existing report affordance.
  eligibility: 'document' | 'popup-local' | 'none'
}

export interface ActivationReply {
  epoch?: string
  identity?: 'verified' | 'unknown' | 'invalid'
  response?: EnxRunResponse
  result?: ActivationResult
  status?: LearningModeStatus
  url?: string
  stop?: LearningModeStopResult
}

export type ActivationMessage = {
  type: 'learningModeActivation'
  id: string
} & ActivationRequest

// Mirrors GET/PUT /api/me/preferences. `value` is the user's explicit choice
// (null = unset); `effective` is what the server acts on, with the default and
// the user's entitlement applied -- show it, never recompute it; `editable` is
// whether the user may change it.
export type PreferenceView = {
  value: boolean | null
  effective: boolean
  editable: boolean
}

export type PreferenceKey = 'aiWordFallback' | 'aiWordFallbackNoticeAck'

// The enum preference (ADR-129). Plain strings: the server may
// hold a value this version doesn't know.
export type ExplanationLanguageView = {
  value: string | null
  effective: string
  editable: boolean
}

export type PreferencesData = Record<PreferenceKey, PreferenceView> & {
  // Missing from an older server's response or an older cached copy.
  explanationLanguage?: ExplanationLanguageView
  sentenceSpanPairs?: PreferenceView
  explanationLanguageSwitch?: PreferenceView
}

// null returns a key to its default.
export type PreferenceChanges = Partial<
  Record<PreferenceKey | 'sentenceSpanPairs' | 'explanationLanguageSwitch', boolean | null>
> & { explanationLanguage?: string | null }

export type PreferencesResult =
  | { ok: true; data: PreferencesData }
  // 'signed-out': there is no usable session; 'unavailable': anything else
  // (API unreachable, an error response, an unexpected body).
  | { ok: false; reason: 'signed-out' | 'unavailable'; error: string }
