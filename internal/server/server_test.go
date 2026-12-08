package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"
)

func TestPasswordStrength(t *testing.T) {
	for _, tc := range []struct {
		name, password string
		want           bool
	}{
		{"mixed password", "QueueExample9!", true},
		{"no uppercase", "queueexample9!", false},
		{"no lowercase", "QUEUEEXAMPLE9!", false},
		{"no digit", "QueueExample!", false},
		{"no symbol", "QueueExample9", false},
		{"empty", "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := strong(tc.password); got != tc.want {
				t.Fatalf("strong = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestConfiguration(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://localhost/queuelab_test")
	t.Setenv("JWT_SECRET", strings.Repeat("x", 32))
	t.Setenv("PORT", "8088")
	t.Run("valid", func(t *testing.T) {
		config, err := loadConfiguration()
		if err != nil || config.Port != "8088" {
			t.Fatalf("port = %q, error = %v", config.Port, err)
		}
	})
	for _, tc := range []struct{ env, value string }{
		{"DATABASE_URL", ""},
		{"JWT_SECRET", "short"},
		{"PORT", "not-a-port"},
	} {
		t.Run(tc.env, func(t *testing.T) {
			t.Setenv(tc.env, tc.value)
			if _, err := loadConfiguration(); err == nil {
				t.Fatal("invalid configuration accepted")
			}
		})
	}
}

func TestHTTPRoutes(t *testing.T) {
	handler := (&server{logger: zap.NewNop()}).routes()
	for _, tc := range []struct {
		name, method, path, body, authorization string
		status                                  int
	}{
		{"health", "GET", "/api/health", "", "", 200},
		{"missing token", "GET", "/api/me", "", "", 401},
		{"invalid token", "GET", "/api/me", "", "Bearer invalid", 401},
		{"malformed registration", "POST", "/api/auth/register", "{", "", 400},
		{"malformed login", "POST", "/api/auth/login", "{", "", 400},
		{"oversized body", "POST", "/api/auth/register", strings.Repeat(" ", 1<<20) + "{}", "", 400},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
			req.Header.Set("Authorization", tc.authorization)
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)
			if rec.Code != tc.status {
				t.Fatalf("status = %d, want %d: %s", rec.Code, tc.status, rec.Body)
			}
			if rec.Header().Get("X-Request-ID") == "" || rec.Header().Get("X-Content-Type-Options") != "nosniff" {
				t.Fatal("missing middleware headers")
			}
		})
	}
}

func TestMiddlewareLogsResponse(t *testing.T) {
	core, logs := observer.New(zap.InfoLevel)
	handler := middleware(zap.New(core), http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusCreated)
	}))
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest("POST", "/api/example?private=value", nil))
	entries := logs.FilterMessage("http request").All()
	if len(entries) != 1 {
		t.Fatalf("got %d log entries, want 1", len(entries))
	}
	fields := entries[0].ContextMap()
	if fields["method"] != "POST" || fields["path"] != "/api/example" ||
		fields["request_id"] != rec.Header().Get("X-Request-ID") || fields["status"] != int64(http.StatusCreated) {
		t.Fatalf("unexpected log fields: %v", fields)
	}
}
