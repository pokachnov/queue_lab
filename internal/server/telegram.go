package server

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"net/http"
	"os"
	"os/exec"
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

func (s *server) telegram(w http.ResponseWriter, r *http.Request, c *claims) {
	ctx := r.Context()
	if r.Method == "GET" {
		var linked bool
		if err := s.db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM telegram_links WHERE user_id=$1)", c.UserID).Scan(&linked); err != nil {
			write(w, 500, response{"error": "Ошибка базы данных"})
			return
		}
		write(w, 200, response{"linked": linked, "enabled": telegramConfigured()})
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
	_, err := s.db.ExecContext(ctx, `INSERT INTO telegram_codes VALUES ($1,$2,now()+interval '10 minutes')
       ON CONFLICT(user_id) DO UPDATE SET digest=excluded.digest,expires_at=excluded.expires_at`, c.UserID, digest[:])
	if err != nil {
		write(w, 500, response{"error": "Ошибка создания ссылки"})
		return
	}
	write(w, 200, response{"url": "https://t.me/queue_lab_hse_bot?start=" + code})
}
