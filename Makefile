SHELL := /bin/bash
.DEFAULT_GOAL := help
COMPOSE := docker compose
.PHONY: init prod-up prod-down backup

init:
	@bash scripts/init.sh
prod-up:
	$(COMPOSE) -f docker-compose.yml -f compose.production.yml up -d --build
prod-down:
	$(COMPOSE) -f docker-compose.yml -f compose.production.yml down
backup:
	@set -eu; umask 077; mkdir -p out/backups; \
	tmp=$$(mktemp out/backups/.dump.XXXXXXXX); trap 'rm -f "$$tmp"' EXIT; \
	$(COMPOSE) exec -T db sh -c 'pg_dump -U "$$POSTGRES_USER" "$$POSTGRES_DB"' > "$$tmp"; \
	mv "$$tmp" "out/backups/queuelab-$$(date +%Y%m%d-%H%M%S)-$${tmp##*.}.sql"

.PHONY: help up down build logs log-file ps env-up env-down env-port-forwarder env-port-forwarder-down migrate-up migrate-down migrate-create admin reset check
help:
	@printf '%s\n' 'make up — сборка и запуск приложения, PostgreSQL и socat' 'make down — остановка' 'make logs — логи контейнеров в консоли' 'make log-file — читать out/logs/queuelab.log' 'make ps — состояние' 'make migrate-up — применить миграции' 'make migrate-down — откатить одну миграцию' 'make migrate-create seq=name — создать миграцию' 'make admin — создать администратора' 'make reset — удалить данные QueueLab и запустить заново' 'make check — проверить Go и собрать React'
up:
	@mkdir -p out/logs
	$(COMPOSE) up -d --build
down:
	$(COMPOSE) down
build:
	$(COMPOSE) build
logs:
	$(COMPOSE) logs -f --tail=100
log-file:
	@mkdir -p out/logs
	tail -F out/logs/queuelab.log
ps:
	$(COMPOSE) ps
env-up:
	$(COMPOSE) up -d db
env-down: down
env-port-forwarder:
	$(COMPOSE) up -d port-forwarder
env-port-forwarder-down:
	$(COMPOSE) stop port-forwarder
migrate-up:
	$(COMPOSE) run --rm migrate up
migrate-down:
	$(COMPOSE) stop app
	$(COMPOSE) run --rm migrate down 1
migrate-create:
	@test -n "$(seq)" || (echo 'Укажите seq=name'; exit 1)
	$(COMPOSE) run --rm migrate create -ext sql -dir /migrations -seq "$(seq)"
admin:
	$(COMPOSE) exec app ./queuelab admin
reset:
	@read -r -p 'Удалить все данные QueueLab? Введите DELETE: ' answer; test "$$answer" = DELETE
	$(COMPOSE) down --volumes
	$(MAKE) up
check:
	go test ./...
	cd web && npm ci && npm run build

.PHONY: test test-unit test-integration test-browser test-browser-install
test: test-unit test-integration test-browser
test-unit:
	go test -count=1 -short ./...
test-integration:
	bash scripts/test-integration.sh
test-browser-install:
	cd web && npm ci && npx --no-install playwright-core install chromium --only-shell
test-browser:
	cd web && npm run test:browser
