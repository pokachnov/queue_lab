package server

import (
	"database/sql"
	"net/http"
)

// All booking changes take the same session lock as advanceQueue.
func (s *server) studentQueue(w http.ResponseWriter, r *http.Request, c *claims, id, action string) {
	var input struct {
		From string `json:"from"`
	}
	if action == "move" && body(r, &input) != nil {
		write(w, 400, response{"error": "Укажите исходную запись"})
		return
	}
	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		write(w, 500, response{"error": "Ошибка базы данных"})
		return
	}
	defer tx.Rollback()
	var session string
	lookup := "se.id=$1"
	if action != "wait" && action != "leave" {
		lookup = "se.id=(SELECT session_id FROM slots WHERE id=$1)"
	}
	err = tx.QueryRow("SELECT se.id FROM sessions se JOIN memberships m ON m.group_id=se.group_id WHERE "+lookup+" AND m.student_id=$2 AND m.status='active' AND se.ends_at>now() FOR UPDATE OF se", id, c.UserID).Scan(&session)
	if err != nil {
		write(w, 409, response{"error": "Защита недоступна"})
		return
	}
	var res sql.Result
	switch action {
	case "wait":
		res, err = tx.Exec(`INSERT INTO session_waiters(session_id,student_id) SELECT $1::uuid,$2::uuid
 WHERE NOT EXISTS(SELECT 1 FROM bookable_slots b WHERE b.session_id=$1 AND NOT EXISTS(SELECT 1 FROM slot_offers o WHERE o.slot_id=b.id))
 AND NOT EXISTS(SELECT 1 FROM slots WHERE session_id=$1 AND student_id=$2 AND status IN ('booked','passed')) ON CONFLICT DO NOTHING`, session, c.UserID)
	case "leave":
		res, err = tx.Exec(`DELETE FROM session_waiters WHERE session_id=$1 AND student_id=$2`, session, c.UserID)
	case "cancel":
		res, err = tx.Exec(`UPDATE slots SET status='available',student_id=NULL,booked_for=NULL WHERE id=$1 AND student_id=$2 AND status='booked' AND starts_at>now()`, id, c.UserID)
	case "move", "book":
		var start, end sql.NullTime
		err = tx.QueryRow(`SELECT book_at, book_end FROM bookable_slots b WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM slot_offers o WHERE o.slot_id=b.id AND o.student_id<>$2)`, id, c.UserID).Scan(&start, &end)
		if err == nil && action == "move" {
			var old string
			err = tx.QueryRow(`UPDATE slots SET status='available',student_id=NULL,booked_for=NULL WHERE id=$1 AND session_id=$2 AND student_id=$3 AND status='booked' AND starts_at>now() RETURNING id`, input.From, session, c.UserID).Scan(&old)
		}
		if err == nil {
			res, err = tx.Exec(`UPDATE slots SET status='booked',student_id=$2,starts_at=$3,ends_at=$4,booked_for=$3 WHERE id=$1 AND status='available'`, id, c.UserID, start.Time, end.Time)
		}
		if err == nil {
			_, err = tx.Exec(`DELETE FROM session_waiters WHERE session_id=$1 AND student_id=$2`, session, c.UserID)
		}
	}
	if err != nil || res == nil {
		write(w, 409, response{"error": "Запись уже изменилась или место недоступно"})
		return
	}
	n, err := res.RowsAffected()
	if err != nil || n != 1 {
		write(w, 409, response{"error": "Действие уже недоступно"})
		return
	}
	if tx.Commit() != nil {
		write(w, 500, response{"error": "Ошибка сохранения записи"})
		return
	}
	write(w, 200, response{"ok": true})
}
