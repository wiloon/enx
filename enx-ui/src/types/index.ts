export interface User {
  username: string
  email?: string
  status?: string
  isLoggedIn: boolean
}

export interface AuthResponse {
  user: User
  sessionId: string
  session_id?: string
  status?: string
  token?: string
}

export interface ApiResponse<T = unknown> {
  success: boolean
  data?: T
  error?: string
  message?: string
  // The HTTP status of a non-2xx answer; absent when no answer came back.
  status?: number
  // Machine-readable cause and blocking subscription of a non-2xx answer, when
  // the body carries them as strings (the plan-change 409s, #424).
  reason?: string
  subscriptionId?: string
  // The error code of a non-2xx body (e.g. lookup_quota_exceeded), when it is
  // a string, and the server's flag that the user is a confirmed free-tier
  // user who can upgrade, when it is exactly `true`.
  code?: string
  upgrade?: true
  // Closed-beta claim refusal. Copied only when the non-2xx body sends a
  // string. Exact "removed" is a membership that ended as removed.
  membershipEndReason?: string
}

// Answer of POST /api/me/word-lookups (ADR-079).
export interface WordLookupRecord {
  queryCount: number
  known: boolean
}

export type Sense = {
  pos: string
  gloss: string
  example?: string
}

// The language word explanations come in (ADR-129).
export type ExplanationLanguage = 'zh-Hans' | 'en'

export interface WordData {
  Id: string
  Key: string
  English: string
  Pronunciation: string
  Chinese: string
  LoadCount: number
  Known: boolean
  WordType: number
  // Which source answered the lookup GET (ADR-040): "local", "ecdict",
  // "miss", "timeout" or "error". Absent from an older API, and other
  // values may arrive from a newer one.
  Source?: string
  // The language this definition was answered in (ADR-133).
  ExplanationLanguage?: ExplanationLanguage
  // English-English fields (ADR-133); empty / absent in zh-Hans answers.
  Senses?: Sense[]
  LemmaNote?: string
  // The base form a lookup accepts, in either language (ADR-079 Decision 1).
  Lemma?: string
  PronunciationUS?: string
  PronunciationUK?: string
}

// Mirrors GET /api/billing/me (enx-api/billing/handler.go Me). Status is
// Stripe's raw subscription.status string (e.g. "active", "trialing",
// "past_due", "incomplete", "unpaid", "canceled"), or "none" for a user who
// never subscribed. Other Stripe values can arrive too, so it stays a string.
export interface BillingSubscription {
  status: string
  plan: string
  currentPeriodEnd: number
}

export interface BillingCredits {
  subscriptionBalance: number
  topupBalance: number
  // The sign-up trial (ADR-048): 0 once spent or expired.
  trialBalance: number
  // Unix seconds; null for an account that never had a trial.
  trialExpiresAt: number | null
}

export interface BillingMeData {
  subscription: BillingSubscription
  credits: BillingCredits
}

// Invite links (ADR-051), mirroring enx-api handlers/referral.go. Times are
// Unix seconds.
export interface ReferralPendingReward {
  amount: number
  dueAt: number
}

// GET /api/referral/me
export interface ReferralMeData {
  code: string
  link: string
  invited: number
  paid: number
  pendingRewards: ReferralPendingReward[]
  totalEarned: number
}

// POST /api/referral/claim. bonus 0 and trialExpiresAt null when the invitee
// bonus is switched off.
export interface ReferralClaimData {
  bonus: number
  trialExpiresAt: number | null
}

// GET /api/referral/offer: what an invitee gets, for the landing page.
export interface ReferralOffer {
  credits: number
  days: number
}

// GET/PUT /api/me/preferences (enx-api preferences, ADR-044). `value` is the
// user's explicit choice (null = unset, the default applies); `effective` is
// what the server acts on, with the default and the user's entitlement
// applied -- show it, never recompute it; `editable` is whether the user may
// change it (false for a user who can't use AI at all).
export interface PreferenceView<T = boolean> {
  value: T | null
  effective: T
  editable: boolean
}

export type PreferenceKey =
  | 'aiWordFallback'
  | 'aiWordFallbackNoticeAck'
  // ADR-047: written by /welcome, never shown on the settings page.
  | 'onboardingCompleted'

// Enum preferences (ADR-129, ADR-157). Plain strings: the server may
// hold a value this build doesn't know.
export type ExplanationLanguageView = PreferenceView<string>

export type PreferencesData = Record<PreferenceKey, PreferenceView> & {
  // Missing from an older server's response.
  explanationLanguageSwitch?: PreferenceView
  explanationLanguage?: ExplanationLanguageView
  onboardingOutcome?: PreferenceView<string>
  homeOnboardingChecklistDismissed?: PreferenceView
}

