package beta

import "time"

// UserMembership is one beta a user joined, with its program's name, as the
// admin user detail and the current-account view read it (ADR-102).
type UserMembership struct {
	ProgramID      int64
	Program        string
	StartedAt      time.Time
	EndedAt        *time.Time
	EndReason      string // "program_ended" or "removed" once EndedAt is set
	CreditsGranted int64
	// ProgramEndsAt is the program's scheduled end, nil for a legacy program
	// with none (ADR-123).
	ProgramEndsAt *time.Time
}
