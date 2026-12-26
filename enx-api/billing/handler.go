// Package billing provides thin HTTP adapters for billing operations.
package billing

import (
	"enx-api/config"
	"enx-api/platform/httpjson"
	"errors"
	"net/http"

	"enx-api/account"
	"enx-api/billing/checkout"
	"enx-api/billing/credit"
	"enx-api/billing/subscription"
	"enx-api/middleware"
	"enx-api/platform/logger"

	billingstripe "enx-api/billing/stripe"

	"github.com/gin-gonic/gin"
	stripeSDK "github.com/stripe/stripe-go/v86"
)

// Handler wraps a Stripe SDK client (which may be nil if STRIPE_SECRET_KEY
// is not set, same "unconfigured but not fatal" pattern as
// aitranslate.Handler) so billing can be registered as gin route handlers.
type Handler struct {
	sc                  *stripeSDK.Client
	frontendBaseURL     string
	prices              config.StripePrice
	subscriptions       subscription.Reader
	checkout            *checkout.Service
	lowBalanceThreshold int64
	ledger              *credit.Ledger
	users               UserLookups
}

// UserLookups is how the checkout and credit adjustment handlers find users:
// by ID, and for the admin by email.
type UserLookups interface {
	account.UserByID
	account.UsersByEmail
}

// NewHandler injects accepted-subscription reads and live Checkout assessment.
// lowBalanceThreshold is credits.low-balance-threshold (ADR-052 Decision 2a).
func NewHandler(sc *stripeSDK.Client, frontendBaseURL string, prices config.StripePrice, ledger *credit.Ledger, subscriptions subscription.Reader, checkout *checkout.Service, lowBalanceThreshold int64, users UserLookups) *Handler {
	return &Handler{sc: sc, frontendBaseURL: frontendBaseURL, prices: prices, ledger: ledger, subscriptions: subscriptions, checkout: checkout, lowBalanceThreshold: lowBalanceThreshold, users: users}
}

// checkoutUser is the signed-in user, or answers 401 for no row and for a
// database error alike.
func (h *Handler) checkoutUser(c *gin.Context, userID string) (account.User, bool) {
	user, ok, err := h.users.Get(c.Request.Context(), userID)
	if err != nil {
		logger.Errorf("billing: look up user %s for checkout: %v", userID, err)
	}
	if err != nil || !ok {
		httpjson.Fail(c, http.StatusUnauthorized, "user not found")
		return account.User{}, false
	}
	return user, true
}

func (h *Handler) checkoutCustomer(c *gin.Context, userID, tier string) (string, bool) {
	if h.checkout == nil {
		httpjson.Fail(c, http.StatusServiceUnavailable, "Billing is temporarily unavailable. Please retry.")
		return "", false
	}
	customer, err := h.checkout.Prepare(c.Request.Context(), userID, tier)
	var refusal *checkout.Refusal
	if errors.As(err, &refusal) {
		body := gin.H{"success": false, "reason": refusal.Reason, "message": "Account deletion is in progress. Please retry later."}
		if refusal.SubscriptionID != "" {
			body["subscriptionId"] = refusal.SubscriptionID
			body["message"] = "Please contact billing support to resolve your subscription conflict."
		}
		c.JSON(http.StatusConflict, body)
		return "", false
	}
	if errors.Is(err, checkout.ErrRefused) {
		httpjson.Fail(c, http.StatusConflict, "You already have a subscription. Manage it from the billing portal.")
		return "", false
	}
	if err != nil {
		mode := "subscription"
		if tier == "" {
			mode = "topup"
		}
		logger.Errorf("billing: prepare %s checkout for %s: %v", mode, userID, err)
		httpjson.Fail(c, http.StatusServiceUnavailable, "Billing is temporarily unavailable. Please retry.")
		return "", false
	}
	return customer, true
}

type checkoutSubscriptionRequest struct {
	Plan string `json:"plan" binding:"required,oneof=pro pro-plus max"`
}

type checkoutTopupRequest struct {
	Tier string `json:"tier" binding:"required,oneof=small medium large"`
}

// CheckoutSubscription handles POST /billing/checkout/subscription.
func (h *Handler) CheckoutSubscription(c *gin.Context) {
	if h.sc == nil {
		httpjson.Fail(c, http.StatusServiceUnavailable, "billing is not configured")
		return
	}

	var req checkoutSubscriptionRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		httpjson.Fail(c, http.StatusBadRequest, `plan must be "pro", "pro-plus", or "max"`)
		return
	}

	userID := middleware.GetUserIDFromContext(c)
	user, ok := h.checkoutUser(c, userID)
	if !ok {
		return
	}

	customer, ok := h.checkoutCustomer(c, userID, req.Plan)
	if !ok {
		return
	}
	lookupKey := h.prices.Subscription(req.Plan)
	session, err := billingstripe.CreateCheckoutSession(c.Request.Context(), h.sc, billingstripe.CheckoutSessionParams{
		PriceLookupKey:    lookupKey,
		Mode:              "subscription",
		ClientReferenceID: userID,
		CustomerEmail:     user.Email,
		Customer:          customer,
		SuccessURL:        h.frontendBaseURL + "/billing/success?session_id={CHECKOUT_SESSION_ID}",
		CancelURL:         h.frontendBaseURL + "/billing/cancel",
		Metadata:          map[string]string{"type": "subscription", "plan": req.Plan},
		// ADR-067: events about the Subscription can name its ENX owner.
		SubscriptionMetadata: map[string]string{"enx_user_id": userID},
	})
	if err != nil {
		logger.Errorf("billing: create subscription checkout session failed: %v", err)
		httpjson.Fail(c, http.StatusBadGateway, "failed to create checkout session")
		return
	}

	c.JSON(http.StatusOK, gin.H{"success": true, "url": session.URL})
}

