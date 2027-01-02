package server

import (
	"context"
	"enx-api/account"
	accountadapters "enx-api/account/adapters"
	accounthttp "enx-api/account/httpapi"
	"enx-api/adminuser"
	"enx-api/ailimit"
	"enx-api/aitranslate"
	"enx-api/aitranslate/worddef"
	"enx-api/aitranslate/wordeng"
	"enx-api/beta"
	betaadapters "enx-api/beta/adapters"
	betahttpapi "enx-api/beta/httpapi"
	"enx-api/billing"
	billingapp "enx-api/billing/app"
	"enx-api/billing/checkout"
	"enx-api/billing/credit"
	"enx-api/billing/creditledger"
	"enx-api/billing/deletion"
	billinghttp "enx-api/billing/httpapi"
	billingstripe "enx-api/billing/stripe"
	"enx-api/config"
	"enx-api/dictionary"
	"enx-api/dictionary/adapters"
	dictionaryhttp "enx-api/dictionary/httpapi"
	"enx-api/email"
	"enx-api/feedback"
	feedbackadapters "enx-api/feedback/adapters"
	"enx-api/funnel"
	funneladapters "enx-api/funnel/adapters"
	funnelhttp "enx-api/funnel/httpapi"
	"enx-api/handlers"
	"enx-api/metrics"
	"enx-api/middleware"
	pinsadapters "enx-api/pinnedsentence/adapters"
	pinshttp "enx-api/pinnedsentence/httpapi"
	"enx-api/platform/logger"
	"enx-api/preferences"
	prefadapters "enx-api/preferences/adapters"
	preferenceshttp "enx-api/preferences/httpapi"
	pronunciationhttp "enx-api/pronunciation/httpapi"
	"enx-api/ratelimit"
	"enx-api/reader"
	"enx-api/reader/saving"
	"enx-api/readingposition"
	"enx-api/referral"
	refadapters "enx-api/referral/adapters"
	"enx-api/repo"
	"enx-api/review"
	reviewadapters "enx-api/review/adapters"
	reviewhttp "enx-api/review/httpapi"
	"enx-api/savedpage"
	"enx-api/stats"
	"enx-api/translate"
	"enx-api/userstats"
	"enx-api/wiktionarybuild"
	"enx-api/wordlist"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	stripeSDK "github.com/stripe/stripe-go/v86"
	"gorm.io/gorm"
)

// GinMode ties gin's mode to the log level: debug keeps gin's route dump and
// warnings, anything else (production defaults to info) runs release.
func GinMode(logLevel string) string {
	if strings.EqualFold(strings.TrimSpace(logLevel), "debug") {
		return gin.DebugMode
	}
	return gin.ReleaseMode
}

// setupRouter builds the router on db, the application database. db may be nil
// only for a router that never reaches a route that uses it.
func setupRouter(db *gorm.DB, cfg *config.Config, m *metrics.Metrics) *gin.Engine {
	return setupRouterWithStripe(db, cfg, m, StripeClient(cfg))
}

// StripeClient is the Stripe client the config names, or nil when billing is
// off.
func StripeClient(cfg *config.Config) *stripeSDK.Client {
	// The billing assembly validates required configuration before workers start.
	client, err := billingstripe.New(cfg.Stripe.SecretKey.Reveal(), cfg.Stripe.APIBaseURL)
	if err != nil {
		logger.Warnf("billing disabled: %v", err)
		return nil
	}
	return client
}

// setupRouterWithStripe is setupRouter on the given Stripe client (nil turns
// billing off). End-to-end tests hand in a client backed by a local fake.
func setupRouterWithStripe(db *gorm.DB, cfg *config.Config, m *metrics.Metrics, stripeClient *stripeSDK.Client) *gin.Engine {
	return setupRouterWithClients(db, cfg, m, stripeClient, externalIdentityBackend(cfg))
}

// externalIdentityBackend selects the lifecycle adapter. Clerk requires its
// Backend API key (ADR-062 Decision 8). Logto uses its Management API for
// session revocation when configured; deletion (#2789) and disable/restore
// (#2790) remain unavailable.
func externalIdentityBackend(cfg *config.Config) account.ExternalIdentity {
	if cfg.AuthProvider == "logto" {
		if !cfg.LogtoManagement.Enabled() {
			return nil
		}
		oidc := cfg.EffectiveOIDC()
		if oidc.SubjectClaim != "sub" {
			logger.Warnf("Logto account management is off: OIDC_SUBJECT_CLAIM must be sub")
			return nil
		}
		client, err := accountadapters.NewLogtoManagement(oidc.Issuer, cfg.LogtoManagement, cfg.Enx.DevMode)
		if err != nil {
			logger.Warnf("Logto account management is off: %v", err)
			return nil
		}
		return client
	}
	c := cfg.Clerk
	if c.SecretKey == "" {
		logger.Warnf("account deletion, disable and session revoke are off: CLERK_SECRET_KEY is not set")
		return nil
	}
	return accountadapters.NewClerk(c.SecretKey.Reveal())
}

