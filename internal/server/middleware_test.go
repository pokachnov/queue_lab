package server

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"
	"go.uber.org/zap"
)

func TestMiddlewareRecoversAndAssignsRequestID(t *testing.T) {
	handler := middleware(zap.NewNop(), http.HandlerFunc(func(http.ResponseWriter, *http.Request) { panic("failure") }))
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest("GET", "/api/test", nil))
	if response.Code != 500 {
		t.Fatalf("status = %d", response.Code)
	}
	if _, err := uuid.Parse(response.Header().Get("X-Request-ID")); err != nil {
		t.Fatal(err)
	}
}

func TestNameRequiresLetters(t *testing.T) {
	for _, name := range []string{"12", "!!", "А1"} {
		if validName(name) {
			t.Errorf("accepted invalid name %q", name)
		}
	}
	for _, name := range []string{"Иван", "Li", "Анна-Мария"} {
		if !validName(name) {
			t.Errorf("rejected valid name %q", name)
		}
	}
}
