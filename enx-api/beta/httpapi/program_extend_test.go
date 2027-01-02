package httpapi_test

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"

	sqlitex "enx-api/schema"
	sqlitextest "enx-api/schema/schematest"

	"gorm.io/gorm"
)

func (e adminEnv) extend(t *testing.T, programID int, body any) (int, map[string]any) {
	t.Helper()
	return e.admin(t, "PATCH", fmt.Sprintf("/admin/beta/programs/%d", programID), body)
}

// storedEndsAt reads the program's ends_at straight from the table.
func (e adminEnv) storedEndsAt(t *testing.T, programID int) *int64 {
	t.Helper()
	var p sqlitex.BetaProgram
	if err := e.db.First(&p, programID).Error; err != nil {
		t.Fatal(err)
	}
	return p.EndsAt
}

func (e adminEnv) wantUnchanged(t *testing.T, label string, programID int, code int) {
	t.Helper()
	if code < 400 || code >= 500 {
		t.Errorf("%s = %d, want a 4xx", label, code)
	}
	if got := e.storedEndsAt(t, programID); got == nil || *got != endsAt {
		t.Errorf("%s changed ends_at to %v, want %d", label, got, endsAt)
	}
}

func TestExtendProgramStoresALaterEnd(t *testing.T) {
	e := newAdminEnv(t)
	programID, _, _ := e.newProgramAndLink(t, 5)

	later := endsAt + time.Hour.Milliseconds()
	code, body := e.extend(t, programID, map[string]any{"ends_at": later})
	if p := obj(t, body, "program"); code != 200 || body["success"] != true || p["ends_at"] != float64(later) {
		t.Fatalf("extend = %d %v, want 200 echoing the new ends_at", code, body)
	}
	if got := e.storedEndsAt(t, programID); got == nil || *got != later {
		t.Errorf("stored ends_at = %v, want %d", got, later)
	}

	// The end of the UTC date 365 calendar days ahead: past now+365×24h (the
	// picker's last day) but inside the safety bound.
	y, m, d := at.UTC().Date()
	farEnd := time.Date(y, m, d+365, 23, 59, 59, 0, time.UTC).UnixMilli()
	if code, body := e.extend(t, programID, map[string]any{"ends_at": farEnd}); code != 200 || obj(t, body, "program")["ends_at"] != float64(farEnd) {
		t.Errorf("extend to %d = %d %v, want 200", farEnd, code, body)
	}
	if got := e.storedEndsAt(t, programID); got == nil || *got != farEnd {
		t.Errorf("stored ends_at = %v, want %d", got, farEnd)
	}
}

func TestExtendProgramRefusesInvalidRequestsAndChangesNothing(t *testing.T) {
	e := newAdminEnv(t)
	programID, _, _ := e.newProgramAndLink(t, 5)

	for name, ends := range map[string]any{
		"equal":               endsAt,
		"earlier":             endsAt - 1,
		"beyond safety bound": at.Add(367*24*time.Hour + time.Millisecond).UnixMilli(),
		"string":              fmt.Sprint(endsAt + 1000),
		"fraction":            json.RawMessage(fmt.Sprintf("%d.5", endsAt+1000)),
		"missing":             nil,
	} {
		code, body := e.extend(t, programID, map[string]any{"ends_at": ends})
		e.wantUnchanged(t, fmt.Sprintf("%s %v", name, body), programID, code)
	}

	code, _ := e.call(t, "PATCH", fmt.Sprintf("/admin/beta/programs/%d", programID), "u1", false, map[string]any{"ends_at": endsAt + 1000})
	e.wantUnchanged(t, "non-admin", programID, code)

	if code, _ := e.extend(t, 9999, map[string]any{"ends_at": endsAt + 1000}); code != 404 {
		t.Errorf("unknown program = %d, want 404", code)
	}
}

func TestExtendProgramRefusesAProgramThatEndedOrIsDue(t *testing.T) {
	later := map[string]any{"ends_at": endsAt + 24*time.Hour.Milliseconds()}

	t.Run("ended by hand", func(t *testing.T) {
		e := newAdminEnv(t)
		programID, _, _ := e.newProgramAndLink(t, 5)
		if code, body := e.admin(t, "POST", fmt.Sprintf("/admin/beta/programs/%d/end", programID), nil); code != 200 {
			t.Fatalf("end = %d %v", code, body)
		}
		code, _ := e.extend(t, programID, later)
		e.wantUnchanged(t, "extend ended program", programID, code)
	})
	for name, now := range map[string]time.Time{
		"past ends_at":    time.UnixMilli(endsAt).Add(time.Hour),
		"exactly ends_at": time.UnixMilli(endsAt),
	} {
		t.Run(name, func(t *testing.T) {
			e := newAdminEnv(t)
			programID, _, _ := e.newProgramAndLink(t, 5)
			*e.clock = now
			code, _ := e.extend(t, programID, later)
			e.wantUnchanged(t, "extend "+name, programID, code)
		})
	}
	// The lock is taken at ends_at although the service sampled a clock before it.
	t.Run("lock taken at ends_at", func(t *testing.T) {
		ends := time.UnixMilli(endsAt)
		db := sqlitextest.Open(t)
		clock, arm := sqlitextest.ClockCrossingAtBegin(db, ends.Add(-time.Second), ends)
		e := newAdminEnvClock(t, db, 1000, clock)
		programID, _, _ := e.newProgramAndLink(t, 5)
		arm()
		code, _ := e.extend(t, programID, later)
		e.wantUnchanged(t, "extend at lock time", programID, code)
	})
	t.Run("legacy program without ends_at", func(t *testing.T) {
		db := openPreChange(t, "ends_at", func(db *gorm.DB) {
			execSQL(t, db, "INSERT INTO beta_programs (id, name, created_at, join_credits) VALUES (1, 'Old', 1, 400)")
		})
		e := newAdminEnvOn(t, db, 1000)
		code, _ := e.extend(t, 1, later)
		if code < 400 || code >= 500 || e.storedEndsAt(t, 1) != nil {
			t.Errorf("extend legacy = %d, ends_at %v, want a 4xx and still NULL", code, e.storedEndsAt(t, 1))
		}
	})
}
