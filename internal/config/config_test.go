package config

import (
	"strings"
	"testing"
)

func TestConfiguration(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://localhost/queuelab_test")
	t.Setenv("JWT_SECRET", strings.Repeat("x", 32))
	t.Setenv("PORT", "8088")
	t.Run("valid", func(t *testing.T) {
		config, err := Load()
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
			if _, err := Load(); err == nil {
				t.Fatal("invalid configuration accepted")
			}
		})
	}
}
