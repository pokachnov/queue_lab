package server

import (
	"context"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"

	"queuelab/internal/dto"
	"queuelab/internal/entity"
)

var emailRE = regexp.MustCompile(`^[^\s@]+@[^\s@]+\.[^\s@]+$`)

func (s *server) register(w http.ResponseWriter, r *http.Request) {
	var in dto.RegisterRequest
	if body(r, &in) != nil {
		write(w, 400, response{"error": "Некорректный запрос"})
		return
	}
	in.Name = strings.TrimSpace(in.Name)
	in.Email = strings.ToLower(strings.TrimSpace(in.Email))
	if !validName(in.Name) || len(in.Email) > 254 || !emailRE.MatchString(in.Email) || len(in.Password) < 8 || len(in.Password) > 72 || !strong(in.Password) {
		write(w, 400, response{"error": "Введите имя от 2 символов, корректную почту и стойкий пароль от 8 символов (буквы разного регистра, цифра и символ)"})
		return
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(in.Password), bcrypt.DefaultCost)
	if err != nil {
		write(w, 500, response{"error": "Не удалось создать аккаунт"})
		return
	}
	user := entity.User{Name: in.Name, Email: in.Email}
	e := s.db.QueryRowContext(r.Context(), `INSERT INTO users(name,email,password_hash) VALUES($1,$2,$3) RETURNING id,name,role`, user.Name, user.Email, string(hash)).Scan(&user.ID, &user.Name, &user.Role)
	if e != nil {
		write(w, 409, response{"error": "Эта почта уже зарегистрирована"})
		return
	}
	s.issue(w, r, user)
}
func strong(p string) bool {
	var up, lo, dig, sym bool
	for _, c := range p {
		if c >= 'A' && c <= 'Z' {
			up = true
		} else if c >= 'a' && c <= 'z' {
			lo = true
		} else if c >= '0' && c <= '9' {
			dig = true
		} else {
			sym = true
		}
	}
	return up && lo && dig && sym
}

func validName(name string) bool {
	letters := 0
	for _, character := range name {
		if unicode.IsLetter(character) {
			letters++
		}
	}
	return letters >= 2 && len([]rune(name)) <= 120
}
func (s *server) login(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if body(r, &in) != nil {
		write(w, 400, response{"error": "Некорректный запрос"})
		return
	}
	var user entity.User
	var hash string
	e := s.db.QueryRow(`SELECT id,name,role,password_hash FROM users WHERE email=$1`, strings.ToLower(strings.TrimSpace(in.Email))).Scan(&user.ID, &user.Name, &user.Role, &hash)
	if e != nil || bcrypt.CompareHashAndPassword([]byte(hash), []byte(in.Password)) != nil {
		write(w, 401, response{"error": "Неверная почта или пароль"})
		return
	}
	s.issue(w, r, user)
}
func (s *server) issue(w http.ResponseWriter, r *http.Request, user entity.User) {
	expires := time.Now().Add(24 * time.Hour)
	c := claims{UserID: user.ID, RegisteredClaims: jwt.RegisteredClaims{ID: uuid.NewString(), ExpiresAt: jwt.NewNumericDate(expires)}}
	token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, c).SignedString(s.jwtKey)
	if err == nil {
		_, err = s.db.ExecContext(r.Context(), `WITH expired AS (DELETE FROM auth_sessions WHERE expires_at <= now())
			INSERT INTO auth_sessions(id,user_id,expires_at) VALUES($1,$2,$3)`, c.ID, user.ID, expires)
	}
	if err != nil {
		write(w, 500, response{"error": "Не удалось создать сеанс. Попробуйте войти ещё раз"})
		return
	}
	result := response{"user": dto.UserFromEntity(user)}
	if r.Header.Get("X-QueueLab-Session") == "browser" {
		http.SetCookie(w, sessionCookie(r, token, 86400))
	} else {
		result["token"] = token
	}
	write(w, 200, result)
}
func (s *server) auth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		if !ok {
			h = ""
			if cookie, err := r.Cookie("queuelab_session"); err == nil {
				if r.Method != http.MethodGet && r.Header.Get("X-QueueLab-Session") != "browser" {
					write(w, 403, response{"error": "Запрос отклонён"})
					return
				}
				h = cookie.Value
			}
		}
		t, e := jwt.ParseWithClaims(h, &claims{}, func(t *jwt.Token) (any, error) { return s.jwtKey, nil }, jwt.WithValidMethods([]string{"HS256"}), jwt.WithExpirationRequired())
		if e != nil || !t.Valid {
			write(w, 401, response{"error": "Требуется вход"})
			return
		}
		c := t.Claims.(*claims)
		if c.ID == "" || s.db.QueryRowContext(r.Context(), `SELECT u.role,u.name FROM auth_sessions a JOIN users u ON u.id=a.user_id WHERE a.id=$1 AND u.id=$2 AND a.expires_at>now()`, c.ID, c.UserID).Scan(&c.Role, &c.Name) != nil {
			write(w, 401, response{"error": "Требуется вход"})
			return
		}
		ctx := context.WithValue(r.Context(), "claims", c)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}
