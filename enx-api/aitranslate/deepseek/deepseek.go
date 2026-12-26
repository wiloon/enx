// Package deepseek offers the AI provider's chats on DeepSeek's
// OpenAI-compatible Chat Completions API (https://api.deepseek.com). There is
// no separate "international" vs "China" DeepSeek account/endpoint (unlike
// MiniMax, see minimax.go) -- one api-key, one base URL, used globally.
package deepseek

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http/httptrace"
	"net/url"
	"sync/atomic"
	"time"

	"enx-api/aitranslate/aiusage"
	"enx-api/aitranslate/openaicompat"
	"enx-api/config"
	"enx-api/platform/logger"

	"github.com/go-resty/resty/v2"
)

const (
	// deepseek-flash is DeepSeek-V4.1-Flash (2026-09-10). The older
	// deepseek-chat / deepseek-reasoner names were due to retire on
	// 2026-07-24. Flash thinks by default; chat() turns that off, see
	// thinkingDisabled.
	defaultModel   = "deepseek-flash"
	defaultBaseURL = "https://api.deepseek.com"
)

type DeepSeek struct {
	apiKey string
	model  string
	// rephraseModel is used for the rephrase feature only (ADR-012); empty
	// means "use model". Mirrors kimi's per-feature model override.
	rephraseModel string
	baseURL       string
	client        *resty.Client
}

func (d *DeepSeek) modelForRephrase() string {
	if d.rephraseModel != "" {
		return d.rephraseModel
	}
	return d.model
}

// New builds a DeepSeek client from config.toml (sentence-translate.deepseek.*)
// and the DEEPSEEK_API_KEY environment variable. It returns an error
// immediately if the API key is missing, so a "provider = deepseek"
// misconfiguration is caught at startup rather than on the first request.
func New(c config.OpenAICompatible, timeout time.Duration) (*DeepSeek, error) {
	apiKey := c.APIKey.Reveal()
	if apiKey == "" {
		return nil, fmt.Errorf("deepseek: DEEPSEEK_API_KEY is not set")
	}

	model := c.Model
	if model == "" {
		model = defaultModel
	}
	baseURL := c.BaseURL
	if baseURL == "" {
		baseURL = defaultBaseURL
	}

	client := resty.New().SetTimeout(timeout)
	transport, err := client.Transport()
	if err != nil {
		return nil, fmt.Errorf("deepseek: configure transport: %w", err)
	}
	transport.TLSHandshakeTimeout = 5 * time.Second

	return &DeepSeek{
		apiKey:        apiKey,
		model:         model,
		rephraseModel: c.RephraseModel,
		baseURL:       baseURL,
		client:        client,
	}, nil
}

// thinking is DeepSeek's thinking-mode switch
// (https://api-docs.deepseek.com/guides/thinking_mode). It defaults to on,
// which makes a one-line translation several times slower and ignores
// temperature, so every request sends thinkingDisabled.
type thinking struct {
	Type string `json:"type"`
}

var thinkingDisabled = thinking{Type: "disabled"}

func (d *DeepSeek) chat(ctx context.Context, feature, model string, temperature float64, systemPrompt, userContent string) (string, aiusage.Usage, error) {
	if timeout := d.client.GetClient().Timeout; timeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, timeout)
		defer cancel()
	}
	endpoint := openaicompat.Endpoint{
		Provider: "deepseek",
		BaseURL:  d.baseURL,
		APIKey:   d.apiKey,
		Extra:    map[string]any{"thinking": thinkingDisabled},
	}
	prompt := openaicompat.Prompt{Feature: feature, Model: model, Temperature: temperature, System: systemPrompt, User: userContent}
	var connected atomic.Bool
	traced := httptrace.WithClientTrace(ctx, &httptrace.ClientTrace{GotConn: func(httptrace.GotConnInfo) { connected.Store(true) }})
	reply, usage, err := openaicompat.Chat(traced, d.client, endpoint, prompt)
	if connected.Load() || !tlsHandshakeTimeout(err) || ctx.Err() != nil {
		return reply, usage, err
	}
	timer := time.NewTimer(100 * time.Millisecond)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return "", aiusage.Usage{}, ctx.Err()
	case <-timer.C:
	}
	if ctx.Err() != nil {
		return "", aiusage.Usage{}, ctx.Err()
	}
	logger.Infow("ai_transport_retry", "provider", "deepseek", "reason", "tls_handshake_timeout", "attempt", 2)
	return openaicompat.Chat(ctx, d.client, endpoint, prompt)
}

// Chat is the llm.Chat for every feature except rephrase.
func (d *DeepSeek) Chat(ctx context.Context, feature string, temperature float64, systemPrompt, userContent string) (string, aiusage.Usage, error) {
	return d.chat(ctx, feature, d.model, temperature, systemPrompt, userContent)
}

// RephraseChat is the llm.Chat for rephrase, on the rephrase model (ADR-012).
func (d *DeepSeek) RephraseChat(ctx context.Context, feature string, temperature float64, systemPrompt, userContent string) (string, aiusage.Usage, error) {
	return d.chat(ctx, feature, d.modelForRephrase(), temperature, systemPrompt, userContent)
}

// net/http exposes its handshake timeout as an unexported net.Error.
// Match its specific message, and only retry before GotConn has fired.
func tlsHandshakeTimeout(err error) bool {
	var requestErr *url.Error
	if !errors.As(err, &requestErr) {
		return false
	}
	timeout, ok := requestErr.Err.(net.Error)
	return ok && timeout.Timeout() && timeout.Error() == "net/http: TLS handshake timeout"
}
