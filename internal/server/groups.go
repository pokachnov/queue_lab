package server

import (
	"net/http"
	"strings"
)

func (s *server) groups(w http.ResponseWriter, r *http.Request, c *claims) {
	if r.URL.Path == "/api/discover/groups" && r.Method == "GET" && c.Role == "student" {
		rows, e := s.db.Query(`SELECT g.id, g.name, sub.name, u.name, g.subject_id,
            CASE
                WHEN m.status = 'active' THEN 'active'
                WHEN EXISTS (
                    SELECT 1 FROM memberships a JOIN groups sibling ON sibling.id = a.group_id
                    WHERE a.student_id = $1 AND a.status = 'active' AND sibling.subject_id = g.subject_id
                ) THEN 'subject_taken'
                ELSE COALESCE(m.status, 'available')
            END
            FROM groups g
            JOIN subjects sub ON sub.id = g.subject_id
            JOIN users u ON u.id = g.teacher_id
            LEFT JOIN memberships m ON m.group_id = g.id AND m.student_id = $1
            ORDER BY sub.name, g.name, g.id`, c.UserID)
		if e != nil {
			write(w, 500, response{"error": "Ошибка базы данных"})
			return
		}
		defer rows.Close()
		out := []response{}
		for rows.Next() {
			var id, name, subject, teacher, subjectID, status string
			if err := rows.Scan(&id, &name, &subject, &teacher, &subjectID, &status); err != nil {
				write(w, 500, response{"error": "Ошибка базы данных"})
				return
			}
			out = append(out, response{"id": id, "name": name, "subject": subject, "teacher": teacher, "subject_id": subjectID, "status": status})
		}
		if rows.Err() != nil {
			write(w, 500, response{"error": "Ошибка базы данных"})
			return
		}
		write(w, 200, response{"groups": out})
		return
	}
	if r.URL.Path == "/api/groups" && r.Method == "GET" {
		if c.Role == "student" {
			rows, err := s.db.Query(`SELECT g.id,g.name,s.name,u.name,g.teacher_id,g.subject_id FROM groups g JOIN subjects s ON s.id=g.subject_id JOIN users u ON u.id=g.teacher_id JOIN memberships m ON m.group_id=g.id WHERE m.student_id=$1 AND m.status='active' ORDER BY g.created_at DESC`, c.UserID)
			if err != nil {
				write(w, 500, response{"error": "Ошибка базы данных"})
				return
			}
			defer rows.Close()
			items := []response{}
			for rows.Next() {
				var id, n, sub, teacher, tid, sid string
				if rows.Scan(&id, &n, &sub, &teacher, &tid, &sid) == nil {
					items = append(items, response{"id": id, "name": n, "subject": sub, "teacher": teacher, "teacher_id": tid, "subject_id": sid})
				}
			}
			write(w, 200, response{"groups": items})
			return
		}
		rows, e := s.db.Query(`SELECT g.id,g.name,s.name,u.name,g.teacher_id,g.subject_id FROM groups g JOIN subjects s ON s.id=g.subject_id JOIN users u ON u.id=g.teacher_id WHERE $1='admin' OR g.teacher_id=$2 ORDER BY g.created_at DESC`, c.Role, c.UserID)
		if e != nil {
			write(w, 500, response{"error": "Ошибка базы данных"})
			return
		}
		defer rows.Close()
		a := []response{}
		for rows.Next() {
			var id, n, sub, teacher, tid, sid string
			if rows.Scan(&id, &n, &sub, &teacher, &tid, &sid) == nil {
				a = append(a, response{"id": id, "name": n, "subject": sub, "teacher": teacher, "teacher_id": tid, "subject_id": sid})
			}
		}
		write(w, 200, response{"groups": a})
		return
	}
	if r.URL.Path == "/api/groups" && r.Method == "POST" && (c.Role == "teacher" || c.Role == "admin") {
		var in struct {
			Name      string `json:"name"`
			SubjectID string `json:"subject_id"`
			TeacherID string `json:"teacher_id"`
		}
		if body(r, &in) != nil || len([]rune(strings.TrimSpace(in.Name))) < 2 {
			write(w, 400, response{"error": "Укажите название группы"})
			return
		}
		var id string
		owner := c.UserID
		if c.Role == "admin" {
			var teacher string
			e2 := s.db.QueryRow(`SELECT id FROM users WHERE id=$1 AND role IN ('teacher','admin')`, in.TeacherID).Scan(&teacher)
			if e2 != nil {
				write(w, 400, response{"error": "Сначала назначьте пользователя преподавателем"})
				return
			}
			owner = teacher
		}
		e := s.db.QueryRow(`INSERT INTO groups(teacher_id,subject_id,name) VALUES($1,$2,$3) RETURNING id`, owner, in.SubjectID, strings.TrimSpace(in.Name)).Scan(&id)
		if e != nil {
			write(w, 400, response{"error": "Проверьте предмет"})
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
	gid := parts[2]
	if gid == "" {
		http.NotFound(w, r)
		return
	}
	if strings.HasSuffix(r.URL.Path, "/add-student") && r.Method == "POST" && (c.Role == "teacher" || c.Role == "admin") {
		var input struct {
			Email string `json:"email"`
		}
		if body(r, &input) != nil {
			write(w, 400, response{"error": "Укажите email ученика"})
			return
		}
		result, err := s.db.Exec(`INSERT INTO memberships(group_id,student_id,status)
		SELECT g.id,u.id,'active' FROM groups g CROSS JOIN users u
		WHERE g.id=$1 AND ($2='admin' OR g.teacher_id=$3) AND u.email=$4 AND u.role='student'
		ON CONFLICT(group_id,student_id) DO UPDATE SET status='active'`, gid, c.Role, c.UserID, strings.ToLower(strings.TrimSpace(input.Email)))
		if err != nil {
			write(w, 409, response{"error": "Ученик уже состоит в группе по этому предмету"})
			return
		}
		count, _ := result.RowsAffected()
		if count == 0 {
			write(w, 404, response{"error": "Ученик или доступная группа не найдены"})
			return
		}
		write(w, 200, response{"ok": true})
		return
	}
	if strings.HasSuffix(r.URL.Path, "/join") && r.Method == "POST" && c.Role == "student" {
		_, e := s.db.Exec(`INSERT INTO memberships(group_id,student_id,status) VALUES($1,$2,'pending') ON CONFLICT(group_id,student_id) DO UPDATE
            SET status='pending', created_at=now()
            WHERE memberships.status='rejected'`, gid, c.UserID)
		if e != nil {
			write(w, 400, response{"error": "Не удалось подать заявку"})
			return
		}
		write(w, 201, response{"ok": true})
		return
	}
	if strings.HasSuffix(r.URL.Path, "/memberships") && r.Method == "GET" && (c.Role == "teacher" || c.Role == "admin") {
		rows, e := s.db.Query(`SELECT m.student_id,u.name,u.email,m.status FROM memberships m JOIN users u ON u.id=m.student_id JOIN groups g ON g.id=m.group_id WHERE m.group_id=$1 AND ($2='admin' OR g.teacher_id=$3) ORDER BY m.created_at`, gid, c.Role, c.UserID)
		if e != nil {
			write(w, 500, response{"error": "Ошибка базы данных"})
			return
		}
		defer rows.Close()
		a := []response{}
		for rows.Next() {
			var id, n, email, status string
			if rows.Scan(&id, &n, &email, &status) == nil {
				a = append(a, response{"student_id": id, "name": n, "email": email, "status": status})
			}
		}
		write(w, 200, response{"members": a})
		return
	}
	if strings.HasSuffix(r.URL.Path, "/decision") && r.Method == "POST" && (c.Role == "teacher" || c.Role == "admin") {
		var in struct {
			StudentID string `json:"student_id"`
			Status    string `json:"status"`
		}
		if body(r, &in) != nil || (in.Status != "active" && in.Status != "rejected") {
			write(w, 400, response{"error": "Некорректное решение"})
			return
		}
		res, e := s.db.Exec(`UPDATE memberships m SET status=$1 FROM groups g WHERE m.group_id=g.id AND m.group_id=$2 AND m.student_id=$3 AND m.status='pending' AND ($4='admin' OR g.teacher_id=$5)`, in.Status, gid, in.StudentID, c.Role, c.UserID)
		if e != nil {
			write(w, 400, response{"error": "Не удалось обновить заявку"})
			return
		}
		n, _ := res.RowsAffected()
		if n == 0 {
			write(w, 404, response{"error": "Заявка не найдена"})
			return
		}
		write(w, 200, response{"ok": true})
		return
	}
	http.NotFound(w, r)
}