// A partial update: null returns the key to its default.
export type PreferenceChanges = Partial<
  Record<PreferenceKey, boolean | null>
> & {
  explanationLanguageSwitch?: boolean | null
  explanationLanguage?: string | null
  onboardingOutcome?: 'skipped' | 'completed' | null
  homeOnboardingChecklistDismissed?: boolean | null
}

export interface CheckoutSessionData {
  url: string
}

// Mirrors POST /api/rephrase (enx-api aitranslate RephraseHandler, ADR-012).
// The idiomatic rendering plus 1-2 alternatives at different registers and
// 0-4 Chinese learning notes. Notes are Chinese by design (learning content);
// everything else is English UI copy.
export interface RephraseAlternative {
  text: string
  register: string
}

export interface RephraseData {
  idiomatic: string
  alternatives: RephraseAlternative[]
  notes: string[]
}

// A build's version: enx-api's GET /api/version (GetVersionSimple, stamped via
// ldflags), or enx-ui's own, baked into its image (lib/buildVersion.ts).
export interface VersionData {
  version: string
  commit: string
  build_time: string
}

// GET /api/me (enx-api GetMe). isAdmin reflects the server's effective admin
// allowlist (ADR-021) and is the only signal the UI uses to decide whether
// to show the admin navigation.
export interface MeData {
  id: string
  name: string
  email: string
  status: string
  isAdmin: boolean
  // Empty when Clerk sent no picture; then the UI shows initials.
  avatarUrl: string
  // RFC 3339, UTC.
  createdAt: string
  // Names of the closed-beta programs the user is an active member of
  // (ADR-102); empty when none.
  betaPrograms: string[]
}

// GET /api/admin/words/:word (ADR-021): the raw words-table row, tombstones
// (deletedAt) included. `found` is false when the word is not in the table.
export interface AdminWordRow {
  found: boolean
  id?: string
  english?: string
  chinese?: string
  pronunciation?: string
  loadCount?: number
  createdAt?: number
  updatedAt?: number
  deletedAt?: number | null
  // Where the definition first came from, and when an admin last edited or
  // approved it (absent = never) -- ADR-045. An AI row no admin has edited is
  // hidden from users who can't use AI.
  source?: 'ecdict' | 'ai'
  adminEditedAt?: number | null
  // AI rows only: the model's own 0-10 confidence and the prompt version.
  aiQuality?: number
  aiPromptVersion?: string
  // Users who have the word in their vocabulary, and the lookups they made of
  // it. loadCount above is not maintained and is always 0; these are real.
  users?: number
  lookups?: number
}

// GET /api/admin/ai-words (ADR-045): the AI-made definitions waiting for an
// admin, busiest first. `total` counts every match, not just this page.
export interface AdminAiWordsPage {
  words: AdminWordRow[]
  total: number
}

// One AI candidate definition (ADR-091): an AI answer not written to `words`,
// kept for an admin to approve or reject. Times are Unix milliseconds.
export interface AdminAiCandidate {
  english: string
  chinese: string
  quality: number
  promptVersion: string
  status: 'pending' | 'rejected'
  hitCount: number
  firstHitAt: number
  lastHitAt: number
}

// GET /api/admin/ai-candidates: hit count desc; `total` counts every match.
export interface AdminAiCandidatesPage {
  candidates: AdminAiCandidate[]
  total: number
}

// GET /api/admin/ecdict/:word (ADR-021): the matched ECDICT stardict row plus
// which fallback strategy hit ("exact" | "sw"; "exact" is case-insensitive,
// stardict.word being COLLATE NOCASE). No exchange reverse lookup (#959).
export interface AdminEcdictRow {
  found: boolean
  matchedBy?: string
  word?: string
  sw?: string
  phonetic?: string
  translation?: string
  exchange?: string
}

// GET /api/admin/users (ADR-049 Decision 11). Balances and totals are
// credits; money amounts stay in Stripe. Times are RFC 3339 UTC.
export type AdminUserSort = 'created' | 'last_login' | 'balance'

export interface AdminUserSummary {
  id: string
  email: string
  name: string
  // users.status: 'active', or 'disabled' by an admin (ADR-062).
  status: string
  createdAt: string | null
  lastLoginAt: string | null
  plan: string
  subscriptionStatus: string
  balances: {
    subscription: number
    topup: number
    // 0 once the trial has expired.
    trial: number
    trialExpiresAt: string | null
    total: number
  }
  totals: {
    paid: number
    gifted: number
    trial: number
    consumed: number
    clawedBack: number
  }
  hadClawback: boolean
}

