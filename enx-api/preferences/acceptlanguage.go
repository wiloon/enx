package preferences

import (
	"context"
	"strings"
)

type acceptLanguageKey struct{}

// WithAcceptLanguage returns a context that carries the raw Accept-Language
// header of the request, for the explanation language to be inferred from
// (ADR-129 Decision 2). The edge passes the header as a plain string, so this
// package imports no HTTP.
func WithAcceptLanguage(ctx context.Context, header string) context.Context {
	return context.WithValue(ctx, acceptLanguageKey{}, header)
}

func acceptLanguageFrom(ctx context.Context) string {
	header, _ := ctx.Value(acceptLanguageKey{}).(string)
	return header
}

// ExplanationLanguageFromAcceptLanguage infers an explanation language from
// an Accept-Language header: the first tag decides, a primary subtag `zh`
// (any case) gives zh-Hans and any other tag gives en. A missing, empty or
// unparsable header infers nothing (ok is false).
func ExplanationLanguageFromAcceptLanguage(header string) (language string, ok bool) {
	first, _, _ := strings.Cut(header, ",")
	tag, _, _ := strings.Cut(first, ";")
	tag = strings.TrimSpace(tag)
	if !validLanguageTag(tag) {
		return "", false
	}
	primary, _, _ := strings.Cut(tag, "-")
	if strings.EqualFold(primary, "zh") {
		return ExplanationLanguageZhHans, true
	}
	return ExplanationLanguageEnglish, true
}

// validLanguageTag accepts letters and digits in hyphen-separated subtags of
// 1 to 8 characters, starting with an alphabetic primary subtag. "*" and
// anything else is not a tag.
func validLanguageTag(tag string) bool {
	for i, subtag := range strings.Split(tag, "-") {
		if len(subtag) < 1 || len(subtag) > 8 {
			return false
		}
		for _, r := range subtag {
			letter := r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z'
			digit := r >= '0' && r <= '9'
			if !letter && (i == 0 || !digit) {
				return false
			}
		}
	}
	return true
}
