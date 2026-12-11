package postgres

import (
	"context"
	"database/sql"

	"queuelab/internal/entity"
)

func CreateUser(ctx context.Context, db *sql.DB, user *entity.User, passwordHash []byte) error {
	return db.QueryRowContext(ctx, `
 INSERT INTO users(name, email, password_hash)
 VALUES ($1, $2, $3)
 RETURNING id, name, role`, user.Name, user.Email, string(passwordHash)).Scan(&user.ID, &user.Name, &user.Role)
}

func UserCredentials(ctx context.Context, db *sql.DB, email string) (entity.User, string, error) {
	user := entity.User{Email: email}
	var hash string
	err := db.QueryRowContext(ctx, `
 SELECT id, name, role, password_hash
 FROM users WHERE email = $1`, email).Scan(&user.ID, &user.Name, &user.Role, &hash)
	return user, hash, err
}