// CheckoutTopup handles POST /billing/checkout/topup.
func (h *Handler) CheckoutTopup(c *gin.Context) {
	if h.sc == nil {
		httpjson.Fail(c, http.StatusServiceUnavailable, "billing is not configured")
		return
	}

	var req checkoutTopupRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		httpjson.Fail(c, http.StatusBadRequest, `tier must be "small", "medium", or "large"`)
		return
	}

	userID := middleware.GetUserIDFromContext(c)
	user, ok := h.checkoutUser(c, userID)
	if !ok {
		return
	}

	// No subscription is required: AI translate is unlocked by any credit
	// balance, whether it came from a subscription or a top-up (2026-08-26
	// decision, LAUNCH-CHECKLIST 2.1).
	customer, ok := h.checkoutCustomer(c, userID, "")
	if !ok {
		return
	}
	lookupKey := h.prices.Topup(req.Tier)
	session, err := billingstripe.CreateCheckoutSession(c.Request.Context(), h.sc, billingstripe.CheckoutSessionParams{
		PriceLookupKey:    lookupKey,
		Mode:              "payment",
		ClientReferenceID: userID,
		CustomerEmail:     user.Email,
		Customer:          customer,
		SuccessURL:        h.frontendBaseURL + "/billing/success?session_id={CHECKOUT_SESSION_ID}",
		CancelURL:         h.frontendBaseURL + "/billing/cancel",
		Metadata:          map[string]string{"type": "topup", "tier": req.Tier},
	})
	if err != nil {
		logger.Errorf("billing: create topup checkout session failed: %v", err)
		httpjson.Fail(c, http.StatusBadGateway, "failed to create checkout session")
		return
	}

	c.JSON(http.StatusOK, gin.H{"success": true, "url": session.URL})
}

// Portal handles POST /billing/portal. Requires the user to already have a
// Stripe customer (established by a prior checkout), since the Customer
// Portal has nothing to manage otherwise. A blocked user's session uses the
// restricted configuration, everyone else's the plan-change one; either is
// checked first and pinned on the session. A failed lookup or a missing or
// unsafe configuration creates no session, and neither configuration stands
// in for the other (ADR-067).

// portalConfigurationFor decides from the subscription's live Stripe status
// whether userID is blocked, then resolves and checks that configuration.

// Me handles GET /billing/me: current subscription status + credit
// balances, for the frontend to render. Users who have never checked out
// get the zero-value defaults (status "none", zero balances) rather than a
// 404 -- this is the common case for most users and not an error.
func (h *Handler) Me(c *gin.Context) {
	userID := middleware.GetUserIDFromContext(c)

	var sub subscription.Snapshot
	if h.subscriptions != nil {
		var err error
		sub, err = h.subscriptions.Subscription(c.Request.Context(), userID)
		if err != nil {
			httpjson.Fail(c, http.StatusServiceUnavailable, "Billing information is unavailable right now. Please try again later.")
			return
		}
	} else {
		httpjson.Fail(c, http.StatusServiceUnavailable, "Billing information is unavailable right now. Please try again later.")
		return
	}
	status := sub.Status
	if status == "" {
		status = "none"
	}

	// Three pools from one credit_accounts read (ADR-052 Decision 2b). A
	// missing row is zeros; any other read error is the same 503 as a
	// subscription read failure — never HTTP 200 with fabricated zeros.
	pools, err := h.ledger.PoolSet(c.Request.Context(), userID)
	if err != nil {
		logger.Errorf("billing: read credit pools for %s: %v", userID, err)
		httpjson.Fail(c, http.StatusServiceUnavailable, "Billing information is unavailable right now. Please try again later.")
		return
	}
	var trialExpiresAt *int64
	if !pools.TrialExpiresAt.IsZero() {
		unix := pools.TrialExpiresAt.Unix()
		trialExpiresAt = &unix
	}
	var betaExpiresAt *int64
	if !pools.BetaExpiresAt.IsZero() {
		unix := pools.BetaExpiresAt.Unix()
		betaExpiresAt = &unix
	}

	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"subscription": gin.H{
			"status":           status,
			"plan":             sub.Plan,
			"currentPeriodEnd": sub.CurrentPeriodEnd,
		},
		"credits": gin.H{
			"subscriptionBalance": pools.Subscription,
			"topupBalance":        pools.Topup,
			"trialBalance":        pools.Trial,
			"trialExpiresAt":      trialExpiresAt,
			"betaBalance":         pools.Beta,
			"betaExpiresAt":       betaExpiresAt,
			"lowBalanceThreshold": h.lowBalanceThreshold,
		},
	})
}

// Webhook handles POST /billing/webhook. Deliberately unauthenticated
// (no clerkAuth) -- Stripe can't present a Clerk session JWT, so the
// Stripe-Signature header is the only trust boundary (ADR-009 Decision 3).
// Always responds with a bare status (no JSON body): Stripe only inspects
// the status code, and everything here runs before/instead of the normal
// success-envelope convention used by the authenticated endpoints above.

// existingStripeCustomerID looks up a user's Stripe customer id, if a
// subscriptions row already exists for them (from a prior checkout).
// Returns "" for a first-time buyer -- CreateCheckoutSession then prefills
// CustomerEmail, and Stripe creates the customer: subscription mode always
// does, payment mode only because it sends customer_creation=always.
