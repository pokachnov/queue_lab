package server

import (
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
)

func (s *server) api(w http.ResponseWriter, r *http.Request) {
	c := r.Context().Value("claims").(*claims)
	if r.URL.Path == "/api/telegram" {
		s.telegram(w, r, c)
		return
	}
	if r.URL.Path == "/api/notifications" {
		s.notifications(w, r, c)
		return
	}
	if r.URL.Path == "/api/auth/logout" && r.Method == http.MethodPost {
		if _, err := s.db.ExecContext(r.Context(), "DELETE FROM auth_sessions WHERE id=$1", c.ID); err != nil {
			write(w, 500, response{"error": "Не удалось завершить сеанс"})
			return
		}
		http.SetCookie(w, sessionCookie(r, "", -1))
		write(w, 200, response{"ok": true})
		return
	}
	if r.URL.Path == "/api/me" {
		write(w, 200, response{"id": c.UserID, "name": c.Name, "role": c.Role})
		return
	}
	if c.Role == "admin" && r.URL.Path == "/api/admin/users" && r.Method == "GET" {
		rows, e := s.db.Query(`SELECT id,name,email,role,created_at FROM users ORDER BY created_at DESC`)
		if e != nil {
			write(w, 500, response{"error": "Ошибка базы данных"})
			return
		}
		defer rows.Close()
		items := []response{}
		for rows.Next() {
			var id, name, email, role string
			var at time.Time
			if rows.Scan(&id, &name, &email, &role, &at) == nil {
				items = append(items, response{"id": id, "name": name, "email": email, "role": role, "created_at": at})
			}
		}
		write(w, 200, response{"users": items})
		return
	}
	if c.Role == "admin" && r.URL.Path == "/api/admin/role" && r.Method == "POST" {
		var in struct {
			UserID string `json:"user_id"`
			Role   string `json:"role"`
		}
		if body(r, &in) != nil || uuid.Validate(in.UserID) != nil || (in.Role != "student" && in.Role != "teacher" && in.Role != "admin") {
			write(w, 400, response{"error": "Некорректная роль"})
			return
		}
		tx, err := s.db.BeginTx(r.Context(), nil)
		if err != nil {
			write(w, 500, response{"error": "Ошибка базы данных"})
			return
		}
		defer tx.Rollback()
		// Serialize role changes, then recheck the caller under the same lock.
		if _, err = tx.ExecContext(r.Context(), "LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE"); err != nil {
			write(w, 500, response{"error": "Не удалось изменить роль"})
			return
		}
		var authorized, self bool
		var admins int
		err = tx.QueryRowContext(r.Context(), `SELECT count(*), coalesce(bool_or(id=$1),false), $1::uuid=$2::uuid FROM users WHERE role='admin'`, c.UserID, in.UserID).Scan(&admins, &authorized, &self)
		if err != nil {
			write(w, 500, response{"error": "Ошибка базы данных"})
			return
		}
		if !authorized {
			write(w, 403, response{"error": "Недостаточно прав"})
			return
		}
		if admins == 1 && self && in.Role != "admin" {
			write(w, 400, response{"error": "Нельзя снять роль у последнего администратора"})
			return
		}
		res, err := tx.ExecContext(r.Context(), `UPDATE users SET role=$1 WHERE id=$2`, in.Role, in.UserID)
		if err != nil {
			write(w, 400, response{"error": "Не удалось изменить роль"})
			return
		}
		n, _ := res.RowsAffected()
		if n == 0 {
			write(w, 404, response{"error": "Пользователь не найден"})
			return
		}
		if err = tx.Commit(); err != nil {
			write(w, 500, response{"error": "Не удалось сохранить роль"})
			return
		}
		write(w, 200, response{"ok": true})
		return
	}
	if (r.URL.Path == "/api/subjects" || r.URL.Path == "/api/admin/subjects") && r.Method == "GET" {
		rows, e := s.db.Query(`SELECT id,name FROM subjects ORDER BY name`)
		if e != nil {
			write(w, 500, response{"error": "Ошибка базы данных"})
			return
		}
		defer rows.Close()
		a := []response{}
		for rows.Next() {
			var id, n string
			if rows.Scan(&id, &n) == nil {
				a = append(a, response{"id": id, "name": n})
			}
		}
		write(w, 200, response{"subjects": a})
		return
	}
	if c.Role == "admin" && r.URL.Path == "/api/admin/subjects" && r.Method == "POST" {
		var in struct {
			Name string `json:"name"`
		}
		if body(r, &in) != nil || len([]rune(strings.TrimSpace(in.Name))) < 2 {
			write(w, 400, response{"error": "Укажите название предмета"})
			return
		}
		_, e := s.db.Exec(`INSERT INTO subjects(name,created_by) VALUES($1,$2)`, strings.TrimSpace(in.Name), c.UserID)
		if e != nil {
			write(w, 409, response{"error": "Такой предмет уже существует"})
			return
		}
		write(w, 201, response{"ok": true})
		return
	}
	if r.URL.Path == "/api/discover/groups" && c.Role == "student" {
		s.groups(w, r, c)
		return
	}
	if strings.HasPrefix(r.URL.Path, "/api/groups") {
		s.groups(w, r, c)
		return
	}
	if strings.HasPrefix(r.URL.Path, "/api/sessions") {
		s.sessions(w, r, c)
		return
	}
	http.NotFound(w, r)
}
