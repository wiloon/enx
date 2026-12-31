//go:build integration

package server

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"enx-api/config"
	"enx-api/metrics"
	"enx-api/utils/sqlitex/sqlitextest"
)

const registrationPath = "/api/account/registrations/"

func TestRegistrationStartWithoutAdapter(t *testing.T) {
	db := sqlitextest.Open(t)
	server := httptest.NewServer(setupRouterWithClients(db, config.Default(), metrics.New(), nil, nil))
	t.Cleanup(server.Close)
	status, body := doJSONBody(t, http.MethodPost, server.URL+registrationPath+"start", "", map[string]string{"provider": "logto", "app": "web"})
	if status != http.StatusForbidden || body["code"] != "registration_provider_unavailable" || body["success"] != false {
		t.Fatalf("start = %d %v", status, body)
	}
	deletionCount(t, db, "SELECT count(*) FROM registration_attempts", 0)
}
