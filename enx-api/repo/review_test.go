package repo

import (
	"testing"

	"enx-api/schema"
)

func TestAdminDeleteWordRemovesItsReviews(t *testing.T) {
	db := newTestDB(t)
	for _, w := range []Word{
		{Id: "w1", English: "hello", CreatedAt: 1, UpdatedAt: 1},
		{Id: "w2", English: "world", CreatedAt: 1, UpdatedAt: 1},
	} {
		if err := db.Create(&w).Error; err != nil {
			t.Fatalf("seed word %s: %v", w.Id, err)
		}
	}
	for _, ud := range []UserDict{{UserId: "u1", WordId: "w1"}, {UserId: "u2", WordId: "w1"}, {UserId: "u1", WordId: "w2"}} {
		ud.CreatedAt, ud.UpdatedAt = 1, 1
		if err := db.Create(&ud).Error; err != nil {
			t.Fatalf("seed user_dict %s/%s: %v", ud.UserId, ud.WordId, err)
		}
		if err := db.Create(&schema.ReviewState{UserID: ud.UserId, WordID: ud.WordId}).Error; err != nil {
			t.Fatalf("seed review_state %s/%s: %v", ud.UserId, ud.WordId, err)
		}
		if err := db.Create(&schema.ReviewLog{UserID: ud.UserId, WordID: ud.WordId, Type: "lookup", Source: "unknown"}).Error; err != nil {
			t.Fatalf("seed review_log %s/%s: %v", ud.UserId, ud.WordId, err)
		}
	}

	deleted, err := AdminDeleteWord("hello")
	if err != nil || !deleted {
		t.Fatalf("got %v, %v; want deleted", deleted, err)
	}
	var words, reviews int64
	if err := db.Model(&Word{}).Count(&words).Error; err != nil {
		t.Fatalf("count words: %v", err)
	}
	if err := db.Model(&UserDict{}).Count(&reviews).Error; err != nil {
		t.Fatalf("count user_dicts: %v", err)
	}
	if words != 1 || reviews != 1 {
		t.Fatalf("left %d words, %d user_dicts; want only world's 1 and 1", words, reviews)
	}
	var states []schema.ReviewState
	if err := db.Find(&states).Error; err != nil {
		t.Fatalf("query review states: %v", err)
	}
	if len(states) != 1 || states[0].UserID != "u1" || states[0].WordID != "w2" {
		t.Fatalf("left review states %+v; want only u1/w2", states)
	}
	var logs []schema.ReviewLog
	if err := db.Find(&logs).Error; err != nil {
		t.Fatalf("query review logs: %v", err)
	}
	if len(logs) != 1 || logs[0].UserID != "u1" || logs[0].WordID != "w2" {
		t.Fatalf("left review logs %+v; want only u1/w2", logs)
	}

	if deleted, err := AdminDeleteWord("absent"); err != nil || deleted {
		t.Fatalf("absent word: got %v, %v; want not deleted, no error", deleted, err)
	}
}
