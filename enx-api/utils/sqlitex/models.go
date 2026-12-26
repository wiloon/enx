package sqlitex

import "enx-api/schema"

// Legacy aliases kept while callers migrate imports to enx-api/schema (ADR-078).
type User = schema.User
type Word = schema.Word
type AICandidate = schema.AICandidate
type AIEnglishDefinition = schema.AIEnglishDefinition
type UserDict = schema.UserDict
type Session = schema.Session
type SyncState = schema.SyncState
type TrialGrant = schema.TrialGrant
type BetaProgram = schema.BetaProgram
type BetaInviteLink = schema.BetaInviteLink
type BetaMembership = schema.BetaMembership
type BetaClaimRecord = schema.BetaClaimRecord
type Subscription = schema.Subscription
type CreditAccount = schema.CreditAccount
type CreditTransaction = schema.CreditTransaction
type Feedback = schema.Feedback
type UserPreference = schema.UserPreference
type ReaderDocument = schema.ReaderDocument
type ReferralCode = schema.ReferralCode
type Referral = schema.Referral
type ReviewState = schema.ReviewState
type ReviewLog = schema.ReviewLog
type SavedPage = schema.SavedPage
type DailyStat = schema.DailyStat
type StatsIngestLog = schema.StatsIngestLog
type LookupEvent = schema.LookupEvent
type DictionaryQuotaUsage = schema.DictionaryQuotaUsage
type AnonymousDeviceUsage = schema.AnonymousDeviceUsage
type AnonymousLookupsDay = schema.AnonymousLookupsDay
type ActiveUsersDay = schema.ActiveUsersDay
