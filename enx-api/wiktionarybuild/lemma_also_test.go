package wiktionarybuild

import (
	"context"
	"database/sql"
	"strings"
	"testing"

	"enx-api/ecdict/ecdicttest"
)

func TestOnlyAFormWithEntriesAndAnECDICTLemmaIsListedInLemmaAlso(t *testing.T) {
	// own is a word with a noun sense of its own; lemma is one that lists forms.
	own := func(word string) string {
		return `{"word":"` + word + `","lang_code":"en","pos":"noun","senses":[{"glosses":["own"]}]}`
	}
	lemma := func(word, form string) string {
		return `{"word":"` + word + `","lang_code":"en","pos":"verb","senses":[{"glosses":["g"]}],"forms":[{"form":"` + form + `","tags":["past"]}]}`
	}
	input := strings.Join([]string{
		own("saw"), lemma("see", "saw"),
		// ECDICT names no lemma.
		own("run"), lemma("rin", "run"),
		// Explained by its lemma already (lemma_preferred).
		own("was"), lemma("be", "was"),
		// No forms row points to the lemma ECDICT names.
		own("felt"), lemma("feel", "felt"), own("fell"),
		// A form of itself and of another word.
		own("lead"), lemma("Lead", "lead"), lemma("leed", "lead"),
		// The lemma ECDICT names is not the first one.
		own("left"), lemma("lef", "left"), lemma("leave", "left"),
		// No entries of its own.
		lemma("go", "went"),
	}, "\n") + "\n"
	opts := newOptions(t, gzipped(t, []byte(input)),
		ecdicttest.Row{Word: "Saw", Exchange: "0:See/1:p"},
		ecdicttest.Row{Word: "run", Exchange: "d:ran/p:ran"},
		ecdicttest.Row{Word: "was", Translation: "be的过去式", Exchange: "0:be/1:p"},
		ecdicttest.Row{Word: "felt", Exchange: "0:fell/1:p"},
		ecdicttest.Row{Word: "lead", Exchange: "0:lead/1:s"},
		ecdicttest.Row{Word: "left", Exchange: "1:pd/0:leave"},
		ecdicttest.Row{Word: "went", Exchange: "0:go/1:p"})
	if err := Run(context.Background(), opts); err != nil {
		t.Fatalf("run: %v", err)
	}
	db := openRO(t, opts.Out)

	assertRows(t, db, `SELECT key, lemma_key FROM lemma_also ORDER BY key`, "left|leave", "saw|see")
	assertRows(t, db, `SELECT key, value FROM meta
		WHERE key IN ('lemma_also_rows', 'builder_version', 'schema_version') ORDER BY key`,
		"builder_version|3", "lemma_also_rows|2", "schema_version|1")
}

func TestECDICTWithoutExchangeFailsBeforeTheSnapshotIsRead(t *testing.T) {
	// Reading this input would fail with a gzip error.
	opts := newOptions(t, []byte("not a gzip file"))
	ecdict, err := sql.Open("sqlite", opts.ECDICT)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ecdict.Exec(`ALTER TABLE stardict DROP COLUMN exchange`); err != nil {
		t.Fatal(err)
	}
	if err := ecdict.Close(); err != nil {
		t.Fatal(err)
	}

	err = Run(context.Background(), opts)

	if err == nil || !strings.Contains(err.Error(), "no such column: exchange") {
		t.Fatalf("err %v, want the missing ECDICT column", err)
	}
}
