package wiktionarybuild

import (
	"context"
	"crypto/sha256"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"testing"
)

func pronunciationOptions(t *testing.T, input []byte) Options {
	t.Helper()
	path := filepath.Join(t.TempDir(), "input.jsonl.gz")
	if err := os.WriteFile(path, input, 0600); err != nil {
		t.Fatal(err)
	}
	return Options{Input: path, Out: filepath.Join(t.TempDir(), "recordings.jsonl"), SourceDate: "2026-10-30", Log: io.Discard}
}

const pronunciationFixture = `{"word":"went","lang_code":"en","pos":"verb","senses":[{"form_of":[{"word":"go"}]}],"sounds":[{"audio":"went.ogg","ipa":"/wɛnt/","tags":["US"]},{"audio":"go.ogg","form":"go"},{"audio":"went.ogg","ipa":"/wɛnt/","tags":["US"]},{"audio":"went.ogg","ipa":"/different/"},{"audio":"unknown.ogg","form":""},{"ipa":"/adjacent/"},{"audio":" "}]}
{"word":"dog","lang_code":"en","sounds":[{"audio":"list.ogg","form":"dogs or cats"},{"audio":"list2.ogg","form":"dogs AND cats"},{"audio":"phrase.ogg","form":"hot dog"}]}
{"word":"Dog’s","lang_code":"en","sounds":[{"audio":"dog's.ogg"}]}
{"word":"read","lang_code":"en","pos":"verb","senses":[{"glosses":["interpret text"],"senseid":["en:read:1"]}],"sounds":[{"audio":"read.ogg","ipa":"/riːd/","sense":"present"}]}
{"word":"read","lang_code":"en","pos":"verb","sounds":[{"audio":"read.ogg","ipa":"/rɛd/"}]}
{"lang_code":"fr","word":"went","sounds":[{"audio":"fr.ogg"}]}`

func TestPronunciationCandidates(t *testing.T) {
	input := gzipped(t, []byte(pronunciationFixture))
	opts := pronunciationOptions(t, input)
	if err := os.WriteFile(filepath.Join(filepath.Dir(opts.Input), "SHA256SUMS"), []byte(fmt.Sprintf("%x  input.jsonl.gz\n", sha256.Sum256(input))), 0600); err != nil {
		t.Fatal(err)
	}
	want := fmt.Sprintf(`{"key":"went","file":"went.ogg","entry":{"word":"went","pos":"verb","senses":[{"form_of":[{"word":"go"}]}]},"recording":{"audio":"went.ogg","ipa":"/wɛnt/","tags":["US"]}}
{"key":"go","file":"go.ogg","entry":{"word":"went","pos":"verb","senses":[{"form_of":[{"word":"go"}]}]},"recording":{"audio":"go.ogg","form":"go"}}
{"key":"went","file":"went.ogg","entry":{"word":"went","pos":"verb","senses":[{"form_of":[{"word":"go"}]}]},"recording":{"audio":"went.ogg","ipa":"/different/"}}
{"file":"unknown.ogg","entry":{"word":"went","pos":"verb","senses":[{"form_of":[{"word":"go"}]}]},"recording":{"audio":"unknown.ogg","form":""}}
{"file":"list.ogg","entry":{"word":"dog"},"recording":{"audio":"list.ogg","form":"dogs or cats"}}
{"file":"list2.ogg","entry":{"word":"dog"},"recording":{"audio":"list2.ogg","form":"dogs AND cats"}}
{"key":"hot dog","file":"phrase.ogg","entry":{"word":"dog"},"recording":{"audio":"phrase.ogg","form":"hot dog"}}
{"key":"dog's","file":"dog's.ogg","entry":{"word":"Dog’s"},"recording":{"audio":"dog's.ogg"}}
{"key":"read","file":"read.ogg","entry":{"word":"read","pos":"verb","senses":[{"glosses":["interpret text"],"senseid":["en:read:1"]}]},"recording":{"audio":"read.ogg","ipa":"/riːd/","sense":"present"}}
{"key":"read","file":"read.ogg","entry":{"word":"read","pos":"verb"},"recording":{"audio":"read.ogg","ipa":"/rɛd/"}}
{"format_version":1,"source_date":"2026-10-30","input_sha256":"%x"}
`, sha256.Sum256(input))
	for i := 0; i < 2; i++ {
		opts.Out = filepath.Join(filepath.Dir(opts.Out), fmt.Sprintf("recordings-%d.jsonl", i))
		if err := RunPronunciation(context.Background(), opts); err != nil {
			t.Fatal(err)
		}
		got, err := os.ReadFile(opts.Out)
		if err != nil {
			t.Fatal(err)
		}
		if string(got) != want {
			t.Fatalf("got:\n%s\nwant:\n%s", got, want)
		}
	}
}

func TestPronunciationFailureLeavesNothing(t *testing.T) {
	good := gzipped(t, []byte(`{"lang_code":"en","word":"dog","sounds":[{"audio":"dog.ogg"}]}`))
	for _, tc := range []struct {
		name       string
		input      []byte
		date, sums string
	}{
		{name: "bad JSON", input: gzipped(t, []byte(`{"lang_code":`))},
		{name: "null entry", input: gzipped(t, []byte(`null`))},
		{name: "wrong word type", input: gzipped(t, []byte(`{"lang_code":"en","word":3}`))},
		{name: "wrong audio type", input: gzipped(t, []byte(`{"lang_code":"en","word":"dog","sounds":[{"audio":3}]}`))},
		{name: "wrong form type", input: gzipped(t, []byte(`{"lang_code":"en","word":"dog","sounds":[{"audio":"dog.ogg","form":3}]}`))},
		{name: "truncated gzip", input: good[:len(good)-5]},
		{name: "corrupt gzip", input: append(append([]byte{}, good[:len(good)-8]...), make([]byte, 8)...)},
		{name: "checksum mismatch", input: good, sums: fmt.Sprintf("%064d  input.jsonl.gz\n", 0)},
		{name: "invalid checksum", input: good, sums: "bad  input.jsonl.gz\n"},
		{name: "conflicting checksum", input: good, sums: fmt.Sprintf("%x  input.jsonl.gz\n%064d  input.jsonl.gz\n", sha256.Sum256(good), 0)},
		{name: "invalid date", input: good, date: "2026-02-30"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			opts := pronunciationOptions(t, tc.input)
			if tc.date != "" {
				opts.SourceDate = tc.date
			}
			if tc.sums != "" {
				if err := os.WriteFile(filepath.Join(filepath.Dir(opts.Input), "SHA256SUMS"), []byte(tc.sums), 0600); err != nil {
					t.Fatal(err)
				}
			}
			if err := RunPronunciation(context.Background(), opts); err == nil {
				t.Fatal("expected error")
			}
			if names := dirNames(t, filepath.Dir(opts.Out)); len(names) != 0 {
				t.Fatalf("output directory holds %q", names)
			}
		})
	}
}
