#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -f .env ]]; then
    printf '%s\n' '.env уже существует.'
    exit 0
fi
umask 077
database_password=$(openssl rand -hex 24)
jwt_secret=$(openssl rand -hex 32)
cat > .env <<EOF
POSTGRES_DB=queuelab
POSTGRES_USER=queuelab
POSTGRES_PASSWORD=$database_password
DATABASE_URL=postgres://queuelab:$database_password@db:5432/queuelab?sslmode=disable
JWT_SECRET=$jwt_secret
PORT=8080
BIND_ADDRESS=127.0.0.1
EOF
printf '%s\n' '.env создан. Выполните make up, затем make admin.'
