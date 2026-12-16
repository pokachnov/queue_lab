package server

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
	"go.uber.org/zap"
)

func integrationDatabase(t *testing.T) *sql.DB {
	t.Helper()
	if testing.Short() {
		t.Skip("PostgreSQL integration")
	}
	dsn := os.Getenv("QUEUELAB_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set QUEUELAB_TEST_DATABASE_URL or run make test-integration")
	}
	config, err := pgx.ParseConfig(dsn)
	if err != nil {
		t.Fatal("invalid test database connection string")
	}
	config.ConnectTimeout = 5 * time.Second
	base := stdlib.OpenDB(*config)
	t.Cleanup(func() { _ = base.Close() })

	schema := pgx.Identifier{"queuelab_test_" + uuid.NewString()}.Sanitize()
	if _, err = base.ExecContext(t.Context(), "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := base.Exec("DROP SCHEMA " + schema + " CASCADE"); err != nil {
			t.Error(err)
		}
	})
	config.RuntimeParams["search_path"] = schema
	db := stdlib.OpenDB(*config)
	t.Cleanup(func() { _ = db.Close() })

	t.Chdir(filepath.Join("..", ".."))
	for range 2 {
		if err := runMigrations(db); err != nil {
			t.Fatal(err)
		}
		if got := db.Stats().InUse; got != 0 {
			t.Fatalf("migrations left %d connections checked out", got)
		}
	}
	return db
}

