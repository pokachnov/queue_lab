package server

import (
	"context"
	"database/sql"
	"net/http"
	"os"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"go.uber.org/zap"
)

type server struct {
	db     *sql.DB
	jwtKey []byte

	logger *zap.Logger
}
type claims struct {
	UserID string `json:"user_id"`
	Role   string `json:"role"`
	Name   string `json:"name"`
	jwt.RegisteredClaims
}
type response map[string]any

// Run starts QueueLab or executes its administrator command.
func Run() {
	logger, err := newLogger()
	if err != nil {
		panic(err)
	}
	defer logger.Sync()
	config, err := loadConfiguration()
	if err != nil {
		logger.Fatal("configuration", zap.Error(err))
	}
	pool, err := pgxpool.New(context.Background(), config.DatabaseURL)
	if err != nil {
		logger.Fatal("database pool", zap.Error(err))
	}
	defer pool.Close()
	db := sql.OpenDB(stdlib.GetPoolConnector(pool))
	defer db.Close()
	for i := 0; i < 30; i++ {
		if err = db.Ping(); err == nil {
			break
		}
		time.Sleep(time.Second)
	}
	if err != nil {
		logger.Fatal("database unavailable", zap.Error(err))
	}
	if err = runMigrations(db); err != nil {
		logger.Fatal("database migrations", zap.Error(err))
	}
	if len(os.Args) > 1 && os.Args[1] == "admin" {
		if err := createAdmin(db); err != nil {
			logger.Fatal("create administrator", zap.Error(err))
		}
		return
	}
	s := &server{db: db, jwtKey: []byte(os.Getenv("JWT_SECRET")), logger: logger}
	go s.cleanExpiredData()
	go s.superviseTelegram()
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}
	logger.Info("server started", zap.String("port", port))
	httpServer := &http.Server{
		Addr:              ":" + port,
		Handler:           s.routes(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	logger.Fatal("server stopped", zap.Error(httpServer.ListenAndServe()))
}
