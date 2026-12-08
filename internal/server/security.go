package server

import (
	"net"
	"net/http"
	"sync"
	"time"
)

func sessionCookie(r *http.Request, value string, maxAge int) *http.Cookie {
	return &http.Cookie{Name: "queuelab_session", Path: "/api", Value: value,
		MaxAge: maxAge, HttpOnly: true, SameSite: http.SameSiteStrictMode,
		Secure: r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https"}
}

// Cap the cost of bcrypt even when many clients use different addresses.
type authLimit struct {
	mu       sync.Mutex
	window   time.Time
	attempts map[string]int
	workers  chan struct{}
}

func newAuthLimit() *authLimit {
	return &authLimit{workers: make(chan struct{}, 4)}
}

func (l *authLimit) wrap(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		host, _, err := net.SplitHostPort(r.RemoteAddr)
		if err != nil {
			host = r.RemoteAddr
		}
		l.mu.Lock()
		if time.Since(l.window) >= time.Minute {
			l.window = time.Now()
			l.attempts = make(map[string]int)
		}
		allowed := l.attempts[host] < 60 && (l.attempts[host] > 0 || len(l.attempts) < 4096)
		if allowed {
			l.attempts[host]++
		}
		l.mu.Unlock()
		if allowed {
			select {
			case l.workers <- struct{}{}:
				defer func() { <-l.workers }()
				next(w, r)
				return
			default:
			}
		}
		w.Header().Set("Retry-After", "60")
		write(w, http.StatusTooManyRequests, response{"error": "Слишком много попыток. Попробуйте через минуту"})
	}
}
