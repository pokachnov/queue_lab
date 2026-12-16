package server

import (
	"net/http"
	"strings"
	"time"
	"unicode/utf8"
)

// advanceQueue serializes queue changes on the session row.
func (s *server) advanceQueue(w http.ResponseWriter, r *http.Request, c *claims, sessionID string) {
	var input struct {
		Comment string `json:"comment"`
		SlotID  string `json:"slot_id"`
		Action  string `json:"action"`
	}
	if body(r, &input) != nil || (input.Action != "passed" && input.Action != "skipped" && input.Action != "revision") || (input.Action == "revision" && (strings.TrimSpace(input.Comment) == "" || utf8.RuneCountInString(input.Comment) > 500)) {
		write(w, 400, response{"error": "Проверьте действие и комментарий (до 500 символов)"})
		return
	}
	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		write(w, 500, response{"error": "Ошибка базы данных"})
		return
	}
	defer tx.Rollback()
	var owner string
	var streams bool
	var sessionStart, sessionEnd time.Time
	if err = tx.QueryRow(`SELECT g.teacher_id,se.starts_at,se.ends_at,se.stream_capacity IS NOT NULL FROM sessions se JOIN groups g ON g.id=se.group_id WHERE se.id=$1 FOR UPDATE OF se`, sessionID).Scan(&owner, &sessionStart, &sessionEnd, &streams); err != nil || (c.Role != "admin" && owner != c.UserID) {
		write(w, 403, response{"error": "Нет доступа к очереди"})
		return
	}
	var start, end time.Time
	var status string
	var position int
	err = tx.QueryRow(`SELECT starts_at,ends_at,status,position FROM slots WHERE id=$1 AND session_id=$2 FOR UPDATE`, input.SlotID, sessionID).Scan(&start, &end, &status, &position)
	if err != nil || status != "booked" {
		write(w, 409, response{"error": "Слот уже обработан или не занят"})
		return
	}
	var earlier int
	err = tx.QueryRow(`SELECT count(*) FROM slots WHERE session_id=$1 AND position<$2 AND status='booked'`, sessionID, position).Scan(&earlier)
	if err != nil || (!streams && earlier > 0) {
		write(w, 409, response{"error": "Сначала завершите предыдущие защиты"})
		return
	}
	actualTime := time.Now().UTC()
	if !actualTime.Before(sessionEnd) {
		write(w, 409, response{"error": "Защита завершена"})
		return
	}
	now := actualTime
	if now.Before(start) {
		write(w, 400, response{"error": "Дождитесь начала слота"})
		return
	}
	if now.Before(sessionStart) {
		now = sessionStart
	}
	if now.After(end) {
		now = end
	}
	shift := end.Sub(now).Seconds()
	_, err = tx.Exec(`UPDATE slots SET status=$1, feedback=CASE WHEN $1='revision' THEN $3 ELSE NULL END WHERE id=$2`, input.Action, input.SlotID, strings.TrimSpace(input.Comment))
	if streams {
		if err != nil || tx.Commit() != nil {
			write(w, 500, response{"error": "Не удалось сохранить результат"})
			return
		}
		write(w, 200, response{"ok": true})
		return
	}
	if err == nil && shift > 0 {
		_, err = tx.Exec(`UPDATE slots SET starts_at=starts_at-($1 * interval '1 second'),ends_at=ends_at-($1 * interval '1 second') WHERE session_id=$2 AND position>$3 AND status IN ('available','booked')`, shift, sessionID, position)
	}
	if err != nil {
		write(w, 500, response{"error": "Не удалось сдвинуть очередь"})
		return
	}
	var tail time.Time
	var lastPosition int
	err = tx.QueryRow(`SELECT COALESCE(max(ends_at) FILTER (WHERE status IN ('available','booked') AND position>$2),$3),max(position) FROM slots WHERE session_id=$1`, sessionID, position, now).Scan(&tail, &lastPosition)
	if err != nil {
		write(w, 500, response{"error": "Ошибка расчёта очереди"})
		return
	}
	var durationSeconds float64
	err = tx.QueryRow(`SELECT EXTRACT(EPOCH FROM coalesce(slot_duration, (SELECT max(ends_at-starts_at) FROM slots WHERE session_id=$1))) FROM sessions WHERE id=$1`, sessionID).Scan(&durationSeconds)
	if err != nil || durationSeconds <= 0 {
		write(w, 500, response{"error": "Ошибка длительности слота"})
		return
	}
	duration := time.Duration(durationSeconds * float64(time.Second))
	if tail.Before(actualTime) {
		tail = actualTime
	}
	for !tail.Add(duration).After(sessionEnd) {
		lastPosition++
		_, err = tx.Exec(`INSERT INTO slots(session_id,starts_at,ends_at,position) VALUES($1,$2,$3,$4)`, sessionID, tail, tail.Add(duration), lastPosition)
		if err != nil {
			write(w, 500, response{"error": "Не удалось добавить слот"})
			return
		}
		tail = tail.Add(duration)
	}
	if err = tx.Commit(); err != nil {
		write(w, 500, response{"error": "Не удалось сохранить очередь"})
		return
	}
	write(w, 200, response{"ok": true})
}
