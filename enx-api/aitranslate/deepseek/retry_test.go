package deepseek

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"enx-api/config"
)

// stallListener holds the initial TCP connections without starting TLS.
// Only subsequent connections can reach the HTTP handler.
type stallListener struct {
	net.Listener
	stalls   int32
	accepted atomic.Int32
}

func (l *stallListener) Accept() (net.Conn, error) {
	for {
		conn, err := l.Listener.Accept()
		if err != nil {
			return nil, err
		}
		if l.accepted.Add(1) > l.stalls {
			return conn, nil
		}
		go func() {
			defer func() { _ = conn.Close() }()
			_, _ = io.Copy(io.Discard, conn)
		}()
	}
}

func retryServer(t *testing.T, stalls int32, handler http.HandlerFunc) (*DeepSeek, *stallListener) {
	t.Helper()
	srv := httptest.NewUnstartedServer(handler)
	listener := &stallListener{Listener: srv.Listener, stalls: stalls}
	srv.Listener = listener
	srv.StartTLS()
	t.Cleanup(srv.Close)
	d, err := New(config.OpenAICompatible{APIKey: "key", BaseURL: srv.URL}, 3*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	transport, err := d.client.Transport()
	if err != nil {
		t.Fatal(err)
	}
	roots := x509.NewCertPool()
	roots.AddCert(srv.Certificate())
	transport.TLSClientConfig = &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}
	transport.TLSHandshakeTimeout = 50 * time.Millisecond
	return d, listener
}

func TestChatRecoversFromTLSHandshakeTimeout(t *testing.T) {
	var requests atomic.Int32
	d, listener := retryServer(t, 1, func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(translateReply))
	})
	reply, usage, err := d.Chat(context.Background(), "translate_sentence", 0, "system", "Hello")
	if err != nil || reply != "你好" || usage.TotalTokens != 2 {
		t.Fatalf("reply=%q usage=%+v err=%v", reply, usage, err)
	}
	if listener.accepted.Load() != 2 || requests.Load() != 1 {
		t.Fatalf("connections=%d requests=%d", listener.accepted.Load(), requests.Load())
	}
}

func TestProductionHandshakeTimeout(t *testing.T) {
	d, err := New(config.OpenAICompatible{APIKey: "key"}, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	transport, err := d.client.Transport()
	if err != nil {
		t.Fatal(err)
	}
	if transport.TLSHandshakeTimeout != 5*time.Second {
		t.Fatalf("handshake timeout = %v", transport.TLSHandshakeTimeout)
	}
	if d.client.GetClient().Timeout != time.Minute {
		t.Fatal("overall timeout changed")
	}
}

func TestHandshakeRetryLimits(t *testing.T) {
	for _, tc := range []struct {
		name     string
		timeout  time.Duration
		cancel   bool
		attempts int32
	}{
		{"exhausted", 3 * time.Second, false, 2},
		{"deadline during backoff", 100 * time.Millisecond, false, 1},
		{"deadline during second handshake", 175 * time.Millisecond, false, 2},
		{"caller cancellation", 3 * time.Second, true, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d, listener := retryServer(t, 3, func(w http.ResponseWriter, r *http.Request) { t.Error("unexpected HTTP request") })
			d.client.SetTimeout(tc.timeout)
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			if tc.cancel {
				timer := time.AfterFunc(75*time.Millisecond, cancel)
				defer timer.Stop()
			}
			_, usage, err := d.Chat(ctx, "translate_sentence", 0, "system", "Hello")
			if err == nil || usage.TotalTokens != 0 || listener.accepted.Load() != tc.attempts {
				t.Fatalf("usage=%+v err=%v connections=%d, want %d", usage, err, listener.accepted.Load(), tc.attempts)
			}
			if (tc.name == "deadline during second handshake" || tc.name == "deadline during backoff") && !errors.Is(err, context.DeadlineExceeded) {
				t.Fatalf("shared deadline: %v", err)
			}
			if tc.cancel && !errors.Is(err, context.Canceled) {
				t.Fatalf("caller cancellation: %v", err)
			}
		})
	}
}

func TestChatDoesNotRetryOtherFailures(t *testing.T) {
	for _, tc := range []struct {
		name    string
		status  int
		body    string
		wait    bool
		badCert bool
	}{
		{name: "rate limit", status: 429}, {name: "server error", status: 503}, {name: "malformed", status: 200, body: "invalid JSON"}, {name: "read timeout", wait: true}, {name: "certificate error", badCert: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var requests atomic.Int32
			d, listener := retryServer(t, 0, func(w http.ResponseWriter, r *http.Request) {
				requests.Add(1)
				if tc.wait {
					time.Sleep(200 * time.Millisecond)
					return
				}
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			})
			if tc.wait {
				transport, err := d.client.Transport()
				if err != nil {
					t.Fatal(err)
				}
				transport.ResponseHeaderTimeout = 50 * time.Millisecond
			}
			if tc.badCert {
				transport, err := d.client.Transport()
				if err != nil {
					t.Fatal(err)
				}
				transport.TLSClientConfig.RootCAs = x509.NewCertPool()
			}
			_, _, err := d.Chat(context.Background(), "translate_sentence", 0, "system", "Hello")
			wantRequests := int32(1)
			if tc.badCert {
				wantRequests = 0
			}
			if err == nil || listener.accepted.Load() != 1 || requests.Load() != wantRequests {
				t.Fatalf("err=%v connections=%d requests=%d", err, listener.accepted.Load(), requests.Load())
			}
		})
	}
}

// RetryServer exposes the local TLS fixture to the external handler test only.
func RetryServer(t *testing.T, stalls int32, handler http.HandlerFunc) *DeepSeek {
	d, _ := retryServer(t, stalls, handler)
	return d
}

func TestHandshakeTimeoutAfterRedirectDoesNotResubmitChat(t *testing.T) {
	d, listener := retryServer(t, 2, func(w http.ResponseWriter, r *http.Request) { t.Error("unexpected HTTP request") })
	target := d.baseURL
	var submissions atomic.Int32
	first := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		submissions.Add(1)
		http.Redirect(w, r, target, http.StatusTemporaryRedirect)
	}))
	t.Cleanup(first.Close)
	d.baseURL = first.URL
	_, _, err := d.Chat(context.Background(), "translate_sentence", 0, "system", "Hello")
	if err == nil || !strings.Contains(err.Error(), "TLS handshake timeout") || submissions.Load() != 1 || listener.accepted.Load() != 1 {
		t.Fatalf("err=%v submissions=%d redirected connections=%d", err, submissions.Load(), listener.accepted.Load())
	}
}