export interface AdminUserListRow extends AdminUserSummary {
  loginUserId?: string
  // First recorded registration method when the list row has one (ADR-176).
  // Absent for Clerk, historic rows and older APIs.
  registrationMethod?: string
}

export interface AdminUsersPage {
  users: AdminUserListRow[]
  total: number
}

// GET /api/admin/funnel: counts per weekly sign-up cohort. A windowed step is
// null until the week is old enough to measure it.
export interface AdminFunnelCohort {
  weekStart: string
  signedUp: number
  firstLookup: number
  threeLookupDays: number | null
  week2: number | null
  week4: number | null
  firstAiCall: number
  trialEnded: number
  firstPayment: number
}

export interface AdminFunnelPage {
  // Newest first.
  cohorts: AdminFunnelCohort[]
}

// The admin beta endpoints (ADR-102 Decision 7). Times are Unix milliseconds,
// null while unset.
export interface BetaProgram {
  id: number
  name: string
  created_at: number
  ended_at: number | null
}

export type BetaLinkState = string

export interface BetaLink {
  id: number
  program_id: number
  token: string
  state: BetaLinkState
  max_claims: number
  claim_count: number
  allowed_email: string
  expires_at: number | null
  revoked_at: number | null
  created_at: number
}

export interface BetaMember {
  id: number
  program_id: number
  user_id: string
  email: string
  credits_granted: number
  started_at: number
  ended_at: number | null
  end_reason: string
}

export interface BetaLinkInput {
  max_claims: number
  allowed_email?: string
  expires_at?: number
}

// GET /api/admin/users/:id
export interface AdminUserDetail {
  user: AdminUserSummary & {
    stripeCustomerId: string
    stripeDashboardUrl: string
  }
  // The last 30 UTC days, oldest first, zero-filled.
  dailyLookups: { date: string; count: number }[]
  // Last 30 days, most spent first.
  aiSpend: { feature: string; credits: number }[]
  // Every closed-beta membership (ADR-102), ended ones included. The end
  // fields are null while the membership is active. Times are RFC 3339.
  betaMemberships: AdminBetaMembership[]
}

// GET /api/beta/invites/:token (ADR-102): always HTTP 200 for a decided
// state. `programName` and `credits` come with a state that names a program.
export interface BetaInvitePreview {
  state: string
  programName?: string
  credits?: number
}

// POST /api/beta/invites/:token/claim, on success.
export interface BetaClaimData {
  creditsGranted: number
  // Effective beta pool expiry in Unix seconds. Older servers omit it.
  creditsExpireAt?: number | null
  membership: {
    id: string
    programName: string
    creditsGranted: number
    startedAt: number
  }
}

export interface AdminBetaMembership {
  programId: string
  program: string
  startedAt: string
  endedAt: string | null
  endReason: string | null
  creditsGranted: number
}

// GET /api/admin/users/:id/transactions, newest first. `next` is the cursor
// for the following page, '' on the last one.
// GET /api/me/credits/transactions (ADR-063): one row of the user's own
// credit history. Codes only; src/lib/creditHistory.ts labels them.
export interface CreditTransaction {
  createdAt: string
  type: string
  feature: string
  amount: number
  // All three pools after the row; null on rows older than the column.
  totalBalanceAfter: number | null
  // Sent only on GRANT_ADMIN / DEDUCT_ADMIN: the reason support gave.
  note?: string
}

export interface CreditTransactionPage {
  transactions: CreditTransaction[]
  next: string
}

// The server-side filter: in = Added (amount > 0), out = Used (amount < 0),
// '' = All.
export type CreditDirection = '' | 'in' | 'out'

export interface AdminLedgerEntry extends CreditTransaction {
  id: string
  // The pool the row touched, or the total for AI usage.
  balanceAfter: number
  note: string
  // stripe | admin | refund | trial | referral | ai | other
  source: string
}

export interface AdminLedgerPage {
  transactions: AdminLedgerEntry[]
  next: string
}

// POST /api/admin/credits/grant and /deduct. The user is chosen by exactly
// one of userId or email; an email that more than one user has is refused
// with 409 ambiguous_email.
export type AdminCreditAdjustment = { amount: number; reason: string } & (
  { userId: string; email?: never } | { email: string; userId?: never }
)

// User feedback (ADR-076): every record a user sends is one of these kinds.
export type FeedbackKind =
  'text' | 'page_report' | 'article_choice' | 'definition'
export type FeedbackStatus = 'new' | 'resolved'

