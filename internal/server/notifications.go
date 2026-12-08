package server

import (
	"context"
	_ "embed"
	"go.uber.org/zap"
	"net/http"
	"time"
)

// Time-sensitive items exist only while their underlying booking or offer is current.
//
//go:embed feed.sql
var notificationFeed string

func (s *server) notifications(w http.ResponseWriter, r *http.Request, c *claims) {
	if r.Method == "POST" {
		var input struct {
			Key string `json:"key"`
		}
		if body(r, &input) != nil || input.Key == "" {
			write(w, 400, response{"error": "Укажите уведомление"})
			return
		}
		_, err := s.db.ExecContext(r.Context(), notificationFeed+` INSERT INTO notification_reads(user_id,item_key)
            SELECT $1,key FROM feed WHERE key=$3 ON CONFLICT DO NOTHING`, c.UserID, c.Role, input.Key)
		if err != nil {
			write(w, 500, response{"error": "Не удалось отметить уведомление"})
			return
		}
		write(w, 200, response{"ok": true})
		return
	}
	if r.Method != "GET" {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	rows, err := s.db.QueryContext(r.Context(), notificationFeed+` SELECT f.key,kind,message,destination,r.item_key IS NOT NULL
       FROM feed f LEFT JOIN notification_reads r ON r.user_id=$1 AND r.item_key=f.key
       ORDER BY (r.item_key IS NULL) DESC,(kind IN ('queue','offer')) DESC,at DESC,key LIMIT 100`, c.UserID, c.Role)
	if err != nil {
		write(w, 500, response{"error": "Не удалось загрузить уведомления"})
		return
	}
	defer rows.Close()
	items := []response{}
	for rows.Next() {
		var key, kind, msg, dest string
		var read bool
		if err := rows.Scan(&key, &kind, &msg, &dest, &read); err != nil {
			write(w, 500, response{"error": "Ошибка чтения уведомлений"})
			return
		}
		items = append(items, response{"key": key, "kind": kind, "message": msg, "destination": dest, "read": read})
	}
	if rows.Err() != nil {
		write(w, 500, response{"error": "Ошибка чтения уведомлений"})
		return
	}
	write(w, 200, response{"items": items})
}

// Delete the session last: its foreign keys cascade to bookings, results and offers.
func (s *server) expireArchive(ctx context.Context) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, query := range []string{
		"DELETE FROM sessions WHERE ends_at <= now() - interval '180 days'",
		"DELETE FROM session_waiters w USING sessions se WHERE se.id=w.session_id AND se.ends_at <= now() - interval '90 days'",
		"DELETE FROM slots sl USING sessions se WHERE se.id=sl.session_id AND se.ends_at <= now() - interval '90 days' AND sl.status='available' AND sl.student_id IS NULL",
	} {
		if _, err := tx.ExecContext(ctx, query); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *server) cleanExpiredData() {
	for {
		ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
		_, err := s.db.ExecContext(ctx, `WITH old_codes AS (DELETE FROM telegram_codes WHERE expires_at<now()), old_sends AS (DELETE FROM telegram_sent WHERE sent_at<now()-interval '31 days'), expired AS (DELETE FROM notification_events WHERE created_at<now()-interval '30 days')
             DELETE FROM notification_reads WHERE read_at<now()-interval '31 days'`)
		cancel()
		if err != nil {
			s.logger.Warn("notification cleanup", zap.Error(err))
		}
		ctx, cancel = context.WithTimeout(context.Background(), 5*time.Minute)
		err = s.expireArchive(ctx)
		cancel()
		if err != nil {
			s.logger.Warn("archive cleanup", zap.Error(err))
			time.Sleep(time.Hour)
			continue
		}
		time.Sleep(24 * time.Hour)
	}
}