// setupRouterWithClients is setupRouterWithStripe with the Clerk Backend API
// client given too (nil: not configured).
func setupRouterWithClients(db *gorm.DB, cfg *config.Config, m *metrics.Metrics, stripeClient *stripeSDK.Client, clerk account.ExternalIdentity) *gin.Engine {
	return setupRouterWithBilling(db, cfg, m, stripeClient, clerk, nil)
}

func setupRouterWithBilling(db *gorm.DB, cfg *config.Config, m *metrics.Metrics, stripeClient *stripeSDK.Client, clerk account.ExternalIdentity, assembly *billingapp.Assembly) *gin.Engine {
	recordingIndex, err := wiktionarybuild.OpenPronunciationIndex(cfg.Pronunciation.DBPath)
	if err != nil {
		logger.Warnf("could not open PRONUNCIATION_DB_PATH: %v", err)
	}
	return setupRouterWithRecordingIndex(db, cfg, m, stripeClient, clerk, assembly, recordingIndex, email.NewSender(cfg.Resend), nil, nil)
}

func setupRouterWithRecordingIndex(db *gorm.DB, cfg *config.Config, m *metrics.Metrics, stripeClient *stripeSDK.Client, clerk account.ExternalIdentity, assembly *billingapp.Assembly, recordingIndex pronunciationhttp.RecordingIndex, sender *email.Sender, registrations *account.Registrations, registrationHTTP *http.Client) *gin.Engine {
	router := gin.New()

	// Metrics and the request log wrap middleware.Recovery, so a recovered
	// panic is recorded as the 500 Recovery writes (ADR-040).
	router.Use(m.Middleware())
	// One structured line per request (route template, status, duration,
	// user) instead of free-text request logging.
	router.Use(middleware.RequestLog(logger.Infow))
	// One `panic` line (Go type and frames only, no request data), ADR-118.
	router.Use(middleware.Recovery(logger.Errorw))

	router.Use(middleware.CORS(cfg.Clerk.AuthorizedParties))

	router.GET("/ping", handlers.Ping)

	// Version information API - no authentication required
	router.GET("/version", handlers.GetVersion)
	router.GET("/api/version", handlers.GetVersionSimple)

	admins := middleware.NewAdminAllowlist(cfg.Admin.AuthSubjects)

	// Word lookup (ADR-018): the dictionary domain service over the words
	// table and ECDICT, plus the per-user review log.

	// One entitlement judgement (ADR-045 Decision 14) for the lookup, which
	// hides AI-made definitions from users who can't use AI, and for the
	// preferences, whose editability follows the same rule.
	readers := newBillingReaders(db)
	ledger := credit.NewLedger(db)
	quotaTiers := readers.quotaTiers
	entitlements := readers.entitlements

	// Sign-up trial (ADR-048): every new account gets the trial credits, and
	// users whose AI access comes from the trial alone are held to its call
	// rate on every AI feature.
	// The trial grant record also limits each trial identity to one grant.
	emailHMAC := account.NewEmailHMAC(cfg.Account.EmailHMACKey.Reveal())
	wechatTrials := cfg.UsesWeChatTrialIdentity()
	hooks := []accountadapters.NewUserHook{billing.TrialGrant{
		Amount:    cfg.Credits.Trial.Amount,
		TTL:       time.Duration(cfg.Credits.Trial.TTLDays) * 24 * time.Hour,
		EmailHMAC: emailHMAC.Of,
		WeChat:    wechatTrials,
		Observe:   m.ObserveTrialGrant,
	}}
	if welcome := NewAccountWelcomeMailer(db, cfg, sender, time.Now); welcome != nil {
		hooks = append(hooks, welcome)
	}
	users := accountadapters.NewUsers(db, hooks...)
	emailOptional := cfg.AuthProvider == "logto"
	var weChatHash account.EmailHMAC
	if wechatTrials {
		weChatHash = emailHMAC
	}
	// A failed last-login or profile write never fails sign-in; it is logged
	// with the local user id and the error only, no profile values.
	signIn := account.NewSignIn(users, cfg.User.LastLoginUpdateInterval, func(userID string, err error) {
		logger.Errorf("sign-in: write user=%s: %v", userID, err)
	}, time.Now)
	if cfg.Account.ProvisioningMode == config.ProvisioningExplicitOnly {
		signIn.WithExplicitOnlyProvisioning()
	}
	clerkCfg := middleware.ClerkConfigFrom(cfg.EffectiveOIDC())
	if emailOptional {
		signIn.WithOptionalEmail()
		signIn.WithTokenRevocation()
		clerkCfg.ReadTokenIssuedAt = true
	}
	if wechatTrials {
		signIn.WithWeChatTrialIdentity(emailHMAC, users.AssociateWeChatTrialIdentity)
	}
	var admission account.Admission
	if cfg.AuthProvider == "logto" {
		guards := accountadapters.NewGuards(db, emailHMAC, time.Now)
		users.UseGuard(guards.Open)
		signIn.WithAdmission(clerkCfg.Issuer, account.Admission{WeChat: wechatTrials, Hash: emailHMAC, Read: guards.Open(db)}, users.WeChatTrialIdentityHMAC)
		admission = account.Admission{WeChat: wechatTrials, Hash: emailHMAC, Read: guards.Open(db)}
	}
	verifier := middleware.NewClerkVerifier(clerkCfg)
	clerkAuth := verifier.Auth(signIn.SignIn, m)
	var logtoRegistration *accountadapters.LogtoRegistration
	var clerkRegistration *accountadapters.ClerkRegistration
	if registrations == nil {
		logtoRegistration = accountadapters.NewLogtoRegistration(cfg, registrationHTTP)
		handoffs := map[string]account.RegistrationHandoff{}
		if logtoRegistration != nil {
			handoffs["logto"] = func(ctx context.Context, start account.RegistrationStart) (string, error) {
				return logtoRegistration.Start(ctx, registrations, start)
			}
		}
		if verifier != nil {
			clerkRegistration = accountadapters.NewClerkRegistration(cfg, registrationHTTP, verifier.RegistrationIDClaims)
		}
		if clerkRegistration != nil {
			handoffs["clerk"] = func(ctx context.Context, start account.RegistrationStart) (string, error) {
				return clerkRegistration.Start(ctx, registrations, start)
			}
		}
		registrations = newRegistrations(db, cfg, handoffs, time.Now)
	}
	redeemRegistration := registrations.Redeemer(users, cfg.AuthProvider, emailOptional, weChatHash, admission)
	accounthttp.RegisterRegistrations(router.Group("/api/account/registrations"), registrations, redeemRegistration, logtoRegistration, clerkRegistration, verifier.WebsiteSubject)
	trialGate := ailimit.NewTrialGate(entitlements, ailimit.NewMemoryLimiter(ailimit.Limits{
		CallsPerMinute: cfg.Credits.Trial.CallsPerMinute,
		CallsPerDay:    cfg.Credits.Trial.CallsPerDay,
	}, nil))

	// The daily lookup quota (ADR-079 Decision 5): each caller charges it
	// before it resolves; dictionaryService itself never does.
	lookupQuota := dictionary.NewQuotaMeter(adapters.NewQuotaUsage(db), quotaTiers, cfg.Stripe.Quota, time.Now)
	dictionaryService := dictionary.NewService(adapters.NewWords(db), adapters.Ecdict{}, entitlements,
		adapters.OpenWiktionary(cfg.Wiktionary.DBPath))
	if m != nil {
		dictionaryService.RecordAIWordOutcomes(m)
	}
	preferencesService := preferences.NewService(prefadapters.NewTable(db), entitlements)
	explanationLanguages := adapters.ExplanationLanguages{Preferences: preferencesService}

	// The AI word fallback (ADR-045) is a second request after a lookup
	// missed. The policy decides what that miss offers each user; the service
	// itself is switched on below, once the AI provider exists.
	aiPolicy := adapters.AIPolicy{Service: dictionaryService, Entitlements: entitlements, Preferences: preferencesService}
	lookupHandler := translate.NewHandlerWithQuotaTiers(dictionaryService, lookupQuota, repo.WordCounts{}, quotaTiers).WithAI(
		dictionaryService, aiPolicy,
	).WithExplanationLanguages(explanationLanguages)
	// Batch definitions (ADR-079 Decision 1): the quota, no lookup event.
	entriesHandler := dictionaryhttp.NewHandler(dictionary.NewEntries(dictionaryService, lookupQuota, aiPolicy, adapters.NewLookedUpWords(db), explanationLanguages), quotaTiers)

	// Sentence translation is an optional feature: if sentence-translate.provider
	// is unset, it stays disabled (same "unconfigured but not fatal" pattern as
	// ECDICT when ecdict.db_path is empty) and the endpoint responds 502. But if
	// a provider WAS explicitly configured and its credentials/config are
	// missing, that's a deliberate misconfiguration and must fail fast rather
	// than silently serving a broken endpoint (see
	// docs/tasks/TASK-SPEC-enx-chrome-sentence-translation-sidepanel.md §4.4).
	sentenceTranslator, sentenceTranslateErr := aitranslate.New(context.Background(), cfg.SentenceTranslate)
	if sentenceTranslateErr != nil {
		if provider := cfg.SentenceTranslate.Provider; provider != "" {
			logger.Errorf("sentence-translate.provider=%q is configured but failed to initialize: %v", provider, sentenceTranslateErr)
			os.Exit(1)
		}
		logger.Warnf("sentence translation disabled: %v", sentenceTranslateErr)
		sentenceTranslator = nil
	} else {
		sentenceTranslator = aitranslate.Instrument(sentenceTranslator, cfg.SentenceTranslate.Provider, m)
	}

	// Stored English AI definitions are read without a live model (ADR-135):
	// reading depends on AI access, not on a provider.
	dictionaryService.UseEnglishAI(adapters.NewAIEnglishDefinitions(db))

	// The AI word fallback (ADR-045) rides on the same provider, but only a
	// provider that serves define-word can; others leave it off,
	// like any optional feature that is not configured.
	if sentenceTranslator != nil {
		if definer, ok := aitranslate.AsWordDefiner(sentenceTranslator); ok {
			dictionaryService.EnableAI(
				adapters.AIDefiner{Definer: definer},
				adapters.TokenBilling{
					Ledger:  ledger,
					Pricing: tokenPricing(cfg.Stripe.Costs.DefineWord),
					Feature: dictionary.AIFeature,
				},
				ailimit.NewMemoryLimiter(ailimit.Limits{
					CallsPerMinute:    cfg.AIWord.CallsPerMinute,
					CallsPerDay:       cfg.AIWord.CallsPerDay,
					CacheWritesPerDay: cfg.AIWord.CacheWritesPerDay,
				}, nil),
				dictionary.AIConfig{
					MinQuality:    cfg.AIWord.MinQuality,
					PromptVersion: worddef.PromptVersion,
					CallTimeout:   cfg.AIWord.CallTimeout,
				},
			)
			if eng, ok := aitranslate.AsEnglishWordDefiner(sentenceTranslator); ok {
				dictionaryService.EnableEnglishAI(adapters.AIEnglishDefiner{Definer: eng}, wordeng.PromptVersion)
			}
			dictionaryService.LimitTrial(trialGate)
			dictionaryService.UseCandidates(adapters.NewAICandidates(db))
			if !dictionaryService.AIConfigured() {
				logger.Warnf("AI word lookup is off: define-word has no price; set a complete [stripe.costs.default] (STRIPE_COSTS_DEFAULT_WEIGHT_IN/_WEIGHT_OUT/_DIVISOR) or a complete [stripe.costs.define-word] block")
			}
		} else {
			logger.Warnf("AI word lookup is off: provider %q does not serve define-word", cfg.SentenceTranslate.Provider)
		}
	}

	sentenceHandler := aitranslate.NewHandler(
		sentenceTranslator,
		ledger,
		tokenPricing(cfg.Stripe.Costs.Translate),
	).WithTrialGate(trialGate).WithExplanationLanguages(explanationLanguages).WithSentencePreferences(explanationLanguages)

	// Rephrase (ADR-012) reuses the same provider as sentence translation,
	// but the provider must also serve rephrase. Same
	// "unconfigured is not fatal, misconfigured is" contract as above.
	rephraser, rephraseErr := aitranslate.NewRephraser(context.Background(), cfg.SentenceTranslate)
	if rephraseErr != nil {
		if provider := cfg.SentenceTranslate.Provider; provider != "" {
			logger.Errorf("sentence-translate.provider=%q is configured but rephrase failed to initialize: %v", provider, rephraseErr)
			os.Exit(1)
		}
		logger.Warnf("rephrase disabled: %v", rephraseErr)
		rephraser = nil
	} else {
		rephraser = aitranslate.Instrument(rephraser, cfg.SentenceTranslate.Provider, m)
	}
	rephraseHandler := aitranslate.NewRephraseHandler(
		rephraser,
		ledger,
		tokenPricing(cfg.Stripe.Costs.Rephrase),
	).WithTrialGate(trialGate)

	// Invite links (ADR-051): the webhook reports each payment, the claim
	// and summary endpoints sit behind clerkAuth, the offer is public.
	referrals := NewReferralService(cfg, ledger, stripeClient, m)
	referralHandler := handlers.NewReferralHandler(referrals, cfg.App.FrontendBaseURL)
	billingHandler := billing.NewHandler(stripeClient, cfg.App.FrontendBaseURL, cfg.Stripe.Price, ledger, repo.BillingSubscriptions{}, checkout.New(repo.PortalSessionOwners{}, billingstripe.NewPortalClient(stripeClient, "", "", nil)), cfg.Credits.LowBalanceThreshold, users)

	// Authenticated APIs (Clerk session JWT). enx-chrome and enx-ui call only
	// these /api routes; nothing is registered twice at the root.
	apiGroup := router.Group("/api")
	apiGroup.Use(clerkAuth)
	// Per-user request rate limit (ADR-060): right after clerkAuth, which
	// puts the local user id in the context; a refused request does no
	// further work.
	requestRates := ratelimit.Limits{
		RequestsPerSecond: cfg.RateLimit.RequestsPerSecond,
		Burst:             cfg.RateLimit.Burst,
	}
	var rateObserver middleware.RateLimitObserver
	if m != nil {
		rateObserver = m
	}
	rateLimit := middleware.RateLimit(ratelimit.NewMemoryLimiter(requestRates, nil), rateObserver)
	apiGroup.Use(rateLimit)
	positions := router.Group("/api/reading-positions", readingposition.RequireEnabled(cfg.ReadingPositionsEnabled), clerkAuth, rateLimit)
	readingposition.Register(positions, db)
	// Carries X-Enx-Tz-Offset down to dictionary.WordLookups, which stores
	// it on each lookup event so the event's local day is known (ADR-059
	// Decision 1).
	apiGroup.Use(stats.TZOffsetMiddleware())
	// Carries Accept-Language down to the preference read, which infers a
	// first-time user's explanation language from it (ADR-129 Decision 2).
	apiGroup.Use(middleware.AcceptLanguage())
	recordingHandler := pronunciationhttp.Recording(recordingIndex)
	apiGroup.POST("/pronunciation/recording", recordingHandler)
	{
		// translate
		apiGroup.GET("/translate", lookupHandler.Translate)
		apiGroup.GET("/word/:word", lookupHandler.TranslateByWord)
		// ADR-079 Decision 1, ADR-041 C: QUERY is the default, POST the
		// fallback for networks that reject QUERY.
		apiGroup.Handle("QUERY", "/dictionary/entries", entriesHandler.Entries)
		apiGroup.POST("/dictionary/entries/query", entriesHandler.Entries)
		apiGroup.POST("/dictionary/ai-word", lookupHandler.AIWord)
		apiGroup.POST("/translate/sentence", sentenceHandler.TranslateSentence)
		apiGroup.POST("/translate/word-in-context", sentenceHandler.TranslateWordInContext)
		apiGroup.POST("/translate/sentence-with-words", sentenceHandler.TranslateSentenceWithWords)
		apiGroup.POST("/rephrase", rephraseHandler.Rephrase)
	}

	// /api/me — requires authentication (Clerk session JWT)
	betaMemberships := betaadapters.NewMembershipQueries(db, time.Now)
	apiGroup.GET("/me", accounthttp.GetMe(admins, func(id string) accounthttp.Profile {
		u, ok, err := users.Get(context.Background(), id)
		if err != nil || !ok {
			return accounthttp.Profile{}
		}
		return accounthttp.Profile{
			ID: u.ID, Name: u.Name, Email: u.Email, AvatarURL: u.AvatarURL, CreatedAt: u.CreatedAt, Status: string(u.Status),
		}
	}, betaMemberships))

	// Account deletion, disable and session revoke (ADR-062). One Delete
	// serves the user's own (DELETE /api/me) and the admin's.
	accountService := account.NewService(
		repo.Accounts{}, repo.TrialGrants{Hash: emailHMAC.Of}, clerk,
		nil, admins, emailHMAC, time.Now).
		WithTokenRevocationStore(users)
	{
		accountService.WithDeletionChecker(deletion.New(repo.SubscriptionOwners{}, billingstripe.NewWorkerClient(stripeClient))).
			WithDeletionCoordinator(repo.AccountDeletions{WeChat: wechatTrials})
	}
	accountHandler := handlers.NewAccountHandler(accountService)
	apiGroup.DELETE("/me", accountHandler.DeleteMe)

	// Server-side user preferences (ADR-044): the AI word fallback switch and
	// its one-time notice, onboarding, and the explanation language. Defaults
	// and editability of the AI keys follow the user's payment state
	// (ADR-045 Decision 14).
	preferencesHandler := preferenceshttp.NewHandler(preferencesService)
	apiGroup.GET("/me/preferences", preferencesHandler.Get)
	apiGroup.PUT("/me/preferences", preferencesHandler.Update)

	// The user's word list: every word they looked up in an article,
	// including the ones marked known. Not on the metered path; removing a
	// word puts it back to never looked up.
	wordListHandler := wordlist.NewHandler(wordlist.NewWordList(db), explanationLanguages, dictionaryService)
	apiGroup.GET("/me/words", wordListHandler.List)
	apiGroup.DELETE("/me/words/:english", wordListHandler.Remove)
	// Mark Known (#133): idempotent, so the extension can retry it.
	// Lookups and Know it are also review signals (ADR-097).
	reviews := review.NewService(reviewadapters.NewStore(db), time.Now)
	knownWordHandler := handlers.NewKnownWordHandler(reviews)
	apiGroup.PUT("/me/words/:english/known", knownWordHandler.Set)
	apiGroup.DELETE("/me/words/:english/known", knownWordHandler.Clear)
	// Review session and answers (ADR-097): paid tier only; states are still
	// written for every signed-in user on lookups and Know it above.
	reviewHandler := reviewhttp.NewHandler(reviews, dictionaryService, explanationLanguages, quotaTiers, cfg.Review.FreeDailyLimit)
	apiGroup.GET("/me/review/session", reviewHandler.Session)
	apiGroup.POST("/me/review/answers", reviewHandler.Answer)
	// The review list the extension underlines from (ADR-069 Decision 1):
	// one request per page, no page text. Successful loads are the
	// "pages enabled" count in Grafana.
	apiGroup.GET("/me/review-words", handlers.NewReviewWordsHandler(repo.ReviewWords{}).List)
	// One click-to-lookup (ADR-059 Decision 3, ADR-079 Decision 1): one
	// against the quota, the query count +1 and one lookup event. By word
	// id, so an inflection counts against the headword the lookup resolved
	// to. Not idempotent: the extension never retries it.
	wordLookupHandler := handlers.NewWordLookupHandlerWithQuotaTiers(
		dictionary.NewWordLookups(adapters.WordLookupRecords{}, reviews, lookupQuota, adapters.LookupEvents{}, time.Now), quotaTiers).WithExplanationLanguages(explanationLanguages)
	apiGroup.POST("/me/word-lookups", wordLookupHandler.Record)

	// Logto deployments without Stripe can read billing balances but cannot checkout.
	if cfg.AuthProvider != "logto" || stripeClient != nil {
		apiGroup.POST("/billing/checkout/subscription", billingHandler.CheckoutSubscription)
		apiGroup.POST("/billing/checkout/topup", billingHandler.CheckoutTopup)
	}
	apiGroup.GET("/billing/me", billingHandler.Me)
	// The user's own credit ledger (ADR-063 Decision 3), read the same way
	// as the admin's timeline of them.
	apiGroup.GET("/me/credits/transactions", handlers.NewCreditHistoryHandler(creditledger.NewReader(repo.CreditLedger{})).List)

	// Invite links (ADR-051): the user's code and invites, and claiming an
	// invite in the first hours after sign-up.
	apiGroup.GET("/referral/me", referralHandler.Me)
	apiGroup.POST("/referral/claim", referralHandler.Claim)

	// Closed-beta invite links (ADR-102): status and claim of a link. The
	// join credits are the configured Pro monthly amount.
	welcome := NewBetaWelcomeMailer(db, cfg, sender)
	betaService := beta.NewService(betaadapters.NewStore(db, emailHMAC, time.Now).WithWelcome(welcome), time.Now)
	if welcome != nil {
		betaService.WithWelcome(welcome, email.WelcomeAttemptTimeout)
	}
	betaHandler := betahttpapi.NewHandler(betaService)
	betaHandler.Register(apiGroup)
	// ADR-115: the claim page previews a link before sign-in, so this one
	// route sits on router, outside clerkAuth.
	betaHandler.RegisterPublic(router)

	// Reader (ADR-022): enx-ui's pasted-text documents. 20,000-char limit and
	// 50-document-per-user cap are enforced on creation; versioned saves
	// are serialized by saving.SaveService and repo.ReaderDocuments. The 7-day
	// TTL is enforced by runReaderDocumentCleanup plus the expiry filter
	// baked into reader.ReaderDocuments.ListDocuments and GetDocument.
	readerDocuments := reader.NewReaderDocuments(db)
	apiGroup.POST("/reader/documents", readerDocuments.CreateDocumentHandler)
	apiGroup.GET("/reader/documents", readerDocuments.ListDocumentsHandler)
	apiGroup.GET("/reader/documents/:id", readerDocuments.GetDocumentHandler)
	apiGroup.PUT("/reader/documents/:id", reader.NewSaveDocumentHandler(readerDocuments, saving.NewSaveService(repo.ReaderDocuments{DB: db})))
	apiGroup.DELETE("/reader/documents/:id", readerDocuments.DeleteDocumentHandler)

	// Reading statistics (ADR-028). Deliberately NOT on the metered path:
	// these look up no words, call no model and touch no credits, so they
	// sit outside ADR-018's single metering seam (same as admin/ADR-021).
	statsHandler := stats.NewHandler(stats.NewReadingStats(db), cfg.Stats.Ingest)
	apiGroup.POST("/stats/ingest", statsHandler.Ingest)
	apiGroup.GET("/stats/overview", statsHandler.Overview)
	apiGroup.GET("/stats/series", statsHandler.Series)

	// User feedback (ADR-076): records the user chose to send, such as a
	// confirmed "this page didn't work" report. Stores a cleaned URL, so the
	// extension only calls it after the user confirms. Not on the metered path.
	feedbackHandler := feedback.NewHandler(feedback.NewService(feedbackadapters.NewTable(db),
		feedbackadapters.Mail{
			Sender: email.NewSender(cfg.Resend),
			// A missing user has the zero User, whose email is "".
			Email: func(ctx context.Context, userID string) (string, error) {
				user, _, err := repo.Accounts{}.Get(ctx, userID)
				return user.Email, err
			},
		}, cfg.Feedback.DailyLimit, time.Now))
	apiGroup.POST("/feedback", feedbackHandler.Submit)

	// Pages the user chose to save (ADR-032): URL + title only, readable and
	// editable by that user alone -- there is deliberately no admin route.
	// Not on the metered path.
	savedPages := savedpage.NewSavedPages(db)
	apiGroup.POST("/saved-pages", savedPages.SaveHandler)
	apiGroup.GET("/saved-pages", savedPages.ListHandler)
	apiGroup.GET("/saved-pages/export", savedPages.ExportHandler)
	apiGroup.PATCH("/saved-pages/:id", savedPages.UpdateHandler)
	apiGroup.DELETE("/saved-pages/:id", savedPages.DeleteHandler)
	apiGroup.DELETE("/saved-pages", savedPages.DeleteAllHandler)

	pinshttp.Register(apiGroup, cfg.PinnedSentencesEnabled, pinsadapters.NewStore(db))

	// Admin routes, gated by RequireAdmin (ADMIN_AUTH_SUBJECTS allowlist).
	adminDict := apiGroup.Group("/admin")
	adminDict.Use(admins.Require())
	{
		// Credits by email, with a required reason (ADR-049 Decision 2/3).
		adminDict.POST("/credits/grant", billingHandler.GrantCredits)
		adminDict.POST("/credits/deduct", billingHandler.DeductCredits)
		// Dictionary maintenance (ADR-021). Deliberately not on the user
		// lookup path -- raw rows, no metering, no ECDICT backfill.
		adminDict.GET("/words/:word", handlers.AdminGetWord)
		adminDict.GET("/ai-words", handlers.AdminListAIWords)
		adminDict.PUT("/words/:word", handlers.AdminEditWord)
		adminDict.DELETE("/words/:word", handlers.AdminDeleteWord)
		// The AI candidate definition review queue (ADR-091).
		candidatesHandler := dictionaryhttp.NewCandidatesHandler(adapters.NewAICandidates(db))
		adminDict.GET("/ai-candidates", candidatesHandler.List)
		adminDict.POST("/ai-candidates/:word/approve", candidatesHandler.Approve)
		adminDict.POST("/ai-candidates/:word/reject", candidatesHandler.Reject)
		adminDict.POST("/ai-candidates/:word/unreject", candidatesHandler.Unreject)
		adminDict.GET("/ecdict/:word", handlers.AdminGetEcdict)
		adminDict.POST("/words/:word/sync-from-ecdict", handlers.AdminSyncWordFromEcdict)
		// The feedback queue (ADR-076 Decision 7-8): filter by kind and status,
		// mark a record resolved. Not on the metered path.
		adminDict.GET("/feedback", feedbackHandler.List)
		adminDict.PATCH("/feedback/:id", feedbackHandler.Resolve)
		adminDict.GET("/feedback/article-choices", feedbackHandler.ListArticleChoiceGroups)
		adminDict.POST("/feedback/article-choices/resolve", feedbackHandler.ResolveArticleChoiceGroup)
		// Users and billing (ADR-049 Decision 11): accounts, balances and
		// usage counts only, never saved pages or looked-up words.
		adminUsers := adminuser.NewHandler(adminuser.NewService(readers.admin,
			strings.HasPrefix(cfg.Stripe.SecretKey.Reveal(), "sk_live_"), time.Now).
			WithMemberships(adminMemberships{betaMemberships}))
		// ADR-102 Decision 7: beta programs, links and members.
		betahttpapi.NewAdminHandler(beta.NewAdmin(betaadapters.NewAdminStore(db), time.Now), cfg.Stripe.Credits.Subscription("pro")).Register(adminDict)
		adminDict.GET("/users", adminUsers.List)
		adminDict.GET("/users/:id", adminUsers.Detail)
		adminDict.GET("/users/:id/transactions", adminUsers.Transactions)
		// The sign-up funnel: counts per weekly cohort, allowlisted admins
		// left out of every one.
		funnelhttp.Register(adminDict, funnel.NewService(
			funneladapters.Repo{DB: db}, admins.Contains, time.Now))
		// ADR-062 Decision 4-7: the admin's account actions. An account in
		// ADMIN_AUTH_SUBJECTS can be neither disabled nor deleted.
		adminDict.POST("/users/:id/revoke-sessions", accountHandler.RevokeSessions)
		adminDict.POST("/users/:id/disable", accountHandler.Disable)
		adminDict.POST("/users/:id/enable", accountHandler.Enable)
		adminDict.DELETE("/users/:id", accountHandler.Delete)
	}

	// Stripe webhook — deliberately NOT in apiGroup/authGroup: Stripe can't
	// present a Clerk session JWT, so this is unauthenticated at the router root,
	// relying on Stripe-Signature verification instead (TASK-SPEC §3). URL
	// must match the endpoint registered in infra/stripe/opentofu/enx
	// (w10n-config): enx-api.wiloon.lab/billing/webhook, no /api prefix.
	if assembly != nil {
		assembly.Mount(apiGroup, adminDict, router)
	}

	// What an invitee gets, for enx-ui's signed-out /invite/<code> landing
	// page (ADR-051 Decision 8). Not in apiGroup: no session yet. Config
	// numbers only, nothing about any user.
	router.GET("/api/referral/offer", referralHandler.Offer)

	// Free-tier daily lookup ceiling for enx-ui's signed-out /pricing page
	// (ADR-029). Not in apiGroup: visitors have no session. Config number
	// only; the paid-tier ceiling stays off the wire.
	router.GET("/api/dictionary/free-daily-lookup-limit",
		dictionaryhttp.FreeDailyLookupLimit(cfg.Stripe.Quota.DictionaryLookupDailyFree))

	// Sign-up trial amount and length for enx-ui's signed-out /pricing and
	// /welcome pages (ADR-048). Not in apiGroup: visitors
	// have no session. Config numbers only; amount=0 or ttl-days=0 is off.
	router.GET("/api/billing/trial-terms",
		billinghttp.TrialTerms(cfg.Credits.Trial.Amount, cfg.Credits.Trial.TTLDays))

	// Click-to-lookup without an account (ADR-095): not in apiGroup, there
	// is no session. Dictionary definitions only, through the same Resolve
	// for no user, behind a per-IP request rate (the ADR-060 rule, its own
	// buckets), a per-IP and a per-device daily limit.
	anonLookups := dictionary.NewAnonymousLookups(dictionaryService,
		ratelimit.NewMemoryLimiter(requestRates, nil),
		dictionary.NewMemoryIPDailyCounter(), adapters.NewAnonymousDeviceUsage(db),
		dictionary.AnonymousLimits{
			Enabled:     cfg.AnonymousLookup.Enabled,
			DeviceDaily: cfg.AnonymousLookup.DeviceDailyLimit,
			IPDaily:     cfg.AnonymousLookup.IPDailyLimit,
		}, time.Now)
	if m != nil {
		anonLookups.WithObserver(m)
	}
	router.POST("/api/anonymous/dictionary/entry",
		dictionaryhttp.NewAnonymousHandler(anonLookups, cfg.AnonymousLookup.ClientIPHeader).Entry)
	speakerRate := middleware.RateLimitByKey(ratelimit.NewMemoryLimiter(requestRates, nil), rateObserver, func(c *gin.Context) string {
		return dictionary.ClientKey(middleware.RequestIP(c, cfg.AnonymousLookup.ClientIPHeader))
	})
	router.POST("/api/anonymous/pronunciation/recording",
		pronunciationhttp.RequireAnonymousAccess(cfg.AnonymousLookup.Enabled), speakerRate, recordingHandler)

	// Site-wide user numbers for Grafana's Infinity datasource (ADR-058
	// Decision 4). Not in apiGroup: Grafana has no Clerk session and presents
	// the OPS_STATS_TOKEN bearer instead; without the token the handler
	// answers 404. Counts only, no user ids.
	userStatsDaily := userstats.NewDailyHandler(
		userstats.NewService(userstats.UserStats{}, time.Now), cfg.Ops.StatsToken.Reveal(), time.Now)
	router.GET("/api/ops/user-stats/daily", userStatsDaily.Serve)

	return router
}

