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
			SELECT se.id, se.group_id, se.title, se.starts_at, se.ends_at, coalesce(se.stream_capacity,0), coalesce(extract(epoch FROM se.slot_duration)::int/60,20),
			       COALESCE((
			           SELECT json_agg(json_build_object(
			               'id', sl.id, 'slot_id', sl.id, 'student_id', CASE WHEN $1 <> 'student' OR sl.student_id=$2 THEN coalesce(sl.student_id::text,'') ELSE '' END,
			               'student', CASE WHEN $1 <> 'student' OR sl.student_id=$2 THEN coalesce(u.name,'') ELSE '' END, 'starts_at', coalesce(b.book_at,sl.starts_at), 'booked_for', CASE WHEN $1 <> 'student' OR sl.student_id=$2 THEN sl.booked_for END, 'reserved', o.slot_id IS NOT NULL, 'offered', coalesce(o.student_id=$2,false), 'feedback', CASE WHEN $1<>'student' OR sl.student_id=$2 THEN sl.feedback END, 'ends_at', coalesce(b.book_end,sl.ends_at),
			               'status', CASE WHEN $1='student' AND sl.student_id IS DISTINCT FROM $2::uuid AND sl.status IN ('passed','skipped','revision') THEN 'closed' ELSE sl.status END, 'position', sl.position) ORDER BY sl.position)
			           FROM slots sl LEFT JOIN bookable_slots b ON b.id=sl.id LEFT JOIN slot_offers o ON o.slot_id=sl.id LEFT JOIN users u ON u.id=sl.student_id WHERE sl.session_id=se.id AND (se.stream_capacity IS NOT NULL OR sl.status<>'available' OR b.id IS NOT NULL OR se.ends_at<=statement_timestamp())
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
			var capacity, minutes int
			var slots json.RawMessage
			if err := rows.Scan(&id, &gid, &title, &start, &end, &capacity, &minutes, &slots, &waiting); err != nil {
				write(w, 500, response{"error": "Не удалось прочитать расписание"})
				return
			}
			a = append(a, response{"id": id, "group_id": gid, "title": title, "starts_at": start, "ends_at": end, "slot_minutes": minutes, "stream_capacity": capacity, "slots": slots, "waiting": waiting})
		}
		if rows.Err() != nil {
			write(w, 500, response{"error": "Не удалось прочитать расписание"})
			return
		}
		write(w, 200, response{"sessions": a})
		return
	}
	parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
	if c.Role == "teacher" || c.Role == "admin" {
		if r.URL.Path == "/api/sessions/templates" {
			s.templates(w, r, c)
			return
		}
		if r.Method == "POST" {
			switch {
			case r.URL.Path == "/api/sessions":
				s.saveSchedule(w, r, c, "")
				return
			case len(parts) == 4 && parts[2] != "" && parts[3] == "edit":
				s.saveSchedule(w, r, c, parts[2])
				return
			case len(parts) == 4 && parts[2] != "" && parts[3] == "cancel-session":
				s.cancelSchedule(w, r, c, parts[2])
				return
			}
		}
	}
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
