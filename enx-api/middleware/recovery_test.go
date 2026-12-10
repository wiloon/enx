package middleware

import (
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"syscall"
	"testing"

	"github.com/gin-gonic/gin"
)

type panickingError struct{}

func (panickingError) Error() string  { panic("Error called") }
func (panickingError) Is(error) bool  { panic("Is called") }
func (panickingError) Unwrap() error  { panic("Unwrap called") }
func (panickingError) String() string { panic("String called") }

func TestPanicTypeName(t *testing.T) {
	unnamed := reflect.New(reflect.StructOf([]reflect.StructField{
		{Name: "A", Type: reflect.TypeOf(0), Tag: `json:"secret"`},
	})).Interface()
	cases := []struct {
		name string
		v    any
		want string
	}{
		{"string", "boom", "string"},
		{"pointer to named", errors.New("x"), "*errors.errorString"},
		{"wrapped", fmt.Errorf("w: %w", errors.New("x")), "*fmt.wrapError"},
		{"value whose methods panic", panickingError{}, "middleware.panickingError"},
		{"unnamed struct", struct{ A int }{1}, "struct"},
		{"pointer to unnamed struct", &struct{ A int }{1}, "*struct"},
		{"unnamed struct with tag", unnamed, "*struct"},
		{"map", map[string]int{}, "map"},
		{"nil", nil, "nil"},
	}
	for _, tc := range cases {
		if got := panicTypeName(tc.v); got != tc.want {
			t.Errorf("%s: got %q, want %q", tc.name, got, tc.want)
		}
	}
}

func TestIsBrokenConnection(t *testing.T) {
	opErr := func(errno syscall.Errno) error {
		return &net.OpError{Err: &os.SyscallError{Syscall: "write", Err: errno}}
	}
	cases := []struct {
		name string
		v    any
		want bool
	}{
		{"abort handler", http.ErrAbortHandler, true},
		{"op error EPIPE", opErr(syscall.EPIPE), true},
		{"op error ECONNRESET", opErr(syscall.ECONNRESET), true},
		{"syscall error", &os.SyscallError{Err: syscall.EPIPE}, true},
		{"bare errno", syscall.EPIPE, true},
		{"other errno", syscall.ENOENT, false},
		{"op error other errno", opErr(syscall.ENOENT), false},
		{"wrapped abort handler", fmt.Errorf("%w", http.ErrAbortHandler), false},
		{"panicking Is", panickingError{}, false},
		{"string", "boom", false},
		{"nil", nil, false},
		{"uncomparable", map[string]int{}, false},
	}
	for _, tc := range cases {
		if got := isBrokenConnection(tc.v); got != tc.want {
			t.Errorf("%s: got %v, want %v", tc.name, got, tc.want)
		}
	}
}

func TestRecoveryLeavesAbortedResponseUnwritten(t *testing.T) {
	gin.SetMode(gin.TestMode)
	var written bool
	var errs int
	var lines []logLine
	r := gin.New()
	r.Use(func(c *gin.Context) {
		c.Next()
		written = c.Writer.Written()
		errs = len(c.Errors)
	})
	r.Use(Recovery(recordLog(&lines)))
	r.GET("/x", func(*gin.Context) { panic(http.ErrAbortHandler) })
	r.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/x", nil))

	if written {
		t.Fatal("response was written, want it left unwritten")
	}
	if errs != 1 {
		t.Fatalf("c.Errors has %d entries, want 1", errs)
	}
	if len(lines) != 0 {
		t.Fatalf("logged %+v, want no panic line", lines)
	}
}

func TestRecoveryLogsTypeAndFrames(t *testing.T) {
	gin.SetMode(gin.TestMode)
	var lines []logLine
	r := gin.New()
	r.Use(Recovery(recordLog(&lines)))
	r.GET("/x", func(*gin.Context) { panic("secret-word") })
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/x", nil))

	if w.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500", w.Code)
	}
	if len(lines) != 1 || lines[0].msg != "panic" || len(lines[0].fields) != 2 {
		t.Fatalf("got %+v, want one panic line with two fields", lines)
	}
	f := lines[0].fields
	stack, _ := f["stack"].(string)
	if f["error"] != "string" || !strings.Contains(stack, "recovery_test.go:") {
		t.Fatalf("got %+v", f)
	}
}
