package deepseek_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"enx-api/aitranslate"
	"enx-api/aitranslate/deepseek"
	"enx-api/billing/credit"
	"enx-api/platform/logger"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"
)

type ledger struct {
	balances int
	costs    []int64
}

func (l *ledger) Balance(context.Context, string) (int64, error) {
	l.balances++
	return 100, nil
}

func (l *ledger) Settle(_ context.Context, _, _ string, cost int64) error {
	l.costs = append(l.costs, cost)
	return nil
}

func TestBilledTranslationHandshakeRetry(t *testing.T) {
	for _, tc := range []struct {
		name   string
		stalls int32
		status int
	}{
		{"recovery", 1, http.StatusOK}, {"exhaustion", 2, http.StatusBadGateway},
	} {
		t.Run(tc.name, func(t *testing.T) {
			core, logs := observer.New(zap.DebugLevel)
			t.Cleanup(logger.Swap(zap.New(core).Sugar()))
			d := deepseek.RetryServer(t, tc.stalls, func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"你好"}}],"usage":{"prompt_tokens":600,"completion_tokens":900,"total_tokens":1500}}`))
			})
			account := &ledger{}
			handler := aitranslate.NewHandler(&aitranslate.Provider{Chat: d.Chat, ParseAttempts: 1}, account, credit.TokenPricing{WeightIn: 1, WeightOut: 3, Divisor: 3000})
			gin.SetMode(gin.TestMode)
			router := gin.New()
			router.POST("/api/translate/sentence", handler.TranslateSentence)
			req := httptest.NewRequest(http.MethodPost, "/api/translate/sentence", strings.NewReader(`{"sentence":"Hello"}`))
			req.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			router.ServeHTTP(w, req)
			if w.Code != tc.status || account.balances != 1 {
				t.Fatalf("response=%d %s balance checks=%d", w.Code, w.Body, account.balances)
			}
			failures := logs.FilterMessage("ai_call_failed_unbilled").Len()
			if tc.status == http.StatusOK {
				if len(account.costs) != 1 || account.costs[0] != 2 || failures != 0 || !strings.Contains(w.Body.String(), "你好") {
					t.Fatalf("response=%s costs=%v failures=%d", w.Body, account.costs, failures)
				}
			} else if len(account.costs) != 0 || failures != 1 || !strings.Contains(w.Body.String(), `"code":"ai_upstream_failed"`) {
				t.Fatalf("response=%s costs=%v failures=%d", w.Body, account.costs, failures)
			}
			retries := logs.FilterMessage("ai_transport_retry").All()
			if len(retries) != 1 {
				t.Fatalf("retry events=%v", retries)
			}
			fields := retries[0].ContextMap()
			if len(fields) != 3 || fields["provider"] != "deepseek" || fields["reason"] != "tls_handshake_timeout" || fields["attempt"] != int64(2) {
				t.Fatalf("retry fields=%v", fields)
			}
		})
	}
}
