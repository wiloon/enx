package translate

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"enx-api/dictionary"
	"enx-api/metrics"

	"github.com/gin-gonic/gin"
)

type fakeResolver struct {
	res dictionary.Result
	err error
}

func (f fakeResolver) Resolve(context.Context, string, string, dictionary.Language) (dictionary.Result, error) {
	return f.res, f.err
}

type fakeWordCounts struct {
	count int
	known bool
	err   error
	calls int
}

func (f *fakeWordCounts) CountAndKnown(string, string) (int, bool, error) {
	f.calls++
	return f.count, f.known, f.err
}

func serve(t *testing.T, h *Handler, word string) (int, lookupResponse) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	c, w := translateCtx(word, "u1")
	h.translateWord(c, word)
	var resp lookupResponse
	if w.Code == http.StatusOK {
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatal(err)
		}
	}
	return w.Code, resp
}

// fakeMeter records the n of every charge and answers each with err.
type fakeMeter struct {
	charges []int
	err     error
}

func (m *fakeMeter) Charge(_ context.Context, _ string, n int) error {
	m.charges = append(m.charges, n)
	return m.err
}

// countingResolver is a fakeResolver that counts its calls.
type countingResolver struct {
	fakeResolver
	calls int
}

func (r *countingResolver) Resolve(ctx context.Context, english, userID string, lang dictionary.Language) (dictionary.Result, error) {
	r.calls++
	return r.fakeResolver.Resolve(ctx, english, userID, lang)
}

// ADR-079 Decision 7: each lookup GET charges one before it resolves.
func TestHandlerChargesOneBeforeResolving(t *testing.T) {
	meter := &fakeMeter{}
	reviews := &fakeWordCounts{count: 2, known: true}
	res := dictionary.Result{ID: "w1", English: "run", Source: dictionary.SourceLocal}

	code, resp := serve(t, newHandler(fakeResolver{res: res}, meter, reviews), "run")

	if code != http.StatusOK || len(meter.charges) != 1 || meter.charges[0] != 1 {
		t.Fatalf("got %d with charges %v, want 200 and [1]", code, meter.charges)
	}
	if resp.LoadCount != 2 || !resp.Known {
		t.Fatalf("response %+v, want the review state kept for old extensions", resp)
	}
}

func TestHandlerOverQuotaResolvesNothing(t *testing.T) {
	setupQuotaTestDB(t)
	resolver := &countingResolver{}

	code, _ := serve(t, newHandler(resolver, &fakeMeter{err: dictionary.ErrQuotaExceeded}, &fakeWordCounts{}), "run")

	if code != http.StatusTooManyRequests || resolver.calls != 0 {
		t.Fatalf("got %d with %d resolutions, want 429 and none", code, resolver.calls)
	}
}

// ADR-029 E2: a meter error other than the quota lets the lookup through.
func TestHandlerFailsOpenWhenTheMeterErrors(t *testing.T) {
	res := dictionary.Result{ID: "w1", English: "run", Source: dictionary.SourceLocal}

	code, _ := serve(t, newHandler(fakeResolver{res: res}, &fakeMeter{err: errors.New("db down")}, &fakeWordCounts{}), "run")

	if code != http.StatusOK {
		t.Fatalf("got %d, want 200", code)
	}
}

func TestHandlerMapsResolverErrorsToStatus(t *testing.T) {
	for _, tc := range []struct {
		err  error
		want int
	}{
		{dictionary.ErrEcdictUnavailable, http.StatusServiceUnavailable},
		{errors.New("db down"), http.StatusBadGateway},
	} {
		reviews := &fakeWordCounts{}
		code, _ := serve(t, newHandler(fakeResolver{err: tc.err}, &fakeMeter{}, reviews), "run")
		if code != tc.want || reviews.calls != 0 {
			t.Errorf("%v: got %d with %d review reads, want %d and none", tc.err, code, reviews.calls, tc.want)
		}
	}
}

func TestHandlerReportsReviewCounts(t *testing.T) {
	reviews := &fakeWordCounts{count: 4}
	res := dictionary.Result{ID: "w1", English: "run", Chinese: "v. 跑", Source: dictionary.SourceLocal}

	code, resp := serve(t, newHandler(fakeResolver{res: res}, &fakeMeter{}, reviews), "run")
	if code != http.StatusOK || resp.Id != "w1" || resp.Chinese != "v. 跑" || resp.LoadCount != 4 || reviews.calls != 1 {
		t.Fatalf("got %d %+v with %d review reads, want 200, w1, LoadCount 4, one read", code, resp, reviews.calls)
	}
}

func TestHandlerSkipsWordCountsOnMiss(t *testing.T) {
	reviews := &fakeWordCounts{}
	res := dictionary.Result{English: "zzxqv", Source: dictionary.SourceMiss}

	code, resp := serve(t, newHandler(fakeResolver{res: res}, &fakeMeter{}, reviews), "zzxqv")
	if code != http.StatusOK || resp.Id != "" || reviews.calls != 0 {
		t.Fatalf("got %d %+v with %d review reads, want 200, no id, no reads", code, resp, reviews.calls)
	}
}

