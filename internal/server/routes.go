package server

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

func (s *server) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) { write(w, 200, response{"status": "ok"}) })
	limit := newAuthLimit()
	mux.HandleFunc("POST /api/auth/register", limit.wrap(s.register))
	mux.HandleFunc("POST /api/auth/login", limit.wrap(s.login))
	// Administrator provisioning is available through the container CLI.
	mux.Handle("/api/", s.auth(http.HandlerFunc(s.api)))
	static := http.FileServer(http.Dir("web/dist"))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			http.NotFound(w, r)
			return
		}
		p := filepath.Join("web/dist", filepath.Clean("/"+r.URL.Path))
		if _, e := os.Stat(p); e == nil && !strings.HasSuffix(r.URL.Path, "/") {
			static.ServeHTTP(w, r)
			return
		}
		http.ServeFile(w, r, "web/dist/index.html")
	})
	return middleware(s.logger, mux)
}
