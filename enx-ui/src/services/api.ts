import {
  AdminAiCandidatesPage,
  AdminAiWordsPage,
  AdminCreditAdjustment,
  AdminEcdictRow,
  AdminFeedbackPage,
  AdminFunnelPage,
  AdminLedgerPage,
  AdminUserDetail,
  AdminUserSort,
  AdminUsersPage,
  AdminWordRow,
  ApiResponse,
  ArticleChoiceGroupPage,
  BillingMeData,
  CheckoutSessionData,
  CreditDirection,
  BetaClaimData,
  BetaLink,
  BetaLinkInput,
  BetaMember,
  BetaProgram,
  CreditTransactionPage,
  ExplanationLanguage,
  type PreferenceChanges,
  type PreferencesData,
  FeedbackKind,
  FeedbackStatus,
  ReaderDocument,
  ReadingPosition,
  PinnedSentence,
  ReferralClaimData,
  ReferralMeData,
  ReferralOffer,
  SavedPage,
  ReaderDocumentSummary,
  RephraseData,
  StatsOverview,
  StatsPeriod,
  StatsSeries,
  VersionData,
  WordListPage,
  WordLookupRecord,
  WordListSort,
  WordListStatus,
  MarkedWord,
} from '@/types'
import type { AdminBetaProgram, JoinCreditsExpiry } from '@/types/adminBeta'
import type { BetaInviteWithExpiry } from '@/types/betaInvite'
import type { MeWithBeta } from '@/types/meBeta'
import {
  ACCOUNT_DISABLED_MESSAGE,
  EMAIL_REQUIRED_MESSAGE,
  type AdminUserAction,
  isAccountDisabled,
  isEmailRequired,
} from '@/lib/account'
import { UNREACHABLE_MESSAGE, apiErrorMessage } from '@/lib/apiErrors'
import {
  BILLING_SUPPORT_FAILED_MESSAGE,
  parseBillingSupportAnswer,
  type BillingSupportAnswer,
} from '@/lib/billingSupport'
import { requestDictionaryEntries } from '@/lib/dictionaryEntries'
import type { ReviewAnswer, ReviewRating, ReviewSession } from '@/lib/review'
import type { FeedbackSubmission } from '@/lib/feedback'

export type SubscriptionPlan = 'pro' | 'pro-plus' | 'max'
export type TopupTier = 'small' | 'medium' | 'large'

type TokenGetter = () => Promise<string | null | undefined>