// A failed review read still answers with the definition.
func TestHandlerAnswersWhenWordCountsFails(t *testing.T) {
	reviews := &fakeWordCounts{err: errors.New("locked")}
	res := dictionary.Result{ID: "w1", English: "run", Chinese: "v. 跑", Source: dictionary.SourceLocal}

	code, resp := serve(t, newHandler(fakeResolver{res: res}, &fakeMeter{}, reviews), "run")
	if code != http.StatusOK || resp.Chinese != "v. 跑" || resp.LoadCount != 0 {
		t.Fatalf("got %d %+v, want 200 with the definition and LoadCount 0", code, resp)
	}
}

// ADR-040: a completed lookup tells the client which source answered it, on
// both lookup routes, so a client can tell a timeout from a miss.
func TestLookupRoutesSendTheSource(t *testing.T) {
	gin.SetMode(gin.TestMode)
	for _, source := range []dictionary.Source{
		dictionary.SourceLocal, dictionary.SourceEcdict, dictionary.SourceMiss,
		dictionary.SourceTimeout, dictionary.SourceError,
	} {
		h := newHandler(fakeResolver{res: dictionary.Result{English: "run", Source: source}}, &fakeMeter{}, &fakeWordCounts{})
		r := gin.New()
		r.Use(func(c *gin.Context) { c.Set("user_id", "u1") })
		r.GET("/api/translate", h.Translate)
		r.GET("/api/word/:word", h.TranslateByWord)
		for _, path := range []string{"/api/translate?word=run", "/api/word/run"} {
			w := httptest.NewRecorder()
			r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
			var body map[string]any
			if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
				t.Fatalf("%s (%s): %v: %s", path, source, err, w.Body)
			}
			if w.Code != http.StatusOK || body["Source"] != string(source) {
				t.Errorf("%s: got %d Source=%v, want 200 Source=%q", path, w.Code, body["Source"], source)
			}
		}
	}
}

// ADR-040: the handler tags a completed lookup with its source, which the
// metrics middleware turns into the lookup-latency histogram.
func TestHandlerTagsLookupSource(t *testing.T) {
	for _, tc := range []struct {
		res  dictionary.Result
		err  error
		want string
	}{
		{dictionary.Result{ID: "w1", English: "run", Source: dictionary.SourceLocal}, nil, "local"},
		{dictionary.Result{ID: "w2", English: "run", Source: dictionary.SourceEcdict}, nil, "ecdict"},
		{dictionary.Result{English: "zzxqv", Source: dictionary.SourceMiss}, nil, "miss"},
		// A lookup that never completed is not a lookup-latency sample.
		{dictionary.Result{}, dictionary.ErrEcdictUnavailable, ""},
	} {
		gin.SetMode(gin.TestMode)
		c, _ := translateCtx("run", "u1")
		newHandler(fakeResolver{res: tc.res, err: tc.err}, &fakeMeter{}, &fakeWordCounts{}).translateWord(c, "run")
		if got := c.GetString(metrics.LookupSourceKey); got != tc.want {
			t.Errorf("source %q / err %v: tagged %q, want %q", tc.res.Source, tc.err, got, tc.want)
		}
	}
}

type subscriberForQuota bool

func (s subscriberForQuota) IsActiveSubscriber(context.Context, string) (bool, error) {
	return bool(s), nil
}
func (subscriberForQuota) TopupBalance(context.Context, string) (int64, error) { return 0, nil }

func TestQuotaResponseUsesInjectedSubscription(t *testing.T) {
	for _, tc := range []struct {
		active bool
		want   string
	}{{true, "contact support"}, {false, "Upgrade"}} {
		c, w := translateCtx("run", "u1")
		h := newHandler(fakeResolver{}, &fakeMeter{err: dictionary.ErrQuotaExceeded}, &fakeWordCounts{}).WithQuotaTiers(subscriberForQuota(tc.active))
		h.Translate(c)
		if w.Code != http.StatusTooManyRequests || !strings.Contains(w.Body.String(), tc.want) {
			t.Fatalf("active %v: %d %s", tc.active, w.Code, w.Body.String())
		}
	}
}

// failingLanguages cannot read anyone's explanation language.
type failingLanguages struct{}

func (failingLanguages) ExplanationLanguage(context.Context, string) (dictionary.Language, error) {
	return "", errors.New("db down")
}

// ADR-133: a user who may want English is not answered in Chinese, and the
// refusal costs no quota.
func TestHandlerRefusesWhenTheExplanationLanguageCannotBeRead(t *testing.T) {
	meter := &fakeMeter{}
	resolver := &countingResolver{}

	code, _ := serve(t, newHandler(resolver, meter, &fakeWordCounts{}).WithExplanationLanguages(failingLanguages{}), "run")

	if code != http.StatusServiceUnavailable || len(meter.charges) != 0 || resolver.calls != 0 {
		t.Fatalf("got %d, charges %v, %d resolutions; want 503 and nothing done", code, meter.charges, resolver.calls)
	}
}
func (subscriberForQuota) BetaBalance(context.Context, string) (int64, error) { return 0, nil }