// NewReferralService builds the invite-link service (ADR-051). sc may be nil
// (billing off): claims still work, rewards then stay pending.
func NewReferralService(cfg *config.Config, ledger *credit.Ledger, sc *stripeSDK.Client, m *metrics.Metrics) *referral.Service {
	var payments referral.PaymentChecker
	if sc != nil {
		payments = refadapters.Stripe{Client: sc}
	}
	policy := newReferralPolicy(cfg)
	// A deleted account signed up again gets no invite rewards (ADR-062
	// Decision 3), judged by the trial grant record.
	trials := repo.TrialGrants{Hash: account.NewEmailHMAC(cfg.Account.EmailHMACKey.Reveal()).Of, WeChat: cfg.UsesWeChatTrialIdentity()}
	service := referral.NewService(refadapters.ReferralCodes{}, refadapters.Referrals{}, refadapters.ReferralAccounts{Trials: trials},
		refadapters.Ledger{Credit: ledger, TrialKey: trials.KeyOf}, payments, time.Now, policy).WithObserver(m)
	if trials.WeChat {
		service.WithClaimTransaction(func(ctx context.Context, userID string, run func(*referral.Service) error) error {
			return refadapters.WithClaimTx(ctx, userID, func(tx *gorm.DB) error {
				boundTrials := repo.TrialGrants{WeChat: true, DB: tx}
				return run(referral.NewService(refadapters.ReferralCodes{DB: tx}, refadapters.ReferralsInTx(tx),
					refadapters.ReferralAccounts{DB: tx, Trials: boundTrials},
					refadapters.Ledger{Credit: credit.NewLedger(tx), TrialKey: boundTrials.KeyOf}, payments, time.Now, policy))
			})
		})
	}
	return service
}

func newReferralPolicy(cfg *config.Config) referral.FixedPolicy {
	const day = 24 * time.Hour
	r := cfg.Credits.Referral
	return referral.FixedPolicy{
		TrialAmount:                cfg.Credits.Trial.Amount,
		TrialTTL:                   time.Duration(cfg.Credits.Trial.TTLDays) * day,
		InviteeBonus:               r.InviteeBonus,
		InviteeTTL:                 time.Duration(r.InviteeTTLDays) * day,
		ReferrerRewardSubscription: r.ReferrerRewardSubscription,
		ReferrerRewardTopupPercent: r.ReferrerRewardTopupPercent,
		RewardDelay:                time.Duration(r.RewardDelayDays) * day,
		ClaimWindow:                time.Duration(r.ClaimWindowHours) * time.Hour,
	}
}

func tokenPricing(p config.TokenPrice) credit.TokenPricing {
	return credit.TokenPricing{WeightIn: p.WeightIn, WeightOut: p.WeightOut, Divisor: p.Divisor}
}
