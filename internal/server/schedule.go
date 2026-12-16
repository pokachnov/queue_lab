package server

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"strings"
	"time"
)

const insertSeats = `INSERT INTO slots(session_id,starts_at,ends_at,position)
                SELECT se.id, se.starts_at + (p / $2::int) * se.slot_duration,
                    se.starts_at + (p / $2::int + 1) * se.slot_duration, p
                FROM sessions se CROSS JOIN generate_series(0,$3::int-1) p WHERE se.id=$1`

func (s *server) templates(w http.ResponseWriter, r *http.Request, c *claims) {
	switch r.Method {
	case "GET":
		var data json.RawMessage
		err := s.db.QueryRowContext(r.Context(), `SELECT coalesce(json_agg(json_build_object('id',t.id,'name',t.name,'settings',t.settings) ORDER BY t.name),'[]')
          FROM session_templates t JOIN groups g ON g.id=t.group_id WHERE t.owner_id=$1 AND ($2='admin' OR g.teacher_id=$1)`, c.UserID, c.Role).Scan(&data)
		if err == nil {
			write(w, 200, response{"templates": data})
			return
		}
	case "POST":
		var input struct{ ID string }
		if body(r, &input) == nil {
			if _, err := s.db.ExecContext(r.Context(), "DELETE FROM session_templates WHERE id=$1 AND owner_id=$2", input.ID, c.UserID); err == nil {
				write(w, 200, response{"ok": true})
				return
			}
		}
	}
	write(w, 400, response{"error": "Не удалось обработать шаблоны"})
}