// The caller's own calendar day as YYYY-MM-DD. toISOString() would give the
// UTC day, which is a different day for most of the world for part of every
// day -- and getting it wrong shows up as yesterday's reading on today's
// chart, which nobody would think to question.
export function localDate(now: Date = new Date()): string {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

// One page of a credit ledger, user's or admin's: 50 rows, older than the
// cursor, optionally only added or used rows.
function ledgerParams(before: string, direction: CreditDirection) {
  const params = new URLSearchParams({ limit: '50' })
  if (before) params.set('before', before)
  if (direction) params.set('direction', direction)
  return params
}

export class ApiService {
  // Same-origin by design: endpoints below are already /api/*, and
  // next.config.ts rewrites those to the real API host at request time. That
  // keeps the API host out of the JS bundle (so one image runs in any
  // environment) and sidesteps CORS entirely.
  private baseUrl: string = ''
  private accessToken: string = ''
  private tokenGetter?: TokenGetter
  // Set by the first account_disabled answer (ADR-062 Decision 5): from then
  // on nothing is sent, so nothing retries, and the app shows the notice.
  private accountDisabled = false
  private disabledListeners = new Set<() => void>()

  constructor(baseUrl?: string) {
    if (baseUrl) {
      this.baseUrl = baseUrl
    }
  }

  // Test/fallback path: a statically supplied bearer token.
  setAccessToken(token: string) {
    this.accessToken = token
  }

  // App path (ADR-015): Clerk's getToken(), wired by <ApiAuthBridge>. Clerk
  // returns a fresh short-lived session JWT on every call, so there is no
  // refresh cycle for ApiService to manage — a 401 is a real 401.
  setTokenGetter(getter: TokenGetter | undefined) {
    this.tokenGetter = getter
  }

  setBaseUrl(url: string) {
    this.baseUrl = url
  }

  isAccountDisabled(): boolean {
    return this.accountDisabled
  }

  // Calls listener when the account turns out to be disabled; returns the
  // unsubscribe.
  onAccountDisabled(listener: () => void): () => void {
    this.disabledListeners.add(listener)
    return () => this.disabledListeners.delete(listener)
  }

  private markAccountDisabled() {
    if (this.accountDisabled) return
    this.accountDisabled = true
    this.disabledListeners.forEach((listener) => listener())
  }

  private async authToken(logErrors: boolean): Promise<string> {
    if (this.tokenGetter) {
      try {
        return (await this.tokenGetter()) || ''
      } catch (error) {
        if (logErrors) console.error('Clerk getToken failed:', error)
        return ''
      }
    }
    return this.accessToken
  }

  private async makeRequest<T>(
    endpoint: string,
    options: RequestInit = {},
    { logErrors = true, requireToken = false, allowNoContent = false } = {}
  ): Promise<ApiResponse<T>> {
    if (options.signal?.aborted) return { success: false }
    if (this.accountDisabled) {
      return { success: false, error: ACCOUNT_DISABLED_MESSAGE }
    }
    let status: number | undefined
    let reason: string | undefined
    let subscriptionId: string | undefined
    let code: string | undefined
    let upgrade: true | undefined
    let membershipEndReason: string | undefined
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        // The server files reading statistics under the user's own calendar
        // day, which only the client knows (ADR-029 Decision 7a). Sent on
        // every request, not just the stats ones: a word looked up from
        // /lookup counts too, and a header that is only sometimes present is
        // a header that is sometimes wrong.
        'X-Enx-Tz-Offset': String(-new Date().getTimezoneOffset()),
        ...((options.headers as Record<string, string>) || {}),
      }

      const token = await this.authToken(logErrors)
      // Token acquisition can outlive the account that started the request.
      if (options.signal?.aborted || (requireToken && !token)) {
        return { success: false }
      }
      if (token) {
        headers['Authorization'] = `Bearer ${token}`
      }

      const response = await fetch(`${this.baseUrl}${endpoint}`, {
        ...options,
        headers,
      }).catch((error) => {
        if (logErrors) console.error('API request got no answer:', error)
        throw new Error(UNREACHABLE_MESSAGE)
      })

      if (options.signal?.aborted) return { success: false }
      if (!response.ok) {
        status = response.status
        const errorBody = await response.json().catch(() => null)
        if (options.signal?.aborted) return { success: false }
        if (typeof errorBody?.reason === 'string') reason = errorBody.reason
        if (typeof errorBody?.subscriptionId === 'string')
          subscriptionId = errorBody.subscriptionId
        if (typeof errorBody?.code === 'string') code = errorBody.code
        if (typeof errorBody?.membershipEndReason === 'string') {
          membershipEndReason = errorBody.membershipEndReason
        }
        if (errorBody?.upgrade === true) upgrade = true
        const friendly = apiErrorMessage(response.status, errorBody)
        if (friendly) {
          throw new Error(friendly)
        }
        if (isAccountDisabled(response.status, errorBody)) {
          this.markAccountDisabled()
        }
        if (isEmailRequired(response.status, errorBody)) {
          throw new Error(EMAIL_REQUIRED_MESSAGE)
        }
        const message =
          errorBody?.error ||
          errorBody?.message ||
          `HTTP ${response.status}: ${response.statusText}`
        throw new Error(message)
      }

      if (allowNoContent && response.status === 204) return { success: true }
      const data = await response.json()
      return {
        success: true,
        data,
      }
    } catch (error) {
      if (logErrors) console.error('API request failed:', error)
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
        status,
        ...(reason !== undefined && { reason }),
        ...(subscriptionId !== undefined && { subscriptionId }),
        ...(code !== undefined && { code }),
        ...(upgrade !== undefined && { upgrade }),
        ...(membershipEndReason !== undefined && { membershipEndReason }),
      }
    }
  }

  async getMe(): Promise<ApiResponse<MeWithBeta>> {
    return this.makeRequest('/api/me')
  }

  // Closed-beta invite link (ADR-102): the read-only preview, and the claim.
  // A refusal on claim comes back as a failure whose `code` is the state.
  async getBetaInvite(
    token: string
  ): Promise<ApiResponse<BetaInviteWithExpiry>> {
    return this.makeRequest(`/api/beta/invites/${encodeURIComponent(token)}`)
  }

  // The public preview (ADR-115): link-level state only, no sign-in needed.
  async getBetaInvitePreview(
    token: string
  ): Promise<ApiResponse<BetaInviteWithExpiry>> {
    return this.makeRequest(
      `/api/beta/invite-previews/${encodeURIComponent(token)}`
    )
  }

  async claimBetaInvite(token: string): Promise<ApiResponse<BetaClaimData>> {
    return this.makeRequest(
      `/api/beta/invites/${encodeURIComponent(token)}/claim`,
      { method: 'POST' }
    )
  }

  // Deletes the signed-in user's account for good (ADR-062), confirmed by
  // typing DELETE; the typed string goes as is, the server trims it. A
  // refusal (an active subscription, a mismatched word) comes back as a
  // failure with the server's message.
  async deleteMyAccount(
    confirmation: string
  ): Promise<ApiResponse<{ success: boolean }>> {
    return this.makeRequest('/api/me', {
      method: 'DELETE',
      body: JSON.stringify({ confirmation }),
    })
  }

  // Per-user settings kept on the server (ADR-044); the extension reads and
  // writes the same ones. PUT answers with the full set, like GET.
  async getPreferences(): Promise<ApiResponse<PreferencesData>> {
    return this.makeRequest('/api/me/preferences')
  }

  async updatePreferences(
    changes: PreferenceChanges
  ): Promise<ApiResponse<PreferencesData>> {
    return this.makeRequest('/api/me/preferences', {
      method: 'PUT',
      body: JSON.stringify(changes),
    })
  }

  async getVersion(): Promise<ApiResponse<VersionData>> {
    return this.makeRequest('/api/version')
  }

  // Reading statistics (ADR-028). Neither endpoint looks up a word, calls a
  // model or touches credits, so both sit outside ADR-018's metering seam.
  async getStatsOverview(): Promise<ApiResponse<StatsOverview>> {
    return this.makeRequest(`/api/stats/overview?date=${localDate()}`)
  }

  async getStatsSeries(
    period: StatsPeriod,
    from: string,
    to: string
  ): Promise<ApiResponse<StatsSeries>> {
    const params = new URLSearchParams({ period, from, to })
    return this.makeRequest(`/api/stats/series?${params}`)
  }

  // Admin dictionary maintenance (ADR-021). Each of these hits a dedicated
  // admin-only endpoint (RequireAdmin) that returns the raw table row — no
  // metering, no words/ECDICT merge, no backfill.
  async adminGetWord(word: string): Promise<ApiResponse<AdminWordRow>> {
    return this.makeRequest(`/api/admin/words/${encodeURIComponent(word)}`)
  }

  async adminGetEcdict(word: string): Promise<ApiResponse<AdminEcdictRow>> {
    return this.makeRequest(`/api/admin/ecdict/${encodeURIComponent(word)}`)
  }

  async adminSyncWordFromEcdict(
    word: string
  ): Promise<
    ApiResponse<{ success: boolean; matchedBy: string; word: AdminWordRow }>
  > {
    return this.makeRequest(
      `/api/admin/words/${encodeURIComponent(word)}/sync-from-ecdict`,
      { method: 'POST' }
    )
  }

  // Replaces the definition of a words row and records the edit (ADR-045). An
  // AI-made row an admin has edited stops being hidden from users who can't
  // use AI, so saving it unchanged is how an admin approves it.
  async adminEditWord(
    word: string,
    chinese: string,
    pronunciation: string
  ): Promise<ApiResponse<{ success: boolean; word: AdminWordRow }>> {
    return this.makeRequest(`/api/admin/words/${encodeURIComponent(word)}`, {
      method: 'PUT',
      body: JSON.stringify({ chinese, pronunciation }),
    })
  }

  // The review queue: AI-made definitions no admin has edited yet
  // (reviewed=false), or the ones already edited or approved.
  async adminListAiWords(
    reviewed: boolean,
    limit: number,
    offset: number
  ): Promise<ApiResponse<AdminAiWordsPage>> {
    const params = new URLSearchParams({
      reviewed: String(reviewed),
      limit: String(limit),
      offset: String(offset),
    })
    return this.makeRequest(`/api/admin/ai-words?${params}`)
  }

  // AI candidate definitions (ADR-091): AI answers kept out of `words` until an
  // admin approves them. Busiest first.
  async adminListAiCandidates(
    status: 'pending' | 'rejected',
    limit: number,
    offset: number
  ): Promise<ApiResponse<AdminAiCandidatesPage>> {
    const params = new URLSearchParams({
      status,
      limit: String(limit),
      offset: String(offset),
    })
    return this.makeRequest(`/api/admin/ai-candidates?${params}`)
  }

  async adminReviewAiCandidate(
    word: string,
    action: 'approve' | 'reject' | 'unreject'
  ): Promise<ApiResponse<{ ok: boolean; created?: boolean }>> {
    return this.makeRequest(
      `/api/admin/ai-candidates/${encodeURIComponent(word)}/${action}`,
      { method: 'POST' }
    )
  }

  // The feedback queue (ADR-076): an empty kind or status matches all.
  async adminListFeedback(query: {
    kind: FeedbackKind | ''
    status: FeedbackStatus | ''
    limit: number
    offset: number
  }): Promise<ApiResponse<AdminFeedbackPage>> {
    const params = new URLSearchParams({
      limit: String(query.limit),
      offset: String(query.offset),
    })
    if (query.kind) params.set('kind', query.kind)
    if (query.status) params.set('status', query.status)
    return this.makeRequest(`/api/admin/feedback?${params}`)
  }

  // Written feedback from "Send feedback" (ADR-076). The server re-cleans the
  // URL; an empty one is sent as is.
  async submitFeedback(
    feedback: FeedbackSubmission
  ): Promise<ApiResponse<{ success: boolean; recorded: boolean }>> {
    return this.makeRequest('/api/feedback', {
      method: 'POST',
      body: JSON.stringify({
        kind: 'text',
        url: feedback.url,
        text: feedback.text,
        context: feedback.context,
        details: {},
      }),
    })
  }

  async adminResolveFeedback(
    id: string
  ): Promise<ApiResponse<{ success: boolean }>> {
    return this.makeRequest(`/api/admin/feedback/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'resolved' }),
    })
  }

  // Article choices grouped by host + selector (ADR-073); an empty status
  // matches all.
  async adminListArticleChoiceGroups(query: {
    status: FeedbackStatus | ''
    limit: number
    offset: number
  }): Promise<ApiResponse<ArticleChoiceGroupPage>> {
    const params = new URLSearchParams({
      limit: String(query.limit),
      offset: String(query.offset),
    })
    if (query.status) params.set('status', query.status)
    return this.makeRequest(`/api/admin/feedback/article-choices?${params}`)
  }

  // Resolves every record in the group, whatever its status.
  async adminResolveArticleChoiceGroup(
    host: string,
    selector: string
  ): Promise<ApiResponse<{ success: boolean; resolved: number }>> {
    return this.makeRequest('/api/admin/feedback/article-choices/resolve', {
      method: 'POST',
      body: JSON.stringify({ host, selector }),
    })
  }

  // Counts per weekly sign-up cohort, from sign-up to first payment.
  async adminGetFunnel(): Promise<ApiResponse<AdminFunnelPage>> {
    return this.makeRequest('/api/admin/funnel')
  }

  // Beta programs, invite links and memberships (ADR-102 Decision 7).
  async adminListBetaPrograms(): Promise<
    ApiResponse<{
      success: boolean
      programs: AdminBetaProgram[]
      default_join_credits: number | null
    }>
  > {
    return this.makeRequest('/api/admin/beta/programs')
  }

  async adminCreateBetaProgram(
    name: string,
    joinCredits: number,
    endsAt: number,
    joinCreditsExpiry: JoinCreditsExpiry
  ): Promise<ApiResponse<{ success: boolean; program: AdminBetaProgram }>> {
    return this.makeRequest('/api/admin/beta/programs', {
      method: 'POST',
      body: JSON.stringify({
        name,
        join_credits: joinCredits,
        ends_at: endsAt,
        join_credits_expiry: joinCreditsExpiry,
      }),
    })
  }

  async adminExtendBetaProgram(
    id: number,
    endsAt: number
  ): Promise<ApiResponse<{ success: boolean; program: AdminBetaProgram }>> {
    return this.makeRequest(`/api/admin/beta/programs/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ ends_at: endsAt }),
    })
  }

  async adminEndBetaProgram(
    id: number
  ): Promise<ApiResponse<{ success: boolean; program: BetaProgram }>> {
    return this.makeRequest(`/api/admin/beta/programs/${id}/end`, {
      method: 'POST',
    })
  }

  async adminArchiveBetaProgram(
    id: number
  ): Promise<ApiResponse<{ success: boolean; program: AdminBetaProgram }>> {
    return this.makeRequest(`/api/admin/beta/programs/${id}/archive`, {
      method: 'POST',
    })
  }

  async adminRestoreBetaProgram(
    id: number
  ): Promise<ApiResponse<{ success: boolean; program: AdminBetaProgram }>> {
    return this.makeRequest(`/api/admin/beta/programs/${id}/restore`, {
      method: 'POST',
    })
  }

  async adminListBetaLinks(
    programId: number
  ): Promise<ApiResponse<{ success: boolean; links: BetaLink[] }>> {
    return this.makeRequest(`/api/admin/beta/programs/${programId}/links`)
  }

  async adminCreateBetaLink(
    programId: number,
    body: BetaLinkInput
  ): Promise<ApiResponse<{ success: boolean; link: BetaLink }>> {
    return this.makeRequest(`/api/admin/beta/programs/${programId}/links`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
  }

  async adminRevokeBetaLink(
    id: number
  ): Promise<ApiResponse<{ success: boolean; link: BetaLink }>> {
    return this.makeRequest(`/api/admin/beta/links/${id}/revoke`, {
      method: 'POST',
    })
  }

  async adminListBetaMembers(
    programId: number
  ): Promise<ApiResponse<{ success: boolean; members: BetaMember[] }>> {
    return this.makeRequest(`/api/admin/beta/programs/${programId}/members`)
  }

  async adminRemoveBetaMember(
    id: number
  ): Promise<ApiResponse<{ success: boolean }>> {
    return this.makeRequest(`/api/admin/beta/members/${id}/remove`, {
      method: 'POST',
    })
  }

  // The users page (ADR-049 Decision 11): search by email, sort, page.
  async adminListUsers(query: {
    q: string
    sort: AdminUserSort
    limit: number
    offset: number
  }): Promise<ApiResponse<AdminUsersPage>> {
    const params = new URLSearchParams({
      q: query.q,
      sort: query.sort,
      limit: String(query.limit),
      offset: String(query.offset),
    })
    return this.makeRequest(`/api/admin/users?${params}`)
  }

  async adminGetUser(id: string): Promise<ApiResponse<AdminUserDetail>> {
    return this.makeRequest(`/api/admin/users/${encodeURIComponent(id)}`)
  }

  // One page of the user's credit ledger, newest first; `before` is the
  // previous page's `next`.
  async adminListUserTransactions(
    id: string,
    before: string,
    direction: CreditDirection = ''
  ): Promise<ApiResponse<AdminLedgerPage>> {
    return this.makeRequest(
      `/api/admin/users/${encodeURIComponent(id)}/transactions?${ledgerParams(before, direction)}`
    )
  }

  // The admin's account actions (ADR-062): sign the user out everywhere,
  // disable or re-enable them.
  async adminUserAction(
    id: string,
    action: AdminUserAction
  ): Promise<ApiResponse<{ success: boolean }>> {
    return this.makeRequest(
      `/api/admin/users/${encodeURIComponent(id)}/${action}`,
      { method: 'POST' }
    )
  }

  // Deletes the account; resetTrial (test accounts only) also lets the email
  // get the sign-up trial again.
  async adminDeleteUser(
    id: string,
    options: { resetTrial: boolean }
  ): Promise<ApiResponse<{ success: boolean }>> {
    const query = options.resetTrial ? '?resetTrial=true' : ''
    return this.makeRequest(
      `/api/admin/users/${encodeURIComponent(id)}${query}`,
      { method: 'DELETE' }
    )
  }

  // Admin grant / deduction (ADR-049 Decisions 2-3), both from the top-up
  // pool; the reason is kept on the ledger row.
  async adminAdjustCredits(
    direction: 'grant' | 'deduct',
    body: AdminCreditAdjustment
  ): Promise<ApiResponse<{ success: boolean; balance: number }>> {
    return this.makeRequest(`/api/admin/credits/${direction}`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
  }

  // The Word Lookup page's read: one word, with its base form.
  async dictionaryEntries(
    word: string,
    explanationLanguage?: ExplanationLanguage
  ): Promise<ApiResponse<unknown>> {
    return requestDictionaryEntries(
      [word],
      async (method, path, body) => {
        const result = await this.makeRequest<unknown>(path, { method, body })
        return {
          ...result,
          networkError:
            result.status === undefined && result.error === UNREACHABLE_MESSAGE,
        }
      },
      explanationLanguage,
      true
    )
  }

  // The AI word fallback's second request (ADR-045, ADR-145): defines a word
  // the dictionaries lack. Answers 200 {found, word}, or 402, 429 or 502 with
  // the server's own message.
  async aiWord(
    word: string,
    explanationLanguage?: ExplanationLanguage
  ): Promise<ApiResponse<unknown>> {
    return this.makeRequest('/api/dictionary/ai-word', {
      method: 'POST',
      body: JSON.stringify({ word, explanationLanguage }),
    })
  }

  // Records one lookup, charges daily quota and returns the server's query
  // count and known state (ADR-079). Never retried by the caller.
  async recordWordLookup(
    wordId: string
  ): Promise<ApiResponse<WordLookupRecord>> {
    return this.makeRequest('/api/me/word-lookups', {
      method: 'POST',
      body: JSON.stringify({ wordId }),
    })
  }

  // Resolves the default human pronunciation recording for an exact spoken form
  // (ADR-168). Sends only `{ word }` and forwards the caller's abort signal.
  async pronunciationRecording(
    word: string,
    signal?: AbortSignal
  ): Promise<ApiResponse<unknown>> {
    return this.makeRequest('/api/pronunciation/recording', {
      method: 'POST',
      body: JSON.stringify({ word }),
      ...(signal ? { signal } : {}),
    })
  }

  // Admin-only (ADR-021): drops the shared words row and every user's review
  // row for it; the next lookup re-fills the word from ECDICT.
  async deleteWord(
    word: string
  ): Promise<ApiResponse<{ success: boolean; deleted: boolean }>> {
    return this.makeRequest(`/api/admin/words/${encodeURIComponent(word)}`, {
      method: 'DELETE',
    })
  }

  async getBillingMe(): Promise<ApiResponse<BillingMeData>> {
    return this.makeRequest('/api/billing/me')
  }

  // The signed-in user's own credit history, newest first (ADR-063).
  async listCreditTransactions(
    before: string,
    direction: CreditDirection
  ): Promise<ApiResponse<CreditTransactionPage>> {
    return this.makeRequest(
      `/api/me/credits/transactions?${ledgerParams(before, direction)}`
    )
  }

  async createSubscriptionCheckout(
    plan: SubscriptionPlan
  ): Promise<ApiResponse<CheckoutSessionData>> {
    return this.makeRequest('/api/billing/checkout/subscription', {
      method: 'POST',
      body: JSON.stringify({ plan }),
    })
  }

  async createTopupCheckout(
    tier: TopupTier
  ): Promise<ApiResponse<CheckoutSessionData>> {
    return this.makeRequest('/api/billing/checkout/topup', {
      method: 'POST',
      body: JSON.stringify({ tier }),
    })
  }

  // Sends a billing-support message about a blocked subscription. A repeated
  // submission answers with the first request, which still stands. A 200
  // without the stored request counts as a failure.
  async submitBillingSupport(
    subscriptionId: string,
    message: string
  ): Promise<ApiResponse<BillingSupportAnswer>> {
    const resp = await this.makeRequest<unknown>('/api/billing/support', {
      method: 'POST',
      body: JSON.stringify({ subscriptionId, message }),
    })
    if (!resp.success)
      return { success: false, error: resp.error, status: resp.status }
    const answer = parseBillingSupportAnswer(resp.data)
    if (!answer)
      return { success: false, error: BILLING_SUPPORT_FAILED_MESSAGE }
    return { success: true, data: answer }
  }

  async createPortalSession(): Promise<ApiResponse<CheckoutSessionData>> {
    return this.makeRequest('/api/billing/portal', { method: 'POST' })
  }

  // Opens Stripe's plan-change confirmation (or the Portal home when Stripe
  // already holds a change) for a subscribed user (#424). A 409 carries a
  // `reason` (and, for a conflict, maybe a `subscriptionId`) on the response.
  async createPlanChangeSession(
    plan: SubscriptionPlan
  ): Promise<ApiResponse<CheckoutSessionData>> {
    return this.makeRequest('/api/billing/portal/plan-change', {
      method: 'POST',
      body: JSON.stringify({ tier: plan }),
    })
  }

  // Invite links (ADR-051): the user's code and how their invites are doing.
  async getReferralMe(): Promise<ApiResponse<ReferralMeData>> {
    return this.makeRequest('/api/referral/me')
  }

  // Claims an invite; a refusal (409) comes back as a failure with the
  // server's message.
  async claimReferral(code: string): Promise<ApiResponse<ReferralClaimData>> {
    return this.makeRequest('/api/referral/claim', {
      method: 'POST',
      body: JSON.stringify({ code }),
    })
  }

  // Needs no sign-in: what an invitee gets, for the landing page.
  async getReferralOffer(): Promise<ApiResponse<ReferralOffer>> {
    return this.makeRequest('/api/referral/offer')
  }

  // Rephrase Chinese / mixed / rough English into idiomatic workplace
  // American English (ADR-012). Billed by actual token usage.
  async rephrase(input: string): Promise<ApiResponse<RephraseData>> {
    return this.makeRequest<RephraseData>('/api/rephrase', {
      method: 'POST',
      body: JSON.stringify({ input }),
    })
  }

  // Reader "paste text" documents (ADR-022). Length (20,000 chars) and the
  // 50-document-per-user cap are enforced server-side; this client sends
  // whatever it's given and surfaces the backend's rejection message.
  async createReaderDocument(
    content: string
  ): Promise<ApiResponse<{ id: string }>> {
    return this.makeRequest('/api/reader/documents', {
      method: 'POST',
      body: JSON.stringify({ content }),
    })
  }

  async listMyWords(params: {
    status: WordListStatus
    sort?: WordListSort
    q?: string
    limit?: number
    offset?: number
  }): Promise<ApiResponse<WordListPage>> {
    const query = new URLSearchParams({ status: params.status })
    if (params.sort) query.set('sort', params.sort)
    if (params.q) query.set('q', params.q)
    if (params.limit !== undefined) query.set('limit', String(params.limit))
    if (params.offset !== undefined) query.set('offset', String(params.offset))
    return this.makeRequest(`/api/me/words?${query}`)
  }

  // Puts the word back to never looked up. Removing a word that is not on
  // the list succeeds too, so a retry is safe.
  async removeMyWord(
    english: string
  ): Promise<ApiResponse<{ success: boolean }>> {
    return this.makeRequest(`/api/me/words/${encodeURIComponent(english)}`, {
      method: 'DELETE',
    })
  }

  // Marks the word known (PUT) or learning again (DELETE), the same
  // idempotent endpoint the extension uses (#133).
  async setWordKnown(
    english: string,
    known: boolean
  ): Promise<ApiResponse<MarkedWord>> {
    return this.makeRequest(
      `/api/me/words/${encodeURIComponent(english)}/known`,
      { method: known ? 'PUT' : 'DELETE' }
    )
  }

  async listSavedPages(): Promise<ApiResponse<{ pages: SavedPage[] }>> {
    return this.makeRequest('/api/saved-pages')
  }

  getReviewSession(signal: AbortSignal) {
    return this.makeRequest<ReviewSession>(
      '/api/me/review/session',
      { signal, cache: 'no-store' },
      { logErrors: false, requireToken: true }
    )
  }

  answerReview(wordId: string, rating: ReviewRating, signal: AbortSignal) {
    return this.makeRequest<ReviewAnswer>(
      '/api/me/review/answers',
      { method: 'POST', body: JSON.stringify({ wordId, rating }), signal },
      { logErrors: false, requireToken: true }
    )
  }

  async listReadingPositions(
    signal: AbortSignal
  ): Promise<ApiResponse<{ positions: ReadingPosition[] }>> {
    return this.makeRequest(
      '/api/reading-positions',
      { method: 'GET', signal, cache: 'no-store' },
      // Even a JSON parse error can contain part of a private reading anchor.
      { logErrors: false }
    )
  }

  async listPinnedSentences(signal: AbortSignal) {
    return this.makeRequest<{ pins: PinnedSentence[] }>(
      '/api/pinned-sentences',
      { signal, cache: 'no-store' },
      // A response or JSON parse error can include private pin data.
      { logErrors: false, requireToken: true }
    )
  }

  async deletePinnedSentence(id: string, signal: AbortSignal) {
    return this.makeRequest<void>(
      `/api/pinned-sentences/${encodeURIComponent(id)}`,
      { method: 'DELETE', signal },
      { logErrors: false, requireToken: true, allowNoContent: true }
    )
  }

  async updateSavedPageTitle(
    id: string,
    title: string
  ): Promise<ApiResponse<{ page: SavedPage }>> {
    return this.makeRequest(`/api/saved-pages/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    })
  }

  async deleteSavedPage(
    id: string
  ): Promise<ApiResponse<{ success: boolean }>> {
    return this.makeRequest(`/api/saved-pages/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    })
  }

  async listReaderDocuments(): Promise<
    ApiResponse<{ documents: ReaderDocumentSummary[] }>
  > {
    return this.makeRequest('/api/reader/documents')
  }

  async getReaderDocument(id: string): Promise<ApiResponse<ReaderDocument>> {
    return this.makeRequest(`/api/reader/documents/${encodeURIComponent(id)}`)
  }

  // Replaces a saved document's content in place and resets its 7-day TTL
  // (ADR-022 Addendum: this is what "Edit" on an already-saved document
  // does -- as opposed to createReaderDocument, which always makes a new
  // document).
  async updateReaderDocument(
    id: string,
    content: string
  ): Promise<ApiResponse<ReaderDocument>> {
    return this.makeRequest(`/api/reader/documents/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify({ content }),
    })
  }

  // One UUID identifies a document from its first local draft onward.
  async saveReaderDocument(
    id: string,
    content: string,
    version: number
  ): Promise<ApiResponse<{ id: string; version: number }>> {
    return this.makeRequest(`/api/reader/documents/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify({ content, version }),
    })
  }

  async deleteReaderDocument(
    id: string
  ): Promise<ApiResponse<{ success: boolean }>> {
    return this.makeRequest(`/api/reader/documents/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    })
  }
}

export const apiService = new ApiService()