// GET /api/admin/feedback: newest first. `context` is the scene the record
// was sent from, `details` the kind's own fields; createdAt is Unix ms.
export interface AdminFeedback {
  id: string
  userId: string
  kind: FeedbackKind
  url: string
  host: string
  text: string
  context: Record<string, unknown>
  details: Record<string, unknown>
  status: FeedbackStatus
  createdAt: number
}

// nextOffset is null on the last page.
export interface AdminFeedbackPage {
  success: boolean
  feedback: AdminFeedback[]
  nextOffset: number | null
}

// GET /api/admin/feedback/article-choices (ADR-073): article choices grouped
// by host + selector on the server. `count` is the records matching the
// status filter, one per user; `total` is every record in the group, any
// status; `sampleUrl` is the newest matching record's page.
export interface ArticleChoiceGroup {
  host: string
  selector: string
  count: number
  total: number
  sampleUrl: string
}

// nextOffset is null on the last page.
export interface ArticleChoiceGroupPage {
  success: boolean
  groups: ArticleChoiceGroup[]
  nextOffset: number | null
}

// Reader "paste text" documents (ADR-022): 20,000-char limit, 7-day TTL, 50
// documents per user (oldest evicted on write) -- all enforced server-side.
// Editing a document (ADR-022 Addendum) bumps `updatedAt` and resets the
// TTL; lists sort by `updatedAt`, not `createdAt`.
// GET /api/me/words: one word the user looked up in an article (a
// user_dicts row), including the ones marked known.
export type WordListStatus = 'all' | 'learning' | 'known'
// recent: last looked up first; lookups: most looked up first.
export type WordListSort = 'recent' | 'lookups'

export interface WordListEntry {
  english: string
  chinese: string
  pronunciation: string
  queryCount: number
  known: boolean
  firstLookedUpAt: string
  // Only a lookup moves it; marking a word known does not.
  lastLookedUpAt: string
  // The first English sense, when explanations are in English (ADR-137); the
  // Chinese is empty then.
  sense?: { pos: string; gloss: string } | null
}

// POST /api/mark answers with the word after the toggle.
export interface MarkedWord {
  English: string
  Known: boolean
  LoadCount: number
}

export interface WordListPage {
  total: number
  words: WordListEntry[]
  explanationLanguage?: 'zh-Hans' | 'en'
}

// GET /api/saved-pages (ADR-032): a page the user saved from the extension
// popup. URL and title only.
export interface SavedPage {
  id: string
  url: string
  title: string
  host: string
  createdAt: string
}

// List projection of GET /api/reading-positions (ADR-175).
export interface ReadingPosition {
  bookKey: string
  anchor: { sentence: string; sourceUrl: string }
}

export interface PinnedSentence {
  id: string
  bookKey: string
  anchor: ReadingPosition['anchor']
}

export interface ReaderDocumentSummary {
  id: string
  createdAt: string
  updatedAt: string
  preview: string
}

export interface ReaderDocument {
  version: number
  id: string
  content: string
  createdAt: string
  expiresAt: string
}
// Reading statistics (ADR-028). Every number here is a day-grained aggregate
// over the user's OWN local days -- the server stores no URL, no page title
// and no timestamp, so there is nothing else it could return.
//
// `wordsRead` and `articlesRead` are estimates inferred from where the user
// clicked and scrolled, not measurements; the UI has to say so and must not
// render them to a precision they don't have (ADR-028 Decision 8).
export interface StatsTotals {
  wordsRead: number
  articlesRead: number
  wordLookups: number
  newWords: number
  wordsMastered: number
  phraseLookups: number
  sentenceTranslations: number
  contextLookups: number
}

export interface StatsVocab {
  total: number
  mastered: number
}

// "Words I touched recently", not strictly "words I looked up recently":
// the underlying ordering is by user_dicts.updated_at, which marking a word
// known also bumps (ADR-028 Decision 7).
export interface StatsRecentWord {
  english: string
  chinese: string
  queryCount: number
}

// GET /api/stats/overview
export interface StatsOverview {
  today: StatsTotals
  week: StatsTotals
  sparkline: number[]
  vocab: StatsVocab
  recent: StatsRecentWord[]
}

// The bucket size of a series. The server zero-fills empty buckets rather
// than skipping them, so a gap in the data is a gap in the chart and not a
// straight line across a week the user did not read (ADR-028 Decision 6).
export type StatsPeriod = 'day' | 'week' | 'month' | 'year'

export interface StatsPoint {
  date: string
  totals: StatsTotals
}

// GET /api/stats/series
export interface StatsSeries {
  period: StatsPeriod
  points: StatsPoint[]
}
