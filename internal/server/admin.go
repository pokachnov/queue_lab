package server

import (
	"bufio"
	"database/sql"
	"fmt"
	"os"
	"strings"

	"golang.org/x/crypto/bcrypt"
	"golang.org/x/term"
)

// createAdmin runs only from the container console, with a hidden password prompt.
func createAdmin(db *sql.DB) error {
	reader := bufio.NewReader(os.Stdin)
	fmt.Print("Имя: ")
	name, err := reader.ReadString('\n')
	if err != nil {
		return err
	}
	fmt.Print("Email: ")
	email, err := reader.ReadString('\n')
	if err != nil {
		return err
	}
	fmt.Print("Пароль (12–72 байта): ")
	password, err := term.ReadPassword(int(os.Stdin.Fd()))
	fmt.Println()
	if err != nil {
		return err
	}
	fmt.Print("Повторите пароль: ")
	confirmation, err := term.ReadPassword(int(os.Stdin.Fd()))
	fmt.Println()
	if err != nil {
		return err
	}
	name = strings.TrimSpace(name)
	email = strings.ToLower(strings.TrimSpace(email))
	if string(password) != string(confirmation) {
		return fmt.Errorf("пароли не совпадают")
	}
	if !validName(name) || !emailRE.MatchString(email) || len(password) < 12 || len(password) > 72 || !strong(string(password)) {
		return fmt.Errorf("проверьте имя, email и стойкость пароля")
	}
	hash, err := bcrypt.GenerateFromPassword(password, bcrypt.DefaultCost)
	if err != nil {
		return err
	}
	_, err = db.Exec(`INSERT INTO users(name,email,password_hash,role) VALUES($1,$2,$3,'admin')`, name, email, string(hash))
	if err != nil {
		return fmt.Errorf("создание администратора: %w", err)
	}
	fmt.Println("Администратор создан. Войдите на сайте с указанными данными.")
	return nil
}
