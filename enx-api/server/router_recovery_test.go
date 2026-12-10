package server

import (
	"bytes"
	"enx-api/config"
	"enx-api/metrics"
	"enx-api/utils/logger"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"runtime"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

// Panic recovery through the production router (ADR-118).

const panicSentinel = "SENTINEL-7f3a"

// sentinelRuntimeError implements runtime.Error; its text holds the sentinel.
type sentinelRuntimeError struct{}

func (sentinelRuntimeError) Error() string { return "runtime failure " + panicSentinel }
func (sentinelRuntimeError) RuntimeError() {}

// isPanicsError's Is panics, as a hostile value could; recovery must never
// call it.
type isPanicsError struct{}

func (isPanicsError) Error() string        { return "is-panics " + panicSentinel }
func (isPanicsError) Is(target error) bool { panic("Is called") }

func sentinelStructType() reflect.Type {
	return reflect.StructOf([]reflect.StructField{{
		Name: "A", Type: reflect.TypeOf(0), Tag: reflect.StructTag(`json:"` + panicSentinel + `"`),
	}})
}

var panicIndex = 5

// panicOutcome is what one panicking request left behind.
type panicOutcome struct {
	status    int
	logs      string
	ginErrors string
	metrics   string
}

func (o panicOutcome) lines(marker string) []string {
	var out []string
	for _, l := range strings.Split(strings.TrimSpace(o.logs), "\n") {
		if strings.Contains(l, marker) {
			out = append(out, l)
		}
	}
	return out
}

func servePanic(t *testing.T, handler gin.HandlerFunc) panicOutcome {
	t.Helper()
	gin.SetMode(gin.TestMode)
	var logs, ginErrors bytes.Buffer
	prev := gin.DefaultErrorWriter
	gin.DefaultErrorWriter = &ginErrors
	t.Cleanup(func() { gin.DefaultErrorWriter = prev })

	m := metrics.New()
	router := setupRouter(nil, config.Default(), m)
	router.GET("/boom", handler)
	// Swap after the router is built so its startup warnings stay out.
	t.Cleanup(logger.Swap(logger.NewConsole(&logs)))
	req := httptest.NewRequest(http.MethodGet, "/boom", nil)
	req.Header.Set("Cookie", "session="+panicSentinel)
	req.Header.Set("Authorization", "Bearer "+panicSentinel)
	req.Header.Set("X-Custom", panicSentinel)
	w := httptest.NewRecorder()
	router.ServeHTTP(w, req)

	scrape := httptest.NewRecorder()
	m.Handler().ServeHTTP(scrape, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	return panicOutcome{status: w.Code, logs: logs.String(), ginErrors: ginErrors.String(), metrics: scrape.Body.String()}
}

func TestPanicBeforeWritingAnswers500AndLogsOneLine(t *testing.T) {
	o := servePanic(t, func(*gin.Context) { panic("boom " + panicSentinel) })

	if o.status != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500", o.status)
	}
	requests := o.lines("\trequest\t")
	if len(requests) != 1 || !strings.Contains(requests[0], `"status": 500`) {
		t.Fatalf("request lines = %q, want one with status 500", requests)
	}
	if want := `route="/boom",status="500"} 1`; !strings.Contains(o.metrics, want) {
		t.Fatalf("metrics lack %s", want)
	}
	panics := o.lines("\tpanic\t")
	if len(panics) != 1 {
		t.Fatalf("panic lines = %q, want 1", panics)
	}
	if !strings.Contains(panics[0], "\terror\t") || !strings.Contains(panics[0], `"error": "string"`) || !strings.Contains(panics[0], `"stack":`) {
		t.Fatalf("panic line = %s", panics[0])
	}
	if strings.Count(strings.TrimSpace(o.logs), "\n") != 1 {
		t.Fatalf("want exactly two physical lines (request + panic), got:\n%s", o.logs)
	}
	if o.ginErrors != "" {
		t.Fatalf("gin error writer got %q", o.ginErrors)
	}
	if strings.Contains(o.logs, panicSentinel) {
		t.Fatalf("log output leaks the sentinel:\n%s", o.logs)
	}
}

func TestPanicErrorIsTheGoTypeOnly(t *testing.T) {
	cases := []struct {
		name    string
		handler gin.HandlerFunc
		want    string
	}{
		{"wrapped runtime.Error", func(*gin.Context) { panic(fmt.Errorf("ctx: %w", sentinelRuntimeError{})) }, "*fmt.wrapError"},
		{"index out of range", func(*gin.Context) { s := []int{1}; _ = s[panicIndex] }, "runtime.boundsError"},
		{"failed type assertion", func(*gin.Context) {
			var x any = reflect.New(sentinelStructType()).Elem().Interface()
			_ = x.(int)
		}, "*runtime.TypeAssertionError"},
		{"zero TypeAssertionError", func(*gin.Context) { panic(&runtime.TypeAssertionError{}) }, "*runtime.TypeAssertionError"},
		{"unnamed struct", func(*gin.Context) { panic(reflect.New(sentinelStructType()).Elem().Interface()) }, "struct"},
		{"panicking Is", func(*gin.Context) { panic(isPanicsError{}) }, "server.isPanicsError"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			o := servePanic(t, tc.handler)
			if o.status != http.StatusInternalServerError {
				t.Fatalf("status = %d, want 500", o.status)
			}
			panics := o.lines("\tpanic\t")
			if len(panics) != 1 || !strings.Contains(panics[0], `"error": "`+tc.want+`"`) {
				t.Fatalf("panic lines = %q, want one with error %s", panics, tc.want)
			}
			if strings.Contains(panics[0], "index out of range") {
				t.Fatalf("runtime message leaked: %s", panics[0])
			}
			if strings.Contains(o.logs, panicSentinel) || o.ginErrors != "" {
				t.Fatalf("leak: logs=%s ginErrors=%q", o.logs, o.ginErrors)
			}
		})
	}
}

func TestPanicAfterCommittedResponseKeepsStatus(t *testing.T) {
	o := servePanic(t, func(c *gin.Context) {
		c.String(http.StatusOK, "partial")
		panic("late " + panicSentinel)
	})
	if o.status != http.StatusOK {
		t.Fatalf("status = %d, want the committed 200", o.status)
	}
	if n := len(o.lines("\tpanic\t")); n != 1 {
		t.Fatalf("panic lines = %d, want 1", n)
	}
}

func TestAbortHandlerPanicIsNotLogged(t *testing.T) {
	o := servePanic(t, func(*gin.Context) { panic(http.ErrAbortHandler) })
	if n := len(o.lines("\tpanic\t")); n != 0 {
		t.Fatalf("panic lines = %d, want 0", n)
	}
	if n := len(o.lines("\trequest\t")); n != 1 {
		t.Fatalf("request lines = %d, want 1", n)
	}
	if o.ginErrors != "" {
		t.Fatalf("gin error writer got %q", o.ginErrors)
	}
}
