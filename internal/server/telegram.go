package server

import (
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"os"
	"os/exec"
	"slices"
	"time"
)

const telegramTokenFile = ".telegram-token"

func telegramConfigured() bool {
	if os.Getenv("TELEGRAM_BOT_TOKEN") != "" {
		return true
	}
	info, err := os.Stat(telegramTokenFile)
	return err == nil && info.Size() > 0
}

// The local worker uses the same database and exits when its parent disappears.
func (s *server) superviseTelegram() {
	for {
		if telegramConfigured() {
			cmd := exec.Command("python3", "telegram/bot.py")
			cmd.Stderr = os.Stderr
			if err := cmd.Run(); err != nil {
				s.logger.Warn("telegram worker stopped; retrying")
			}
		}
		time.Sleep(10 * time.Second)
	}
}

func telegramKinds(role string) []string {
	if role == "student" {
		return []string{"today", "published", "queue", "offer", "shift", "revision", "result", "decision"}
	}
	return []string{"today", "requests", "queue", "summary"}
}

func (s *server) telegram(w http.ResponseWriter, r *http.Request, c *claims) {
	ctx := r.Context()
	w.Header().Set("Cache-Control", "no-store")
	if r.Method == "GET" || r.Method == "PATCH" {
		kinds := telegramKinds(c.Role)
		var muted json.RawMessage
		var err error
		if r.Method == "GET" {
			err = s.db.QueryRowContext(ctx, "SELECT to_json(muted) FROM telegram_links WHERE user_id=$1", c.UserID).Scan(&muted)
		} else {
			var in struct {
				Kind    string `json:"kind"`
				Enabled *bool  `json:"enabled"`
			}
			if body(r, &in) != nil || in.Enabled == nil || !slices.Contains(kinds, in.Kind) {
				write(w, 400, response{"error": "Неизвестный тип уведомления или состояние"})
				return
			}
			// Update one preference without overwriting unrelated changes from the bot.
			err = s.db.QueryRowContext(ctx, `UPDATE telegram_links SET muted=
              CASE WHEN $3 THEN array_remove(muted,$2::text)
                   ELSE array_append(array_remove(muted,$2::text),$2::text) END
              WHERE user_id=$1 RETURNING to_json(muted)`, c.UserID, in.Kind, *in.Enabled).Scan(&muted)
		}
		if err == sql.ErrNoRows {
			if r.Method == "PATCH" {
				write(w, 409, response{"error": "Сначала подключите Telegram"})
				return
			}
			write(w, 200, response{"linked": false, "enabled": telegramConfigured()})
			return
		}
		if err != nil {
			write(w, 500, response{"error": "Не удалось получить настройки Telegram"})
			return
		}
		write(w, 200, response{"linked": true, "enabled": telegramConfigured(), "kinds": kinds, "muted": muted})
		return
	}
	if r.Method == "DELETE" {
		tx, err := s.db.BeginTx(ctx, nil)
		if err == nil {
			defer tx.Rollback()
			_, err = tx.ExecContext(ctx, "DELETE FROM telegram_codes WHERE user_id=$1", c.UserID)
			if err == nil {
				_, err = tx.ExecContext(ctx, "DELETE FROM telegram_links WHERE user_id=$1", c.UserID)
			}
			if err == nil {
				err = tx.Commit()
			}
		}
		if err != nil {
			write(w, 500, response{"error": "Ошибка отключения"})
			return
		}
		write(w, 200, response{"ok": true})
		return
	}
	if r.Method != "POST" {
		w.WriteHeader(405)
		return
	}
	if !telegramConfigured() {
		write(w, 503, response{"error": "Бот ещё не настроен"})
		return
	}
	var value [32]byte
	rand.Read(value[:])
	code := base64.RawURLEncoding.EncodeToString(value[:])
	digest := sha256.Sum256([]byte(code))
	var ttl int
	err := s.db.QueryRowContext(ctx, `INSERT INTO telegram_codes VALUES ($1,$2,now()+interval '10 minutes')
       ON CONFLICT(user_id) DO UPDATE SET digest=excluded.digest,expires_at=excluded.expires_at
       RETURNING extract(epoch FROM expires_at-now())::int`, c.UserID, digest[:]).Scan(&ttl)
	if err != nil {
		write(w, 500, response{"error": "Ошибка создания ссылки"})
		return
	}
	write(w, 200, response{"expires_in": ttl, "url": "https://t.me/queue_lab_hse_bot?start=" + code})
}
