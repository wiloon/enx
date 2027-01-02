package schema_test

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"enx-api/schema"
	"enx-api/schema/sqlitefixture"
)

func TestCheckBillingSchema(t *testing.T) {
	for _, tc := range []struct {
		name   string
		legacy bool
		sql    []string
		want   string
	}{
		{name: "current schema"},
		{
			name:   "pre-cutover schema",
			legacy: true,
			want:   "missing version",
		},
		{
			name: "unknown version",
			sql:  []string{"INSERT INTO schema_migrations VALUES ('future-billing-version', 1)"},
			want: "unknown version future-billing-version",
		},
		{
			name: "damaged invoice index",
			sql: []string{
				"DROP INDEX idx_credit_transactions_subscription_invoice",
				"CREATE UNIQUE INDEX idx_credit_transactions_subscription_invoice ON credit_transactions(stripe_invoice_id) WHERE type = 'grant_subscription' AND stripe_invoice_id IS NOT NULL",
			},
			want: "invalid subscription invoice unique index",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "billing.db")
			db := sqlitefixture.Open(t, path, "")
			if tc.legacy {
				dir := filepath.Join("..", "testdata", "billing-legacy")
				for _, name := range []string{"schema.sql", "subscribed.sql"} {
					sqlitefixture.Exec(t, db, sqlitefixture.SQLFile(t, filepath.Join(dir, name)))
				}
			} else if err := schema.Migrate(db); err != nil {
				t.Fatal(err)
			}
			sqlitefixture.Exec(t, db, tc.sql...)
			sqlitefixture.Close(t, db)

			before, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			checkErr := schema.CheckBillingSchema(path)
			if tc.want == "" {
				if checkErr != nil {
					t.Errorf("CheckBillingSchema = %v, want acceptance", checkErr)
				}
			} else if checkErr == nil || !strings.Contains(checkErr.Error(), "unsupported billing schema:") || !strings.Contains(checkErr.Error(), tc.want) {
				t.Errorf("CheckBillingSchema = %v, want refusal containing %q", checkErr, tc.want)
			}
			after, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(before, after) {
				t.Error("CheckBillingSchema modified the database file")
			}
		})
	}
}
