package wiktionarycheck

import (
	"bytes"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

// run executes name in dir and returns its stdout, stderr and exit code.
func run(t *testing.T, dir, name string, args ...string) (stdout, stderr string, code int) {
	t.Helper()
	cmd := exec.Command(name, args...)
	cmd.Dir = dir
	var out, errw bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &errw
	err := cmd.Run()
	var exit *exec.ExitError
	switch {
	case errors.As(err, &exit):
		code = exit.ExitCode()
	case err != nil:
		t.Fatalf("%s %v: %v", name, args, err)
	}
	return out.String(), errw.String(), code
}

// The Task wrappers must hand the commands the same arguments `go run` gets,
// paths with spaces and a multiword WORDS included.
func TestTheTaskWrappersMatchTheCommands(t *testing.T) {
	if testing.Short() {
		t.Skip("builds the commands")
	}
	if _, err := exec.LookPath("task"); err != nil {
		t.Skip("task is not installed")
	}
	api, err := filepath.Abs("..")
	if err != nil {
		t.Fatal(err)
	}
	file := copyOf(t, fixtureFile(t), "wiktionary-2026-10-30.db")
	spaced := filepath.Join(t.TempDir(), "a dir with spaces")
	if err := os.Mkdir(spaced, 0o700); err != nil {
		t.Fatal(err)
	}
	spacedFile := filepath.Join(spaced, "wiktionary-2026-10-30.db")
	if err := os.Rename(file, spacedFile); err != nil {
		t.Fatal(err)
	}
	previous := copyOf(t, fixtureFile(t), "wiktionary-2026-10-30_r1.db")
	execSQL(t, previous, `UPDATE meta SET value = '1000' WHERE key = 'entries_rows'`)

	bin := t.TempDir()
	for _, name := range []string{"wiktionary-check", "wiktionary-spotcheck"} {
		if _, stderr, code := run(t, api, "go", "build", "-o", filepath.Join(bin, name), "./cmd/"+name); code != 0 {
			t.Fatalf("build %s: %s", name, stderr)
		}
	}

	t.Run("spotcheck", func(t *testing.T) {
		words := "multi,kick the bucket"
		goOut, _, goCode := run(t, api, "go", "run", "./cmd/wiktionary-spotcheck", "-file", spacedFile, "-words", words)
		taskOut, _, taskCode := run(t, api, "task", "wiktionary:spotcheck", "FILE="+spacedFile, "WORDS="+words)
		builtOut, _, builtCode := run(t, api, filepath.Join(bin, "wiktionary-spotcheck"), "-file", spacedFile, "-words", words)
		if goCode != 0 || taskCode != 0 || builtCode != 0 {
			t.Fatalf("codes: go run %d, task %d, built %d; want 0", goCode, taskCode, builtCode)
		}
		wantContains(t, "built output", builtOut, "### multi\n", "### kick the bucket\n(no definition)\n")
		if goOut != builtOut || taskOut != builtOut {
			t.Errorf("outputs differ:\ngo run:\n%s\ntask:\n%s\nbuilt:\n%s", goOut, taskOut, builtOut)
		}
	})

	t.Run("check failing", func(t *testing.T) {
		// The fixture is far below the production floors, and previous is
		// larger, so the check fails; EXPECT_CHANGE only waives the drop.
		goOut, goErr, goCode := run(t, api, "go", "run", "./cmd/wiktionary-check", "-file", spacedFile, "-previous", previous, "-expect-change")
		taskOut, taskErr, taskCode := run(t, api, "task", "wiktionary:check", "FILE="+spacedFile, "PREVIOUS="+previous, "EXPECT_CHANGE=1")
		builtOut, builtErr, builtCode := run(t, api, filepath.Join(bin, "wiktionary-check"), "-file", spacedFile, "-previous", previous, "-expect-change")
		if builtCode != 1 {
			t.Fatalf("built exit code %d, want 1; stderr %s", builtCode, builtErr)
		}
		wantContains(t, "go run stderr", goErr, "exit status 1", "count entries_rows")
		wantContains(t, "task stderr", taskErr, "count entries_rows")
		if goCode == 0 || taskCode == 0 {
			t.Errorf("go run exit %d, task exit %d; want nonzero", goCode, taskCode)
		}
		if goOut != builtOut || taskOut != builtOut {
			t.Errorf("tables differ:\ngo run:\n%s\ntask:\n%s\nbuilt:\n%s", goOut, taskOut, builtOut)
		}
		wantContains(t, "table", builtOut, "entries_rows: 1000 → 13")
	})

	t.Run("check without EXPECT_CHANGE fails on the drop", func(t *testing.T) {
		_, taskErr, taskCode := run(t, api, "task", "wiktionary:check", "FILE="+spacedFile, "PREVIOUS="+previous)
		if taskCode == 0 {
			t.Error("task exit 0, want nonzero")
		}
		wantContains(t, "task stderr", taskErr, "entries_rows fell")
	})

	t.Run("a missing file is exit 2", func(t *testing.T) {
		_, _, code := run(t, api, filepath.Join(bin, "wiktionary-check"), "-file", filepath.Join(spaced, "absent.db"))
		if code != 2 {
			t.Errorf("exit %d, want 2", code)
		}
		_, _, code = run(t, api, filepath.Join(bin, "wiktionary-spotcheck"))
		if code != 2 {
			t.Errorf("exit %d without -file, want 2", code)
		}
	})
}
