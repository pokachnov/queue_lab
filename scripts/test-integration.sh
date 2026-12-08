#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ -n "${QUEUELAB_TEST_DATABASE_URL:-}" ]]; then
  go test -count=1 -timeout=2m -run '^TestIntegration' -v ./internal/server
  exit
fi

password="$(openssl rand -hex 24)"
container="$(docker run --rm -d -p 127.0.0.1::5432 \
  -e POSTGRES_USER=queuelab_test -e POSTGRES_DB=queuelab_test \
  -e POSTGRES_PASSWORD="$password" postgres:18.6-bookworm)"
trap 'docker stop "$container" >/dev/null 2>&1 || true' EXIT

for ((attempt=0; attempt<60; attempt++)); do
  if docker exec "$container" pg_isready -h 127.0.0.1 -U queuelab_test -d queuelab_test >/dev/null 2>&1; then
    binding="$(docker port "$container" 5432/tcp)"
    export QUEUELAB_TEST_DATABASE_URL="postgres://queuelab_test:$password@127.0.0.1:${binding##*:}/queuelab_test?sslmode=disable"
    go test -count=1 -timeout=2m -run '^TestIntegration' -v ./internal/server
    exit
  fi
  sleep 1
done

docker logs "$container" >&2
echo 'Тестовая PostgreSQL не запустилась за 60 секунд.' >&2
exit 1