func (s *server) saveSchedule(w http.ResponseWriter, r *http.Request, c *claims, editID string) {
	var in struct {
		Repeat         int    `json:"repeat"`
		Weeks          int    `json:"weeks"`
		Template       string `json:"template"`
		GroupID        string `json:"group_id"`
		Title          string `json:"title"`
		StartsAt       string `json:"starts_at"`
		EndsAt         string `json:"ends_at"`
		StreamCapacity *int   `json:"stream_capacity"`
		SlotMinutes    int    `json:"slot_minutes"`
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
	if in.SlotMinutes == 0 && in.StreamCapacity == nil {
		in.SlotMinutes = 20
	}
	title := strings.TrimSpace(in.Title)
	if title == "" || (in.StreamCapacity == nil && (in.SlotMinutes < 5 || in.SlotMinutes > 60)) {
		write(w, 400, response{"error": "Укажите название и длительность слота от 5 до 60 минут"})
		return
	}
	end := start.Add(80 * time.Minute)
	capacity := 1
	if in.StreamCapacity != nil {
		capacity = *in.StreamCapacity
		end, e = time.Parse(time.RFC3339, in.EndsAt)
		if e != nil || !end.After(start) || end.Sub(start) > 24*time.Hour || capacity < 1 || capacity > 100 || in.SlotMinutes < 1 || in.SlotMinutes > 1440 {
			write(w, 400, response{"error": "Проверьте время потоков (до 24 часов) и число мест (1–100)"})
			return
		}
	} else if in.EndsAt != "" {
		write(w, 400, response{"error": "Укажите вместимость потока"})
		return
	}
	duration := time.Duration(in.SlotMinutes) * time.Minute
	count := int(end.Sub(start) / duration)
	if in.StreamCapacity != nil && (end.Sub(start)%duration != 0 || count*capacity > 1000) {
		write(w, 400, response{"error": "Нужны полные интервалы и не более 1000 мест на защиту"})
		return
	}

	if in.Repeat == 0 {
		in.Repeat = 1
	}
	if in.Weeks == 0 {
		in.Weeks = 1
	}
	in.Template = strings.TrimSpace(in.Template)
	if in.Repeat < 1 || in.Repeat > 26 || (in.Weeks != 1 && in.Weeks != 2) || count*capacity*in.Repeat > 5000 || len([]rune(in.Template)) > 80 || (editID != "" && (in.Repeat != 1 || in.Template != "")) {
		write(w, 400, response{"error": "Проверьте дату и повторы: до 26 занятий и 5000 мест на серию"})
		return
	}
	tx, e := s.db.BeginTx(r.Context(), nil)
	if e != nil {
		write(w, 500, response{"error": "Ошибка базы данных"})
		return
	}
	defer tx.Rollback()
	if editID != "" {
		if !start.After(time.Now()) {
			write(w, 400, response{"error": "Выберите новое время в будущем"})
			return
		}
		var oldStart time.Time
		var sameGrid bool
		e = tx.QueryRow(`SELECT se.starts_at, (se.ends_at-se.starts_at=$5*interval '1 minute' AND se.slot_duration=$6*interval '1 minute' AND se.stream_capacity IS NOT DISTINCT FROM $7::int)
         FROM sessions se JOIN groups g ON g.id=se.group_id WHERE se.id=$1 AND g.id=$2 AND ($3='admin' OR g.teacher_id=$4)
         AND se.starts_at>statement_timestamp() FOR UPDATE OF se`, editID, in.GroupID, c.Role, c.UserID, int(end.Sub(start)/time.Minute), in.SlotMinutes, in.StreamCapacity).Scan(&oldStart, &sameGrid)
		if e != nil {
			write(w, 409, response{"error": "Защита недоступна или уже началась"})
			return
		}
		if !sameGrid {
			var busy bool
			e = tx.QueryRow(`SELECT EXISTS(SELECT FROM slots WHERE session_id=$1 AND status<>'available') OR EXISTS(SELECT FROM session_waiters WHERE session_id=$1)`, editID).Scan(&busy)
			if e != nil || busy {
				write(w, 409, response{"error": "Есть записи. Сохраните тип защиты, продолжительность и число мест."})
				return
			}
		}
		_, e = tx.Exec(`UPDATE sessions SET title=$2, starts_at=$3,ends_at=$4,slot_duration=$5*interval '1 minute',stream_capacity=$6 WHERE id=$1`, editID, title, start, end, in.SlotMinutes, in.StreamCapacity)
		if e == nil && sameGrid {
			_, e = tx.Exec(`UPDATE slots SET starts_at=starts_at+d, ends_at=ends_at+d, booked_for=booked_for+d FROM (SELECT $2::timestamptz-$3::timestamptz AS d) delta WHERE session_id=$1`, editID, start, oldStart)
		} else if e == nil {
			if _, e = tx.Exec("DELETE FROM slots WHERE session_id=$1", editID); e == nil {
				_, e = tx.Exec(insertSeats, editID, capacity, count*capacity)
			}
		}
		if e == nil {
			e = notifyChange(tx, editID, false)
		}
		if e != nil || tx.Commit() != nil {
			write(w, 500, response{"error": "Не удалось изменить защиту"})
			return
		}
		write(w, 200, response{"id": editID})
		return
	}
	var ids []string
	for i := 0; i < in.Repeat; i++ {
		var id string
		offset := time.Duration(7*24*i*in.Weeks) * time.Hour
		e = tx.QueryRow(`INSERT INTO sessions(group_id,title,starts_at,ends_at,slot_duration,stream_capacity) SELECT id,$2,$3,$4,$7 * interval '1 minute',$8 FROM groups WHERE id=$1 AND ($5='admin' OR teacher_id=$6) RETURNING id`, in.GroupID, title, start.Add(offset), end.Add(offset), c.Role, c.UserID, in.SlotMinutes, in.StreamCapacity).Scan(&id)

		if e == nil {
			_, e = tx.Exec(insertSeats, id, capacity, count*capacity)
		}
		if e != nil {
			write(w, 400, response{"error": "Не удалось создать расписание; проверьте группу"})
			return
		}
		ids = append(ids, id)
	}
	if in.Template != "" {
		settings, _ := json.Marshal(in)
		_, e = tx.Exec(`INSERT INTO session_templates(owner_id,group_id,name,settings) VALUES($1,$2,$3,$4)`, c.UserID, in.GroupID, in.Template, string(settings))
		if e != nil {
			write(w, 409, response{"error": "Не удалось сохранить шаблон. Выберите другое имя."})
			return
		}
	}
	if tx.Commit() != nil {
		write(w, 500, response{"error": "Не удалось сохранить расписание"})
		return
	}
	write(w, 201, response{"id": ids[0], "ids": ids})
}

// Cancellation events must survive deletion of the future schedule.
func notifyChange(tx *sql.Tx, id string, cancelled bool) error {
	_, err := tx.Exec(`INSERT INTO notification_events(user_id,group_id,session_id,kind,message)
    SELECT m.student_id,se.group_id,CASE WHEN $2 THEN NULL ELSE se.id END,'shift',
      CASE WHEN $2 THEN 'Отменена защита · ' ELSE 'Изменена защита · ' END || se.title || ' · ' ||
      to_char(coalesce(sl.starts_at,se.starts_at) AT TIME ZONE 'Europe/Moscow','DD.MM.YYYY HH24:MI') || ' МСК'
    FROM sessions se JOIN memberships m ON m.group_id=se.group_id AND m.status='active'
    LEFT JOIN slots sl ON sl.session_id=se.id AND sl.student_id=m.student_id AND sl.status='booked'
    WHERE se.id=$1 AND (sl.id IS NOT NULL OR EXISTS(SELECT FROM session_waiters w WHERE w.student_id=m.student_id AND w.session_id=se.id))`, id, cancelled)
	return err
}

func (s *server) cancelSchedule(w http.ResponseWriter, r *http.Request, c *claims, id string) {
	tx, e := s.db.BeginTx(r.Context(), nil)
	if e != nil {
		write(w, 500, response{"error": "Ошибка базы данных"})
		return
	}
	defer tx.Rollback()
	var ok bool
	e = tx.QueryRow(`SELECT true FROM sessions se JOIN groups g ON g.id=se.group_id
        WHERE se.id=$1 AND ($2='admin' OR g.teacher_id=$3) AND se.starts_at>statement_timestamp() FOR UPDATE OF se`, id, c.Role, c.UserID).Scan(&ok)
	if e != nil {
		write(w, 409, response{"error": "Защита недоступна или уже началась"})
		return
	}
	if e = notifyChange(tx, id, true); e == nil {
		_, e = tx.Exec("DELETE FROM sessions WHERE id=$1", id)
	}
	if e != nil || tx.Commit() != nil {
		write(w, 500, response{"error": "Не удалось отменить защиту"})
		return
	}
	write(w, 200, response{"ok": true})
}
