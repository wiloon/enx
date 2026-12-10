package middleware

import (
	"net"
	"net/http"
	"os"
	"reflect"
	"runtime"
	"strconv"
	"strings"
	"syscall"

	"github.com/gin-gonic/gin"
)

// Recovery turns a handler panic into a 500 and one structured log line
// (ADR-118): message "panic", with `error`, the Go type of the recovered
// value, and `stack`, the panicking goroutine's frames as function and
// file:line. The value's text, the request and its headers are never
// logged, and nothing is written to gin's error writer. Pass logger.Errorw
// as log.
//
// A broken connection (client disconnect, http.ErrAbortHandler) is not a
// panic: it is attached to c.Errors, the response is left unwritten and
// nothing is logged. A response already committed keeps its status.
func Recovery(log func(msg string, keysAndValues ...interface{})) gin.HandlerFunc {
	return func(c *gin.Context) {
		defer func() {
			v := recover()
			if v == nil {
				return
			}
			if isBrokenConnection(v) {
				if err, ok := v.(error); ok {
					_ = c.Error(err)
				}
				c.Abort()
				return
			}
			log("panic", "error", panicTypeName(v), "stack", panicStack())
			if c.Writer.Written() {
				c.Abort()
				return
			}
			c.AbortWithStatus(http.StatusInternalServerError)
		}()
		c.Next()
	}
}

// isBrokenConnection reports whether v is http.ErrAbortHandler or a
// EPIPE/ECONNRESET network error. It calls no method on v (no errors.Is,
// Unwrap, Error), only comparisons and type assertions, and treats v as an
// ordinary panic if even that panics.
func isBrokenConnection(v any) (broken bool) {
	defer func() {
		if recover() != nil {
			broken = false
		}
	}()
	if v == http.ErrAbortHandler {
		return true
	}
	if opErr, ok := v.(*net.OpError); ok {
		v = opErr.Err
	}
	if sysErr, ok := v.(*os.SyscallError); ok {
		v = sysErr.Err
	}
	errno, ok := v.(syscall.Errno)
	return ok && (errno == syscall.EPIPE || errno == syscall.ECONNRESET)
}

// panicTypeName is the Go type of v, never its text: a named type keeps its
// package-qualified name and pointer prefix ("*fmt.wrapError"); an unnamed
// type reduces to its kind ("struct"), since its string can embed struct
// tags.
func panicTypeName(v any) string {
	t := reflect.TypeOf(v)
	if t == nil {
		return "nil"
	}
	stars := 0
	for t.Kind() == reflect.Pointer {
		stars++
		t = t.Elem()
	}
	name := t.Kind().String()
	if t.Name() != "" {
		name = t.String()
	}
	return strings.Repeat("*", stars) + name
}

// panicStack lists the calling goroutine's frames as "function file:line",
// one per line (the encoder escapes the newlines, so the log line stays one
// physical line). Unlike debug.Stack it carries no argument values.
func panicStack() string {
	pcs := make([]uintptr, 64)
	n := runtime.Callers(3, pcs)
	frames := runtime.CallersFrames(pcs[:n])
	var b strings.Builder
	for {
		f, more := frames.Next()
		b.WriteString(f.Function + " " + f.File + ":" + strconv.Itoa(f.Line))
		if !more {
			break
		}
		b.WriteByte('\n')
	}
	return b.String()
}
