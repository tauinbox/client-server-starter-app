#!/usr/bin/env bash
#
# Starts the grafana service of docker-compose.yml with the provisioning of the
# repository once for each alert delivery mode of a pool (ALERT_DELIVERY), and
# checks that Grafana answers /api/health and provisioned the contact point
# with the receiver of that mode. Grafana stops at startup on a provisioning
# file that it refuses, and without this check the first host deploy finds it.
#
# For each mode, scripts/sync-prod-env.sh writes the root env file as a deploy
# does, and compose reads it, so the check covers the chain from the variable
# of the pool to the receiver of Grafana. The service runs in its own compose
# project with no published port, so a local stack is not touched.
#
# Usage: bash scripts/check-grafana-boot.sh   (needs Docker)
#
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

PROJECT=nexus-grafana-boot-check
WEBHOOK=https://alerts.example.test/hook
STALE=https://stale.example.test/hook
TIMEOUT="${GRAFANA_BOOT_TIMEOUT:-120}"

work="$(mktemp -d)"
: > "$work/root.env"
: > "$work/server.env"
# Compose reads this path from the YAML text, where Git Bash on Windows does
# not convert it; the Linux runner has no cygpath and needs no change.
server_env="$work/server.env"
if command -v cygpath > /dev/null; then server_env="$(cygpath -m "$server_env")"; fi
# Compose requires the external volume and network of a cell, and the env
# file of the server, even for a service that does not use them. Here they
# belong to the check project, so the check never names the database volume
# of a cell and needs no gitignored server/.env (CI has none).
cat > "$work/override.yml" <<EOF
services:
  server:
    env_file: !override
      - $server_env
volumes:
  postgres_data_18:
    external: false
    name: ${PROJECT}_postgres_data_18
networks:
  proxy:
    external: false
    name: ${PROJECT}_proxy
EOF
# The services that grafana does not start leave their variables unset.
compose() {
  docker compose -p "$PROJECT" -f docker-compose.yml -f "$work/override.yml" \
    --env-file "$work/root.env" "$@" 2> "$work/compose.err"
}
NAME="${PROJECT}-grafana"
cleanup() {
  docker container rm -f -v "$NAME" > /dev/null 2>&1 || true
  compose down -v -t 5 > /dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT

# boot MODE WANT_URL - start grafana with the env file of MODE, check it.
boot() {
  local mode="$1" want="$2" name="$NAME" waited=0 health="" points
  : > "$work/server.env"
  # A pool that leaves the webhook mode keeps no URL of the earlier secret.
  printf 'ALERT_WEBHOOK_URL=%s\n' "$STALE" > "$work/root.env"
  local url="$WEBHOOK"
  [ "$mode" = none ] && url=""
  ALERT_DELIVERY="$mode" ALERT_WEBHOOK_URL="$url" \
    CLIENT_URL=https://app.example.test DB_NAME=nexus DB_USER=nexus \
    SERVER_ENV="$work/server.env" ROOT_ENV="$work/root.env" \
    bash scripts/sync-prod-env.sh > /dev/null

  if ! compose run -d --no-deps --name "$name" grafana > /dev/null; then
    echo "check-grafana-boot: FAILED, mode $mode: compose did not start grafana" >&2
    grep -v 'variable is not set' "$work/compose.err" >&2 || true
    return 1
  fi
  while [ -z "$health" ]; do
    if [ "$(docker inspect -f '{{.State.Running}}' "$name" 2>/dev/null)" != true ]; then
      echo "check-grafana-boot: FAILED, mode $mode: Grafana stopped during startup" >&2
      docker logs "$name" 2>&1 | grep -E 'level=(error|crit)' | tail -n 5 >&2 || true
      return 1
    fi
    if [ "$waited" -ge "$TIMEOUT" ]; then
      echo "check-grafana-boot: FAILED, mode $mode: no /api/health answer in ${TIMEOUT}s" >&2
      docker logs --tail 30 "$name" >&2 || true
      return 1
    fi
    sleep 2
    waited=$((waited + 2))
    health="$(docker exec "$name" wget -qO- http://localhost:3000/api/health 2>/dev/null | grep '"database": *"ok"' || true)"
  done

  # GRAFANA_ADMIN_PASSWORD is not in the env file: the compose default applies.
  points="$(docker exec "$name" wget -qO- \
    --header "Authorization: Basic $(printf 'admin:admin' | base64)" \
    http://localhost:3000/api/v1/provisioning/contact-points)"
  if ! grep -qF "\"url\":\"$want\"" <<< "$points"; then
    echo "check-grafana-boot: FAILED, mode $mode: the contact point is not $want: $points" >&2
    return 1
  fi
  docker container rm -f -v "$name" > /dev/null
  compose down -v -t 5 > /dev/null
  echo "check-grafana-boot: mode ${mode}: healthy after ${waited}s, receiver $want"
}

# The receiver of a pool with no delivery is the default of docker-compose.yml.
if ! compose config grafana > "$work/config.yml"; then
  echo "check-grafana-boot: FAILED, docker compose config:" >&2
  grep -v 'variable is not set' "$work/compose.err" >&2 || true
  exit 1
fi
placeholder="$(sed -n 's/^ *ALERT_WEBHOOK_URL: *//p' "$work/config.yml")"
if [ -z "$placeholder" ] || [ "$placeholder" = "$STALE" ]; then
  echo "check-grafana-boot: FAILED, no default ALERT_WEBHOOK_URL in docker-compose.yml" >&2
  exit 1
fi

boot webhook "$WEBHOOK"
boot none "$placeholder"
echo "check-grafana-boot: OK"
