package aitranslate

import (
	"net/http"
	"unicode/utf8"

	"enx-api/aitranslate/aifailure"
	"enx-api/aitranslate/rephrase"
	"enx-api/billing/credit"
	"enx-api/middleware"
	"enx-api/platform/httpjson"
	"enx-api/platform/logger"

	"github.com/gin-gonic/gin"
)

// maxRephraseInputRunes caps request size (ADR-012 Decision 4). Deliberately
// small for v1 -- the use case is "a message to a colleague" -- and expected
// to grow.
const maxRephraseInputRunes = 200

// RephraseHandler serves POST /api/rephrase. It bills by
// actual token usage (ADR-012 Decision 5): a pre-call Balance check, then a
// Settle that may drive the balance negative -- the same TokenLedger the
// sentence translation handler uses (ADR-014).
type RephraseHandler struct {
	provider  *Provider
	ledger    TokenLedger
	pricing   credit.TokenPricing
	trialGate CallGate
}

// WithTrialGate turns on the trial call-rate limit (see Handler.WithTrialGate).
func (h *RephraseHandler) WithTrialGate(gate CallGate) *RephraseHandler {
	h.trialGate = gate
	return h
}

func NewRephraseHandler(provider *Provider, ledger TokenLedger, pricing credit.TokenPricing) *RephraseHandler {
	return &RephraseHandler{provider: provider, ledger: ledger, pricing: pricing}
}

type rephraseRequest struct {
	Input string `json:"input" binding:"required"`
}

// Rephrase turns Chinese / mixed / rough English into idiomatic workplace
// American English. Billing is post-hoc by actual token usage: a Balance
// pre-check gates the call, and on success Settle charges the real cost
// (ADR-012 Decision 5). A call that reached the model is charged even when it
// fails (ADR-094, see settleFailedCall).
func (h *RephraseHandler) Rephrase(c *gin.Context) {
	var req rephraseRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		httpjson.Fail(c, http.StatusBadRequest, "input is required")
		return
	}
	if utf8.RuneCountInString(req.Input) > maxRephraseInputRunes {
		httpjson.Fail(c, http.StatusBadRequest, "Input is too long (max 200 characters).")
		return
	}

	if h.provider == nil || h.provider.RephraseChat == nil {
		aifailure.Internal(c)
		return
	}
	if !h.pricing.Priced() {
		logger.Errorf("aitranslate: rephrase is unpriced (%+v)", h.pricing)
		aifailure.Internal(c)
		return
	}

	userID := middleware.GetUserIDFromContext(c)
	const feature = "rephrase_to_english"

	// Pre-check, not a reservation: any positive balance lets the call
	// through, and Settle afterwards may take the balance negative. The next
	// request is what gets blocked (ADR-012 Decision 5).
	balance, err := h.ledger.Balance(c.Request.Context(), userID)
	if err != nil {
		logger.Errorf("aitranslate: rephrase balance check failed: %v", err)
		aifailure.Internal(c)
		return
	}
	if balance < 1 {
		httpjson.Fail(c, http.StatusPaymentRequired, "Insufficient credits. Top up or subscribe to continue.")
		return
	}
	if refuseOverTrialLimit(c, h.trialGate, userID) {
		return
	}

	result, _, err := observe(h.provider, "rephrase", func() (rephrase.Result, Usage, error) {
		res, err := rephrase.Call(c.Request.Context(), h.provider.RephraseChat, req.Input)
		return res, Usage{PromptTokens: res.Usage.PromptTokens, CompletionTokens: res.Usage.CompletionTokens, TotalTokens: res.Usage.TotalTokens}, err
	})
	if err != nil {
		settleFailedCall(c.Request.Context(), h.ledger, h.pricing, feature, userID, result.Usage.PromptTokens, result.Usage.CompletionTokens, err)
		aifailure.Upstream(c)
		return
	}

	cost := h.pricing.Cost(result.Usage.PromptTokens, result.Usage.CompletionTokens)
	if settleErr := h.ledger.Settle(c.Request.Context(), userID, feature, cost); settleErr != nil {
		// The call happened and the result is good; a failed Settle write
		// must not cost the user their result. Log for reconciliation.
		logger.Errorf("aitranslate: Settle after rephrase failed (user=%s cost=%d): %v", userID, cost, settleErr)
	}

	// Token counts and provider name are already logged by the provider
	// (kimi.chat); this line records the billing outcome the provider can't
	// know.
	logger.Infof("aitranslate: rephrase billed feature=%s user=%s cost=%d", feature, userID, cost)

	c.JSON(http.StatusOK, gin.H{
		"success":      true,
		"idiomatic":    result.Idiomatic,
		"alternatives": alternativesJSON(result.Alternatives),
		"notes":        notesJSON(result.Notes),
	})
}

func alternativesJSON(in []rephrase.Alternative) []gin.H {
	out := make([]gin.H, 0, len(in))
	for _, a := range in {
		out = append(out, gin.H{"text": a.Text, "register": a.Register})
	}
	return out
}

func notesJSON(in []string) []string {
	if in == nil {
		return []string{}
	}
	return in
}
