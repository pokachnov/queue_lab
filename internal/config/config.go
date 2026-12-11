package config

import (
	"fmt"

	"github.com/go-playground/validator/v10"
	"github.com/kelseyhightower/envconfig"
)

type Config struct {
	DatabaseURL string `envconfig:"DATABASE_URL" required:"true" validate:"required"`
	JWTSecret   string `envconfig:"JWT_SECRET" required:"true" validate:"min=32"`
	Port        string `envconfig:"PORT" default:"8080" validate:"number"`
}

func Load() (Config, error) {
	var config Config
	if err := envconfig.Process("", &config); err != nil {
		return config, err
	}
	if err := validator.New().Struct(config); err != nil {
		return config, fmt.Errorf("invalid configuration: %w", err)
	}
	return config, nil
}
