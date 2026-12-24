package wiktionarybuild

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"unicode"

	"enx-api/dictionary/wordform"
)

// RunPronunciation extracts recording candidates independently of dictionary definitions.
// The final JSONL record carries provenance for the preceding candidates.
func RunPronunciation(ctx context.Context, opts Options) error {
	if opts.Input == "" || opts.Out == "" {
		return errors.New("-input, -out and -source-date are required")
	}
	input, wantSum, err := openBuildInput(opts)
	if err != nil {
		return err
	}
	defer func() { _ = input.Close() }()

	tmp, err := os.CreateTemp(filepath.Dir(opts.Out), "."+filepath.Base(opts.Out)+".*.tmp")
	if err != nil {
		return err
	}
	defer func() { _ = tmp.Close(); _ = os.Remove(tmp.Name()) }()
	seen := map[string]struct{}{}
	sum, err := checkedInput(input, wantSum, func(compressed io.Reader) error {
		return streamLines(ctx, compressed, func(line []byte) error {
			candidates, err := recordingCandidates(line)
			if err != nil {
				return err
			}
			for _, candidate := range candidates {
				if err := ctx.Err(); err != nil {
					return err
				}
				row, err := json.Marshal(candidate)
				if err != nil {
					return err
				}
				if _, exists := seen[string(row)]; exists {
					continue
				}
				seen[string(row)] = struct{}{}
				if _, err := tmp.Write(append(row, '\n')); err != nil {
					return err
				}
			}
			return nil
		})
	})
	if err != nil {
		return err
	}
	meta := candidateProvenance{1, opts.SourceDate, sum}
	if err := json.NewEncoder(tmp).Encode(meta); err != nil {
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return publish(ctx, tmp.Name(), opts.Out)
}

type candidateProvenance struct {
	Version     int    `json:"format_version"`
	SourceDate  string `json:"source_date"`
	InputSHA256 string `json:"input_sha256"`
}

type recordingContext struct {
	Word            string  `json:"word"`
	Pos             string  `json:"pos,omitempty"`
	EtymologyNumber *number `json:"etymology_number,omitempty"`
	Senses          []struct {
		Glosses    []string `json:"glosses,omitempty"`
		RawGlosses []string `json:"raw_glosses,omitempty"`
		Tags       []string `json:"tags,omitempty"`
		ID         string   `json:"id,omitempty"`
		SenseID    []string `json:"senseid,omitempty"`
		FormOf     []target `json:"form_of,omitempty"`
		AltOf      []target `json:"alt_of,omitempty"`
	} `json:"senses,omitempty"`
}

type recordingCandidate struct {
	Key       string           `json:"key,omitempty"`
	File      string           `json:"file"`
	Entry     recordingContext `json:"entry"`
	Recording map[string]any   `json:"recording"`
}

func recordingCandidates(line []byte) ([]recordingCandidate, error) {
	var lang struct {
		Code *string `json:"lang_code"`
	}
	if err := json.Unmarshal(line, &lang); err != nil {
		return nil, err
	}
	if lang.Code == nil {
		return nil, errors.New("entry lacks lang_code")
	}
	if *lang.Code != "en" {
		return nil, nil
	}
	var entry struct {
		recordingContext
		Sounds []map[string]any `json:"sounds"`
	}
	decoder := json.NewDecoder(bytes.NewReader(line))
	decoder.UseNumber()
	if err := decoder.Decode(&entry); err != nil {
		return nil, err
	}
	if strings.TrimSpace(entry.Word) == "" {
		return nil, errors.New("entry lacks English word")
	}
	var candidates []recordingCandidate
	for _, sound := range entry.Sounds {
		audio, ok := sound["audio"].(string)
		if !ok && sound["audio"] != nil {
			return nil, errors.New("sound audio must be a string")
		}
		if strings.TrimSpace(audio) == "" || strings.ContainsAny(audio, "/\\\r\n") {
			continue
		}
		key := wordform.PronunciationKey(entry.Word)
		if restriction, exists := sound["form"]; exists {
			key = ""
			if form, ok := restriction.(string); ok && literalForm(form) {
				key = wordform.PronunciationKey(form)
			} else if !ok && restriction != nil {
				return nil, errors.New("sound form must be a string")
			}
		}
		candidates = append(candidates, recordingCandidate{key, audio, entry.recordingContext, sound})
	}
	return candidates, nil
}

// Empty restrictions, annotation punctuation and possible lists are uncertain.
func literalForm(form string) bool {
	if strings.TrimSpace(form) == "" || strings.TrimSpace(form) != form {
		return false
	}
	words := strings.Fields(strings.ToLower(form))
	for i, word := range words {
		if i > 0 && i < len(words)-1 && (word == "or" || word == "and") {
			return false
		}
	}
	return strings.IndexFunc(form, func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsMark(r) && !unicode.IsNumber(r) && !strings.ContainsRune(" '-’", r)
	}) == -1
}