func TestIntegrationQueueWorkflow(t *testing.T) {
	db := integrationDatabase(t)
	// Serving a schedule must not require a second database connection.
	db.SetMaxOpenConns(1)
	handler := (&server{db: db, jwtKey: []byte("isolated-test-key-at-least-32-bytes"), logger: zap.NewNop()}).routes()

	call := func(t *testing.T, method, path, token string, input any, want int, result any) {
		t.Helper()
		var payload bytes.Buffer
		if input != nil {
			if err := json.NewEncoder(&payload).Encode(input); err != nil {
				t.Fatal(err)
			}
		}
		req := httptest.NewRequest(method, "/api"+path, &payload)
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != want {
			t.Fatalf("%s %s: status %d, want %d. Body: %s", method, path, rec.Code, want, rec.Body)
		}
		if result != nil {
			if err := json.Unmarshal(rec.Body.Bytes(), result); err != nil {
				t.Fatal(err)
			}
		}
	}

	type account struct {
		Token string
		User  struct{ ID, Role string }
	}
	type entity struct{ ID string }
	const password = "QueueTestPass9!"
	register := func(email, name string) account {
		t.Helper()
		var a account
		call(t, "POST", "/auth/register", "", response{"email": email, "name": name, "password": password}, 200, &a)
		if a.Token == "" || a.User.ID == "" || a.User.Role != "student" {
			t.Fatal("registered user did not receive a student account")
		}
		return a
	}
	student := register("student@example.test", "Ученик")
	teacher := register("teacher@example.test", "Учитель")
	admin := register("admin@example.test", "Администратор")
	otherStudent := register("other@example.test", "Другой ученик")
	if _, err := db.Exec("UPDATE users SET role='admin' WHERE id=$1", admin.User.ID); err != nil {
		t.Fatal(err)
	}

	t.Run("registration login and role changes", func(t *testing.T) {
		call(t, "POST", "/auth/register", "", response{"name": "12", "email": "wrong", "password": "short"}, 400, nil)
		call(t, "POST", "/auth/register", "", response{"name": "Другой", "email": " STUDENT@example.test ", "password": password}, 409, nil)
		call(t, "POST", "/auth/login", "", response{"email": "admin@example.test", "password": "incorrect"}, 401, nil)
		var loggedIn account
		call(t, "POST", "/auth/login", "", response{"email": "admin@example.test", "password": password}, 200, &loggedIn)
		if loggedIn.User.Role != "admin" {
			t.Fatal("login did not return the current role")
		}
		call(t, "POST", "/auth/logout", loggedIn.Token, nil, 200, nil)
		call(t, "GET", "/me", loggedIn.Token, nil, 401, nil)
		call(t, "GET", "/admin/users", student.Token, nil, 404, nil)
		call(t, "POST", "/admin/role", admin.Token, response{"user_id": admin.User.ID, "role": "student"}, 400, nil)
	})
	t.Run("browser cookie is private and revocable", func(t *testing.T) {
		req := httptest.NewRequest("POST", "/api/auth/login", strings.NewReader(`{"email":"student@example.test","password":"QueueTestPass9!"}`))
		req.Header.Set("X-QueueLab-Session", "browser")
		req.Header.Set("X-Forwarded-Proto", "https")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		cookies := rec.Result().Cookies()
		if rec.Code != 200 || strings.Contains(rec.Body.String(), `"token"`) || len(cookies) != 1 {
			t.Fatal("expected a browser session delivered only in a cookie")
		}
		cookie := cookies[0]
		if !cookie.Secure || !cookie.HttpOnly || cookie.SameSite != http.SameSiteStrictMode {
			t.Fatal("cookie protections missing")
		}
		check := func(method, path string, browser bool, want int) {
			t.Helper()
			r := httptest.NewRequest(method, path, nil)
			r.AddCookie(cookie)
			if browser {
				r.Header.Set("X-QueueLab-Session", "browser")
			}
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, r)
			if w.Code != want {
				t.Fatalf("%s %s: got %d, want %d", method, path, w.Code, want)
			}
		}
		check("GET", "/api/me", true, 200)
		check("POST", "/api/auth/logout", false, 403)
		check("POST", "/api/auth/logout", true, 200)
		check("GET", "/api/me", true, 401)
	})
	call(t, "POST", "/admin/role", admin.Token, response{"user_id": teacher.User.ID, "role": "teacher"}, 200, nil)
	call(t, "POST", "/admin/subjects", admin.Token, response{"name": "Тестовый предмет"}, 201, nil)

	var subjects struct {
		Subjects []struct{ ID, Name string }
	}
	call(t, "GET", "/subjects", teacher.Token, nil, 200, &subjects)
	var subjectID string
	for _, subject := range subjects.Subjects {
		if subject.Name == "Тестовый предмет" {
			subjectID = subject.ID
		}
	}
	if subjectID == "" || len(subjects.Subjects) != 3 {
		t.Fatal("expected the new subject and two subjects from the migration")
	}
	var group entity
	call(t, "POST", "/groups", teacher.Token, response{"name": "Группа А", "subject_id": subjectID}, 201, &group)
	groupPath := "/groups/" + group.ID
	decision := response{"student_id": student.User.ID, "status": "active"}

	t.Run("application approval and discipline constraint", func(t *testing.T) {
		var discovery struct{ Groups []entity }
		call(t, "GET", "/discover/groups", student.Token, nil, 200, &discovery)
		if len(discovery.Groups) != 1 || discovery.Groups[0].ID != group.ID {
			t.Fatal("new group missing from discovery")
		}
		call(t, "POST", groupPath+"/join", student.Token, response{}, 201, nil)
		call(t, "POST", groupPath+"/decision", teacher.Token, decision, 200, nil)
		call(t, "POST", groupPath+"/join", student.Token, response{}, 201, nil)
		var myGroups struct{ Groups []entity }
		call(t, "GET", "/groups", student.Token, nil, 200, &myGroups)
		if len(myGroups.Groups) != 1 || myGroups.Groups[0].ID != group.ID {
			t.Fatal("repeated application reset membership")
		}
		var other entity
		call(t, "POST", "/groups", teacher.Token, response{"name": "Группа Б", "subject_id": subjectID}, 201, &other)
		call(t, "POST", "/groups/"+other.ID+"/join", student.Token, response{}, 201, nil)
		call(t, "POST", "/groups/"+other.ID+"/decision", teacher.Token, decision, 400, nil)
	})

	t.Run("rejection and direct enrollment", func(t *testing.T) {
		call(t, "POST", groupPath+"/join", otherStudent.Token, response{}, 201, nil)
		call(t, "POST", groupPath+"/decision", teacher.Token, response{"student_id": otherStudent.User.ID, "status": "rejected"}, 200, nil)
		var groups struct{ Groups []entity }
		call(t, "GET", "/groups", otherStudent.Token, nil, 200, &groups)
		if len(groups.Groups) != 0 {
			t.Fatal("rejected application granted group access")
		}
		var catalog struct{ Groups []struct{ ID, Status string } }
		call(t, "GET", "/discover/groups", otherStudent.Token, nil, 200, &catalog)
		found := false
		for _, item := range catalog.Groups {
			if item.ID == group.ID && item.Status == "rejected" {
				found = true
			}
		}
		if !found {
			t.Fatal("rejected group missing from catalog")
		}
		call(t, "POST", groupPath+"/join", otherStudent.Token, response{}, 201, nil)
		call(t, "POST", groupPath+"/decision", teacher.Token, response{"student_id": otherStudent.User.ID, "status": "active"}, 200, nil)
		call(t, "POST", groupPath+"/add-student", teacher.Token, response{"email": "other@example.test"}, 200, nil)
		call(t, "GET", "/groups", otherStudent.Token, nil, 200, &groups)
		if len(groups.Groups) != 1 || groups.Groups[0].ID != group.ID {
			t.Fatal("direct enrollment did not grant group access")
		}
	})

	t.Run("student joins groups across subjects", func(t *testing.T) {
		var another entity
		for _, sub := range subjects.Subjects {
			if sub.ID != subjectID {
				call(t, "POST", "/groups", teacher.Token, response{"name": "Физика А", "subject_id": sub.ID}, 201, &another)
				break
			}
		}
		path := "/groups/" + another.ID
		call(t, "POST", path+"/join", student.Token, response{}, 201, nil)
		call(t, "POST", path+"/decision", teacher.Token, decision, 200, nil)
		var result struct{ Groups []entity }
		call(t, "GET", "/groups", student.Token, nil, 200, &result)
		if len(result.Groups) != 2 {
			t.Fatal("expected two active groups across subjects")
		}
	})

	for _, action := range []string{"passed", "skipped", "revision"} {
		t.Run("booking and advance "+action, func(t *testing.T) {
			type slot struct {
				ID     string `json:"slot_id"`
				Status string
				Start  time.Time `json:"starts_at"`
				End    time.Time `json:"ends_at"`
			}
			type session struct {
				ID    string
				Start time.Time `json:"starts_at"`
				End   time.Time `json:"ends_at"`
				Slots []slot
			}
			start := time.Now().UTC().Add(5 * time.Minute)
			input := response{"group_id": group.ID, "title": "Лабораторная", "starts_at": start.Format(time.RFC3339), "slot_minutes": 2}
			call(t, "POST", "/sessions", teacher.Token, input, 400, nil)
			input["slot_minutes"] = 25
			var created entity
			call(t, "POST", "/sessions", teacher.Token, input, 201, &created)
			read := func() session {
				var data struct{ Sessions []session }
				call(t, "GET", "/sessions", student.Token, nil, 200, &data)
				for _, item := range data.Sessions {
					if item.ID == created.ID {
						return item
					}
				}
				t.Fatal("session missing from student's schedule")
				return session{}
			}
			before := read()
			if len(before.Slots) != 3 || before.End.Sub(before.Start) != 80*time.Minute {
				t.Fatal("unexpected session duration or slot count")
			}
			booking := func(slot slot, status int) {
				call(t, "POST", "/sessions/"+slot.ID+"/book", student.Token, response{}, status, nil)
			}
			booking(before.Slots[0], 200)
			booking(before.Slots[1], 409)
			call(t, "POST", "/sessions/"+before.Slots[0].ID+"/book", otherStudent.Token, response{}, 409, nil)
			advancePath := "/sessions/" + created.ID + "/advance"
			advance := response{"slot_id": before.Slots[0].ID, "action": action}
			if action == "revision" {
				advance["comment"] = "Исправьте расчёт"
			}
			call(t, "POST", advancePath, teacher.Token, advance, 400, nil)

			// Move the fixture into the past to exercise real queue timing without sleeps.
			for _, query := range []string{
				"UPDATE slots SET starts_at=starts_at-interval '6 minutes', ends_at=ends_at-interval '6 minutes' WHERE session_id=$1",
				"UPDATE sessions SET starts_at=starts_at-interval '6 minutes', ends_at=ends_at-interval '6 minutes' WHERE id=$1",
			} {
				if _, err := db.Exec(query, created.ID); err != nil {
					t.Fatal(err)
				}
			}
			call(t, "POST", advancePath, teacher.Token, advance, 200, nil)
			call(t, "POST", advancePath, teacher.Token, advance, 409, nil)
			after := read()
			var peer struct {
				Sessions []struct {
					ID    string
					Slots []struct {
						Status, Student string
						StudentID       string `json:"student_id"`
						Feedback        *string
					}
				}
			}
			call(t, "GET", "/sessions", otherStudent.Token, nil, 200, &peer)
			found := false
			for _, visible := range peer.Sessions {
				if visible.ID == created.ID {
					found = true
					first := visible.Slots[0]
					if first.Status != "closed" || first.Student != "" || first.StudentID != "" || first.Feedback != nil {
						t.Fatal("another student could see a private result")
					}
				}
			}
			if !found {
				t.Fatal("group session missing for peer")
			}
			if len(after.Slots) != 4 || after.Slots[0].Status != action ||
				!after.Slots[1].Start.Before(before.Slots[1].Start.Add(-6*time.Minute)) ||
				after.Slots[1].Start.Before(after.Start) ||
				after.Slots[3].Status != "available" || after.Slots[3].End.After(after.End) {
				t.Fatalf("unexpected queue after %s: %+v", action, after)
			}
			if action != "passed" {
				booking(after.Slots[2], 200)
			} else {
				booking(after.Slots[2], 409)
			}
		})
	}

	t.Run("move cancellation and waiting offer", func(t *testing.T) {
		var se entity
		call(t, "POST", "/sessions", teacher.Token, response{"group_id": group.ID, "title": "Очередь", "starts_at": time.Now().Add(time.Hour).Format(time.RFC3339), "slot_minutes": 40}, 201, &se)
		var first, second string
		if err := db.QueryRow("SELECT a.id,b.id FROM slots a JOIN slots b ON a.session_id=b.session_id WHERE a.session_id=$1 AND a.position=0 AND b.position=1", se.ID).Scan(&first, &second); err != nil {
			t.Fatal(err)
		}
		post := func(id, action string, who account, data response, status int) {
			call(t, "POST", "/sessions/"+id+"/"+action, who.Token, data, status, nil)
		}
		post(first, "book", student, nil, 200)
		post(second, "move", student, response{"from": first}, 200)
		post(first, "book", otherStudent, nil, 200)
		post(first, "move", student, response{"from": second}, 409)
		waiter := register("waiter@example.test", "Участник")
		call(t, "POST", groupPath+"/add-student", teacher.Token, response{"email": "waiter@example.test"}, 200, nil)
		post(se.ID, "wait", waiter, nil, 200)
		post(second, "cancel", student, nil, 200)
		post(second, "book", student, nil, 409)
		post(second, "book", waiter, nil, 200)
	})

	t.Run("late booking keeps full duration and respects the next reservation", func(t *testing.T) {
		var se entity
		start := time.Now().UTC().Truncate(time.Minute).Add(-5 * time.Minute)
		call(t, "POST", "/sessions", teacher.Token, response{"group_id": group.ID, "title": "Rolling slot", "starts_at": start.Format(time.RFC3339), "slot_minutes": 16}, 201, &se)
		var data struct {
			Sessions []struct {
				ID    string
				Slots []struct {
					ID    string
					Start time.Time `json:"starts_at"`
					End   time.Time `json:"ends_at"`
				}
			}
		}
		call(t, "GET", "/sessions", student.Token, nil, 200, &data)
		for _, session := range data.Sessions {
			if session.ID != se.ID {
				continue
			}
			if len(session.Slots) != 4 {
				t.Fatalf("expected 4 full slots, got %d", len(session.Slots))
			}
			for i, sl := range session.Slots {
				if sl.End.Sub(sl.Start) != 16*time.Minute || (i > 0 && sl.Start.Before(session.Slots[i-1].End)) {
					t.Fatal("short or overlapping projection")
				}
			}
			first := session.Slots[0]
			second := session.Slots[1]
			call(t, "POST", "/sessions/"+second.ID+"/book", otherStudent.Token, nil, 200, nil)
			call(t, "POST", "/sessions/"+first.ID+"/book", student.Token, nil, 200, nil)
			var exact bool
			if err := db.QueryRow("SELECT a.ends_at-a.starts_at=interval '16 minutes' AND a.ends_at<=b.starts_at FROM slots a, slots b WHERE a.id=$1 AND b.id=$2", first.ID, second.ID).Scan(&exact); err != nil || !exact {
				t.Fatalf("incorrect persisted interval: %v", err)
			}
			return
		}
		t.Fatal("missing session")
	})

	t.Run("notification ownership and read receipt", func(t *testing.T) {
		var feed struct {
			Items []struct {
				Key, Kind string
				Read      bool
			}
		}
		call(t, "GET", "/notifications", student.Token, nil, 200, &feed)
		var key string
		for _, item := range feed.Items {
			if item.Kind == "revision" {
				key = item.Key
				break
			}
		}
		if key == "" {
			t.Fatal("missing revision notification")
		}
		call(t, "POST", "/notifications", student.Token, response{"key": key}, 200, nil)
		call(t, "GET", "/notifications", student.Token, nil, 200, &feed)
		found := false
		for _, item := range feed.Items {
			if item.Key == key && item.Read {
				found = true
			}
		}
		if !found {
			t.Fatal("read receipt missing")
		}
		call(t, "GET", "/notifications", otherStudent.Token, nil, 200, &feed)
		for _, item := range feed.Items {
			if item.Key == key {
				t.Fatal("another student saw private feedback")
			}
		}
	})

	t.Run("telegram dispatch scopes and preferences", func(t *testing.T) {
		raw, err := os.ReadFile("telegram/delivery.sql")
		if err != nil {
			t.Fatal(err)
		}
		feed := strings.NewReplacer("$1", "recipient.user_id", "$2", "recipient.role").Replace(notificationFeed)
		query := strings.ReplaceAll(string(raw), "/* PERSONAL_FEED */", feed)
		for index, id := range []string{student.User.ID, teacher.User.ID, admin.User.ID} {
			if _, err = db.Exec("INSERT INTO telegram_links(user_id,chat_id,linked_at) VALUES ($1,$2,now()-interval '1 day')", id, index+100); err != nil {
				t.Fatal(err)
			}
		}
		check := func(want int) {
			t.Helper()
			var n int
			err = db.QueryRow("SELECT count(*) FROM ("+query+") q WHERE kind='revision' AND user_id=$1", student.User.ID).Scan(&n)
			if err != nil || n != want {
				t.Fatalf("revision deliveries %d want %d: %v", n, want, err)
			}
			err = db.QueryRow("SELECT count(*) FROM ("+query+") q WHERE kind='revision' AND user_id<>$1", student.User.ID).Scan(&n)
			if err != nil || n != 0 {
				t.Fatalf("private delivery leaked: %v", err)
			}
		}
		var daySession string
		if err = db.QueryRow(`INSERT INTO sessions(group_id,title,starts_at,ends_at,slot_duration)
            VALUES($1,'daily', '2035-05-05 10:00+03','2035-05-05 11:20+03',interval '20 minutes') RETURNING id`, group.ID).Scan(&daySession); err != nil {
			t.Fatal(err)
		}
		if _, err = db.Exec(`INSERT INTO slots(session_id,position,student_id,status,starts_at,ends_at)
            VALUES($1,0,$2,'booked','2035-05-05 10:00+03','2035-05-05 10:20+03')`, daySession, student.User.ID); err != nil {
			t.Fatal(err)
		}
		for _, clock := range []string{"08:59", "09:00"} {
			dated := strings.ReplaceAll(query, "now()", "timestamptz '2035-05-05 "+clock+"+03'")
			var students, staff int
			err = db.QueryRow("SELECT count(*) FILTER(WHERE user_id=$1),count(*) FILTER(WHERE user_id<>$1) FROM ("+dated+") q WHERE kind='today'", student.User.ID).Scan(&students, &staff)
			if err != nil || (clock == "08:59" && students+staff != 0) || (clock == "09:00" && (students != 1 || staff != 2)) {
				t.Fatalf("daily schedule %s: %d %d %v", clock, students, staff, err)
			}
		}
		check(1)
		var preferences struct {
			Linked       bool
			Muted, Kinds []string
		}
		call(t, "GET", "/telegram", student.Token, nil, 200, &preferences)
		if !preferences.Linked || len(preferences.Kinds) != 8 {
			t.Fatal(preferences)
		}
		mute := response{"kind": "revision", "enabled": false}
		call(t, "PATCH", "/telegram", teacher.Token, mute, 400, nil)
		call(t, "PATCH", "/telegram", otherStudent.Token, mute, 409, nil)
		call(t, "PATCH", "/telegram", student.Token, response{"kind": "revision"}, 400, nil)
		call(t, "PATCH", "/telegram", student.Token, mute, 200, nil)
		call(t, "PATCH", "/telegram", student.Token, mute, 200, &preferences)
		if len(preferences.Muted) != 1 || preferences.Muted[0] != "revision" {
			t.Fatal(preferences)
		}
		check(0)
		if _, err = db.Exec("UPDATE telegram_links SET muted=array_append(muted,'today') WHERE user_id=$1", student.User.ID); err != nil {
			t.Fatal(err)
		}
		call(t, "PATCH", "/telegram", student.Token, response{"kind": "revision", "enabled": true}, 200, &preferences)
		if len(preferences.Muted) != 1 || preferences.Muted[0] != "today" {
			t.Fatal(preferences)
		}
		check(1)
		call(t, "GET", "/telegram", admin.Token, nil, 200, &preferences)
		if len(preferences.Kinds) != 4 || len(preferences.Muted) != 0 {
			t.Fatal(preferences)
		}
	})

	t.Run("archive retention follows session end", func(t *testing.T) {
		for _, tc := range []struct {
			age                               time.Duration
			sessions, slots, waiters, results int
		}{
			{90*24*time.Hour - time.Hour, 1, 2, 1, 1},
			{90*24*time.Hour + time.Hour, 1, 1, 0, 1},
			{180*24*time.Hour - time.Hour, 1, 1, 0, 1},
			{180*24*time.Hour + time.Hour, 0, 0, 0, 0},
		} {
			var se entity
			start := time.Now().Add(-tc.age - 80*time.Minute)
			call(t, "POST", "/sessions", teacher.Token, response{"group_id": group.ID, "title": "Archive", "starts_at": start.Format(time.RFC3339), "slot_minutes": 40}, 201, &se)
			if _, err := db.Exec("UPDATE slots SET student_id=$2,status='revision',feedback='review' WHERE session_id=$1 AND position=0", se.ID, student.User.ID); err != nil {
				t.Fatal(err)
			}
			if _, err := db.Exec("INSERT INTO session_waiters(session_id,student_id) VALUES($1,$2)", se.ID, otherStudent.User.ID); err != nil {
				t.Fatal(err)
			}
			for range 2 {
				if err := (&server{db: db}).expireArchive(t.Context()); err != nil {
					t.Fatal(err)
				}
			}
			var sessions, slots, waiters, results int
			err := db.QueryRow(`SELECT (SELECT count(*) FROM sessions WHERE id=$1),
                (SELECT count(*) FROM slots WHERE session_id=$1),
                (SELECT count(*) FROM session_waiters WHERE session_id=$1),
                (SELECT count(*) FROM slots WHERE session_id=$1 AND student_id=$2 AND feedback='review')`, se.ID, student.User.ID).Scan(&sessions, &slots, &waiters, &results)
			if err != nil || sessions != tc.sessions || slots != tc.slots || waiters != tc.waiters || results != tc.results {
				t.Fatalf("age %v: %d sessions %d slots %d waiters %d results, %v", tc.age, sessions, slots, waiters, results, err)
			}
		}
	})

	t.Run("recurring schedules, templates and protected changes", func(t *testing.T) {
		start := time.Now().UTC().Truncate(time.Minute).Add(48 * time.Hour)
		in := response{"title": "Seminar", "group_id": group.ID, "starts_at": start, "slot_minutes": 20, "repeat": 3, "weeks": 2, "template": "Weekly"}
		var result struct{ IDs []string }
		call(t, "POST", "/sessions", teacher.Token, in, 201, &result)
		if len(result.IDs) != 3 {
			t.Fatal(result)
		}
		id := result.IDs[0]
		var last time.Time
		if err := db.QueryRow("SELECT starts_at FROM sessions WHERE id=$1", result.IDs[2]).Scan(&last); err != nil || !last.Equal(start.Add(28*24*time.Hour)) {
			t.Fatal(err, last)
		}
		var list struct{ Templates []entity }
		call(t, "GET", "/sessions/templates", teacher.Token, nil, 200, &list)
		if len(list.Templates) != 1 {
			t.Fatal(list)
		}
		call(t, "POST", "/sessions/templates", teacher.Token, response{"id": list.Templates[0].ID}, 200, nil)
		call(t, "GET", "/sessions/templates", teacher.Token, nil, 200, &list)
		if len(list.Templates) != 0 {
			t.Fatal(list)
		}
		var seat string
		if err := db.QueryRow("SELECT id FROM slots WHERE session_id=$1 AND position=0", id).Scan(&seat); err != nil {
			t.Fatal(err)
		}
		call(t, "POST", "/sessions/"+seat+"/book", student.Token, nil, 200, nil)
		in["repeat"] = 1
		in["template"] = ""
		in["starts_at"] = start.Add(time.Hour)
		in["slot_minutes"] = 10
		path := "/sessions/" + id
		call(t, "POST", path+"/edit", teacher.Token, in, 409, nil)
		in["slot_minutes"] = 20
		call(t, "POST", path+"/edit", teacher.Token, in, 200, nil)
		if err := db.QueryRow("SELECT starts_at FROM slots WHERE id=$1 AND student_id=$2", seat, student.User.ID).Scan(&last); err != nil || !last.Equal(start.Add(time.Hour)) {
			t.Fatal(err, last)
		}
		call(t, "POST", path+"/cancel-session", student.Token, nil, 404, nil)
		call(t, "POST", path+"/cancel-session", teacher.Token, nil, 200, nil)
		var n int
		if err := db.QueryRow("SELECT count(*) FROM notification_events WHERE user_id=$1 AND message LIKE 'Отменена защита%Seminar%'", student.User.ID).Scan(&n); err != nil || n != 1 {
			t.Fatal(err, n)
		}
		if err := db.QueryRow("SELECT count(*) FROM sessions WHERE title='Seminar'").Scan(&n); err != nil || n != 2 {
			t.Fatal(err, n)
		}
	})

	t.Run("fixed streams share capacity and never shift", func(t *testing.T) {
		var se entity
		start := time.Now().UTC().Truncate(time.Minute).Add(time.Hour)
		input := response{"group_id": group.ID, "title": "Exam", "starts_at": start, "ends_at": start.Add(181 * time.Minute), "slot_minutes": 30, "stream_capacity": 7}
		call(t, "POST", "/sessions", teacher.Token, input, 400, nil)
		input["ends_at"] = start.Add(3 * time.Hour)
		call(t, "POST", "/sessions", teacher.Token, input, 201, &se)
		var seats, intervals int
		var first, next string
		if err := db.QueryRow(`SELECT count(*),count(DISTINCT book_at),min(id::text) FILTER(WHERE position=0),min(id::text) FILTER(WHERE position=7)
            FROM bookable_slots WHERE session_id=$1 AND book_end-book_at=interval '30 minutes'`, se.ID).Scan(&seats, &intervals, &first, &next); err != nil || seats != 42 || intervals != 6 {
			t.Fatal(err, seats, intervals)
		}
		post := func(id, action string, who account, data response, status int) {
			call(t, "POST", "/sessions/"+id+"/"+action, who.Token, data, status, nil)
		}
		post(first, "book", student, nil, 200)
		post(first, "book", otherStudent, nil, 200)
		post(next, "book", student, nil, 409)
		post(next, "move", student, response{"from": first}, 200)
		post(first, "move", student, response{"from": next}, 200)
		// Fill five more seats, then verify that the eighth student cannot spill into another interval.
		for i := 0; i < 6; i++ {
			email := fmt.Sprintf("stream%d@example.test", i)
			participant := register(email, "Участник потока")
			call(t, "POST", groupPath+"/add-student", teacher.Token, response{"email": email}, 200, nil)
			if i == 5 {
				post(first, "book", participant, nil, 409)
				post(next, "book", participant, nil, 200)
				post(first, "move", participant, response{"from": next}, 409)
				post(next, "cancel", participant, nil, 200)
			} else {
				post(first, "book", participant, nil, 200)
			}
		}
		if _, err := db.Exec("UPDATE slots SET starts_at=now()-interval '1 minute',ends_at=now()+interval '29 minutes' WHERE session_id=$1 AND position<7", se.ID); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec("UPDATE sessions SET starts_at=now()-interval '1 minute' WHERE id=$1", se.ID); err != nil {
			t.Fatal(err)
		}
		var second string
		if err := db.QueryRow("SELECT id FROM slots WHERE session_id=$1 AND position=1", se.ID).Scan(&second); err != nil {
			t.Fatal(err)
		}
		post(se.ID, "advance", teacher, response{"slot_id": second, "action": "passed"}, 200)
		if err := db.QueryRow("SELECT count(*) FROM bookable_slots WHERE session_id=$1 AND book_at>=$2", se.ID, start.Add(30*time.Minute)).Scan(&seats); err != nil || seats != 35 {
			t.Fatal(err, seats)
		}
		call(t, "GET", "/sessions", student.Token, nil, 200, nil)
	})

	t.Run("demoted teacher loses access to former groups' schedules", func(t *testing.T) {
		call(t, "POST", "/admin/role", admin.Token, response{"user_id": teacher.User.ID, "role": "student"}, 200, nil)
		var result struct{ Sessions []entity }
		call(t, "GET", "/sessions", teacher.Token, nil, 200, &result)
		if len(result.Sessions) != 0 {
			t.Fatal("former teacher can still read the group's schedule")
		}
	})

	t.Run("concurrent self demotions preserve one admin", func(t *testing.T) {
		db.SetMaxOpenConns(4)
		call(t, "POST", "/admin/role", admin.Token, response{"user_id": teacher.User.ID, "role": "admin"}, 200, nil)
		start := make(chan struct{})
		status := make(chan int, 2)
		for _, actor := range []account{admin, teacher} {
			go func() {
				payload, _ := json.Marshal(response{"user_id": actor.User.ID, "role": "student"})
				req := httptest.NewRequest("POST", "/api/admin/role", bytes.NewReader(payload))
				req.Header.Set("Authorization", "Bearer "+actor.Token)
				rec := httptest.NewRecorder()
				<-start
				handler.ServeHTTP(rec, req)
				status <- rec.Code
			}()
		}
		close(start)
		counts := map[int]int{}
		for range 2 {
			counts[<-status]++
		}
		if counts[200] != 1 || counts[400] != 1 {
			t.Fatalf("unexpected role update results: %v", counts)
		}
		var remaining int
		if err := db.QueryRow("SELECT count(*) FROM users WHERE role='admin'").Scan(&remaining); err != nil || remaining != 1 {
			t.Fatalf("remaining admins = %d, error = %v", remaining, err)
		}
	})
}
