#!/usr/bin/env bash
#
# Writes the env files of the CI pool (deploy/ci/compose.yml) with throwaway
# values into OUT_DIR, never into the checkout, so a run in a development
# checkout keeps its own .env and server/.env:
#
#   shell.env   the compose settings of each step: `set -a; . shell.env`
#   pool.env    the interpolation values of the compose file
#   server.env  the env file of the server nodes
#   test.env    the environment of the test process on the runner, which
#               reaches the pool through the loopback ports of compose.yml
#
#   deploy/ci/write-env.sh <OUT_DIR>
#
set -euo pipefail

[ $# -eq 1 ] || {
  echo "usage: $0 <out dir>" >&2
  exit 2
}
out="$1"
mkdir -p "$out"
# Git Bash on Windows: a path that both bash and Docker read.
if command -v cygpath > /dev/null; then out=$(cygpath -m "$out"); fi

db_name=nexus
db_user=nexus_admin
db_password=ci-pool-admin-not-a-real-secret

printf '%s\n' \
  'COMPOSE_PROJECT_NAME=nexus-pool-ci' \
  'COMPOSE_PATH_SEPARATOR=:' \
  'COMPOSE_FILE=docker-compose.yml:deploy/ci/compose.yml' \
  "COMPOSE_ENV_FILES='$out/pool.env'" \
  "POOL_SERVER_ENV='$out/server.env'" >"$out/shell.env"

printf '%s\n' \
  "DB_NAME=$db_name" \
  "DB_USER=$db_user" \
  "DB_PASSWORD=$db_password" \
  'SERVER_IMAGE=nexus-server:ci' \
  'SERVER_NODES=2' \
  'CAPTCHA_PROVIDER=' \
  'MAIL_DOMAIN=example.com' >"$out/pool.env"

# The nodes and the test process must agree on these. The algorithm is named:
# a development server/.env beside the test can hold RS256.
server_env=(
  "DB_NAME=$db_name"
  "DB_USER=$db_user"
  "DB_PASSWORD=$db_password"
  'DB_SCHEMA=public'
  'DB_REGIONAL_PASSWORD=ci-pool-regional-not-a-real-secret'
  'DB_SETTINGS_PASSWORD=ci-pool-settings-not-a-real-secret'
  'JWT_ALGORITHM=HS256'
  'JWT_SECRET=ci-pool-jwt-only-not-a-real-secret-value'
  'JWT_EXPIRATION=3600'
  'JWT_REFRESH_EXPIRATION=604800'
  'CLIENT_URL=http://localhost:4200'
)

printf '%s\n' 'DB_PORT=5432' "${server_env[@]}" >"$out/server.env"

printf '%s\n' \
  'DB_HOST=127.0.0.1' \
  'DB_PORT=15432' \
  "${server_env[@]}" \
  'DATA_REGION=intl' \
  'REDIS_URL=redis://127.0.0.1:16379' \
  'POOL_REDIS_URL=redis://127.0.0.1:16379/0' \
  'POOL_BALANCER_URL=http://127.0.0.1:18080' \
  'POOL_LOKI_URL=http://127.0.0.1:13100' >"$out/test.env"
