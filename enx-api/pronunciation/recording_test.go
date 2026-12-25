package pronunciation

import "testing"

func TestSelectAccentRanking(t *testing.T) {
	t.Run("Singapore tag outranks lower-ID untagged recording", func(t *testing.T) {
		got := Select(map[int64]Candidate{
			10: {Recording: Recording{ID: 10}},
			25: {Recording: Recording{ID: 25}, Tags: []string{"Singapore"}},
		})
		if got == nil || got.ID != 25 {
			t.Fatalf("Select() = %+v, want page 25", got)
		}
	})

	t.Run("general tags stay untagged", func(t *testing.T) {
		got := Select(map[int64]Candidate{
			10: {Recording: Recording{ID: 10}},
			25: {Recording: Recording{ID: 25}, Tags: []string{"verb", "past", "informal"}},
		})
		if got == nil || got.ID != 10 {
			t.Fatalf("Select() = %+v, want page 10", got)
		}
	})

	t.Run("recording-local accent field ranks US first and other accents above untagged", func(t *testing.T) {
		got := Select(map[int64]Candidate{
			5:  {Recording: Recording{ID: 5}},
			12: {Recording: Recording{ID: 12}, Accents: []string{"Singapore"}},
			30: {Recording: Recording{ID: 30}, Accents: []string{"General American"}},
		})
		if got == nil || got.ID != 30 {
			t.Fatalf("Select() = %+v, want page 30", got)
		}

		gotNonUS := Select(map[int64]Candidate{
			5:  {Recording: Recording{ID: 5}},
			12: {Recording: Recording{ID: 12}, Accents: []string{"Regional-Local"}},
		})
		if gotNonUS == nil || gotNonUS.ID != 12 {
			t.Fatalf("Select() = %+v, want page 12", gotNonUS)
		}
	})

	t.Run("US-first ranking and ascending numeric page-ID tie break within each rank", func(t *testing.T) {
		gotUS := Select(map[int64]Candidate{
			2:  {Recording: Recording{ID: 2}},
			4:  {Recording: Recording{ID: 4}, Tags: []string{"Singapore"}},
			20: {Recording: Recording{ID: 20}, Tags: []string{"US"}},
			9:  {Recording: Recording{ID: 9}, Tags: []string{"General-American"}},
		})
		if gotUS == nil || gotUS.ID != 9 {
			t.Fatalf("Select() = %+v, want page 9", gotUS)
		}

		gotAccentTie := Select(map[int64]Candidate{
			15: {Recording: Recording{ID: 15}, Tags: []string{"Singapore"}},
			12: {Recording: Recording{ID: 12}, Tags: []string{"Hong-Kong"}},
		})
		if gotAccentTie == nil || gotAccentTie.ID != 12 {
			t.Fatalf("Select() = %+v, want page 12", gotAccentTie)
		}

		gotUntaggedTie := Select(map[int64]Candidate{
			15: {Recording: Recording{ID: 15}},
			8:  {Recording: Recording{ID: 8}, Tags: []string{"verb"}},
		})
		if gotUntaggedTie == nil || gotUntaggedTie.ID != 8 {
			t.Fatalf("Select() = %+v, want page 8", gotUntaggedTie)
		}
	})
}
