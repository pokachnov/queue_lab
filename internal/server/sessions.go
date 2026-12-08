package server

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"
)

func (s *server) sessions(w http.ResponseWriter, r *http.Request, c *claims) {
	if r.URL.Path == "/api/sessions" && r.Method == "GET" {
		rows, err := s.db.QueryContext(r.Context(), `
			SELECT se.id, se.group_id, se.title, se.starts_at, se.ends_at,
			       COALESCE((
			           SELECT json_agg(json_build_object(
			               'id', sl.id, 'slot_id', sl.id, 'student_id', CASE WHEN $1 <> 'student' OR sl.student_id=$2 THEN coalesce(sl.student_id::text,'') ELSE '' END,
			               'student', CASE WHEN $1 <> 'student' OR sl.student_id=$2 THEN coalesce(u.name,'') ELSE '' END, 'starts_at', coalesce(b.book_at,sl.starts_at), 'booked_for', CASE WHEN $1 <> 'student' OR sl.student_id=$2 THEN sl.booked_for END, 'reserved', o.slot_id IS NOT NULL, 'offered', coalesce(o.student_id=$2,false), 'feedback', CASE WHEN $1<>'student' OR sl.student_id=$2 THEN sl.feedback END, 'ends_at', coalesce(b.book_end,sl.ends_at),
			               'status', CASE WHEN $1='student' AND sl.student_id IS DISTINCT FROM $2::uuid AND sl.status IN ('passed','skipped','revision') THEN 'closed' ELSE sl.status END, 'position', sl.position) ORDER BY sl.position)
			           FROM slots sl LEFT JOIN bookable_slots b ON b.id=sl.id LEFT JOIN slot_offers o ON o.slot_id=sl.id LEFT JOIN users u ON u.id=sl.student_id WHERE sl.session_id=se.id AND (sl.status<>'available' OR b.id IS NOT NULL OR se.ends_at<=statement_timestamp())
			       ), '[]'::json), EXISTS(SELECT 1 FROM session_waiters w WHERE w.session_id=se.id AND w.student_id=$2)
			FROM sessions se JOIN groups g ON g.id=se.group_id
			WHERE $1='admin' OR ($1='teacher' AND g.teacher_id=$2)
			   OR ($1='student' AND EXISTS (SELECT 1 FROM memberships m
			       WHERE m.group_id=g.id AND m.student_id=$2 AND m.status='active'))
			ORDER BY se.starts_at, se.id`, c.Role, c.UserID)
		if err != nil {
			write(w, 500, response{"error": "Ошибка базы данных"})
			return
		}
		defer rows.Close()
		a := []response{}
		for rows.Next() {
			var id, gid, title string
			var start, end time.Time
			var waiting bool
			var slots json.RawMessage
			if err := rows.Scan(&id, &gid, &title, &start, &end, &slots, &waiting); err != nil {
				write(w, 500, response{"error": "Не удалось прочитать расписание"})
				return
			}
			a = append(a, response{"id": id, "group_id": gid, "title": title, "starts_at": start, "ends_at": end, "slots": slots, "waiting": waiting})
		}
		if rows.Err() != nil {
			write(w, 500, response{"error": "Не удалось прочитать расписание"})
			return
		}
		write(w, 200, response{"sessions": a})
		return
	}
	if r.URL.Path == "/api/sessions" && r.Method == "POST" && (c.Role == "teacher" || c.Role == "admin") {
		var in struct {
			GroupID     string `json:"group_id"`
			Title       string `json:"title"`
			StartsAt    string `json:"starts_at"`
			SlotMinutes int    `json:"slot_minutes"`
		}
		if body(r, &in) != nil {
			write(w, 400, response{"error": "Некорректный запрос"})
			return
		}
		start, e := time.Parse(time.RFC3339, in.StartsAt)
		if e != nil {
			write(w, 400, response{"error": "Укажите время начала с часовым поясом"})
			return
		}
		if in.SlotMinutes == 0 {
			in.SlotMinutes = 20
		}
		title := strings.TrimSpace(in.Title)
		if title == "" || in.SlotMinutes < 5 || in.SlotMinutes > 60 {
			write(w, 400, response{"error": "Укажите название и длительность слота от 5 до 60 минут"})
			return
		}
		end := start.Add(80 * time.Minute)
		tx, e := s.db.Begin()
		if e != nil {
			write(w, 500, response{"error": "Ошибка базы данных"})
			return
		}
		var id string
		defer tx.Rollback()
		e = tx.QueryRow(`INSERT INTO sessions(group_id,title,starts_at,ends_at,slot_duration) SELECT id,$2,$3,$4,$7 * interval '1 minute' FROM groups WHERE id=$1 AND ($5='admin' OR teacher_id=$6) RETURNING id`, in.GroupID, title, start, end, c.Role, c.UserID, in.SlotMinutes).Scan(&id)
		if e == nil {
			for t, pos := start, 0; !t.Add(time.Duration(in.SlotMinutes) * time.Minute).After(end); t, pos = t.Add(time.Duration(in.SlotMinutes)*time.Minute), pos+1 {
				slotEnd := t.Add(time.Duration(in.SlotMinutes) * time.Minute)
				if slotEnd.After(end) {
					slotEnd = end
				}
				_, e = tx.Exec(`INSERT INTO slots(session_id,starts_at,ends_at,position) VALUES($1,$2,$3,$4)`, id, t, slotEnd, pos)
				if e != nil {
					break
				}
			}
		}
		if e != nil {
			write(w, 400, response{"error": "Не удалось создать расписание; проверьте группу"})
			return
		}
		if e = tx.Commit(); e != nil {
			write(w, 500, response{"error": "Не удалось сохранить расписание"})
			return
		}
		write(w, 201, response{"id": id})
		return
	}
	parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
	if len(parts) < 3 {
		http.NotFound(w, r)
		return
	}
	sid := parts[2]
	if sid == "" {
		http.NotFound(w, r)
		return
	}
	if len(parts) == 4 && r.Method == "POST" && c.Role == "student" {
		switch parts[3] {
		case "book", "cancel", "move", "wait", "leave":
			s.studentQueue(w, r, c, sid, parts[3])
			return
		}
	}
	if strings.HasSuffix(r.URL.Path, "/advance") && r.Method == "POST" && (c.Role == "teacher" || c.Role == "admin") {
		s.advanceQueue(w, r, c, sid)
		return
	}
	http.NotFound(w, r)
}
