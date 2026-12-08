package server

import (
	"encoding/json"
	"net/http"
)

func write(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
func body(r *http.Request, v any) error {
	return json.NewDecoder(r.Body).Decode(v)
}
