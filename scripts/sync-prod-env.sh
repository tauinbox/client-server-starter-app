#!/usr/bin/env bash
#
# Writes the two env files of a pool on its host (server/.env and the root
# .env) from the deploy, so a host rebuilt from nothing needs the repository,
# the GitHub environment of the pool and a backup only:
#   - the secrets of the pool (`${{ secrets.* }}`);
#   - the config of the pool that is not a secret, the variables of its
#     environment (`${{ vars.* }}`): CLIENT_URL, DB_NAME, DB_USER, ADMIN_EMAIL
#     and the OAuth client IDs;
#   - the production config of every pool, the constants below;
#   - the image names, from the owner of the images.
#
# Run from the deploy checkout root (where docker-compose.yml lives), with the
# managed keys exported as environment variables (the deploy workflow passes
# them via appleboy/ssh-action `envs:`).
#
# Rules:
#   - A secret is written ONLY when its env var is non-empty; otherwise the
#     existing on-disk value is preserved. This makes the script safe to run
#     before a secret has been populated (it is a no-op for that key).
#   - An optional variable of the pool that is empty removes its key, so the
#     file holds what the environment holds. An empty required variable stops
#     the script before any write.
#   - The keys of DEFAULT_KEYS are removed: the server default or
#     docker-compose.yml gives their value.
#   - Other keys are never touched: JWT_MIN_IAT (managed by rotate-keys.yml),
#     the SETTINGS_* keys of a cell, CORS_ORIGINS and PROXY_SUBNET.
#   - DB_PASSWORD must equal the password the postgres data volume was
#     initialized with — rotating it requires changing it inside postgres too,
#     not just here. It is mirrored into root .env for the `db` service.
#
set -euo pipefail

SERVER_ENV="${SERVER_ENV:-server/.env}"
ROOT_ENV="${ROOT_ENV:-.env}"

# set_env_value
# shellcheck source=lib/env-file.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib/env-file.sh"

# upsert KEY VALUE FILE — replace or append `KEY=VALUE`; no-op when VALUE empty.
# Compose interpolates both files (`env_file:` and the project `.env`), so a
# `$` in a secret starts a variable reference and the value is cut there.
# `$$` is the escape that compose reads back as one `$`.
upsert() {
  local key="$1" val="$2" file="$3"
  [ -z "$val" ] && return 0
  set_env_value "$key" "${val//\$/\$\$}" "$file"
}

# drop KEY FILE — remove every `KEY=` line; no-op when the file or key is absent.
drop() {
  local key="$1" file="$2"
  [ -f "$file" ] || return 0
  local tmp="${file}.tmp.$$"
  grep -v "^${key}=" "$file" > "$tmp" 2>/dev/null || true
  mv "$tmp" "$file"
}

# put KEY VALUE FILE — upsert KEY, or remove it when VALUE is empty.
put() {
  local key="$1" val="$2" file="$3"
  if [ -z "$val" ]; then
    drop "$key" "$file"
  else
    upsert "$key" "$val" "$file"
  fi
}

# The variables of the pool that each deploy needs.
REQUIRED_POOL_KEYS=(CLIENT_URL DB_NAME DB_USER)

# The keys whose value the server default or docker-compose.yml gives: the
# deploy removes them, so a host keeps no hand-written copy of a default.
DEFAULT_KEYS=(APPLICATION_PORT ENVIRONMENT DB_HOST DB_PORT DB_SCHEMA DB_LOGGER
  DB_POOL_MAX DB_POOL_IDLE_TIMEOUT DB_POOL_CONNECTION_TIMEOUT AUDIT_LOG_RETENTION_DAYS)

# pool_config_refusal — the reason to refuse the config of the pool, or nothing.
pool_config_refusal() {
  local key
  for key in "${REQUIRED_POOL_KEYS[@]}"; do
    if [ -z "${!key:-}" ]; then
      printf '%s is empty - set the variable %s of the environment of the pool' "$key" "$key"
      return 0
    fi
  done
}

# domain_of ADDRESS — the domain of `user@domain` or `Name <user@domain>`.
domain_of() {
  local domain="${1##*@}"
  printf '%s' "${domain%>}"
}

# url_host URL — the host of `scheme://[user@]host[:port][/path]`.
url_host() {
  local rest="${1#*://}"
  rest="${rest%%[/?#]*}"
  rest="${rest##*@}"
  case "$rest" in
    \[*) rest="${rest%%]*}]" ;;
    *) rest="${rest%%:*}" ;;
  esac
  printf '%s' "$rest"
}

# alert_url_refusal URL — the reason to refuse an alert receiver, or nothing.
# Grafana is on no network of another project, so a bare container name (no
# dot, such as `n8n`) resolves nowhere, and every alert would be lost.
alert_url_refusal() {
  local host
  host="$(url_host "$1")"
  case "$host" in
    *.* | \[*) ;;
    *) printf 'the host %s of ALERT_WEBHOOK_URL is a container name; Grafana reaches only a public address' "${host:-(empty)}" ;;
  esac
}

# alert_delivery_refusal MODE URL — the reason to refuse the alert delivery of
# the pool, or nothing. MODE is the pool variable ALERT_DELIVERY: `webhook`
# (also when it is empty) posts to URL; `none` delivers no alert, and Grafana
# keeps the placeholder receiver of docker-compose.yml.
alert_delivery_refusal() {
  local mode="$1" url="$2"
  case "$mode" in
    '' | webhook)
      if [ -z "$url" ]; then
        printf 'ALERT_WEBHOOK_URL is empty - set the secret of the pool, or set the variable ALERT_DELIVERY of the pool to none'
      else
        alert_url_refusal "$url"
      fi
      ;;
    none) ;;
    *) printf 'ALERT_DELIVERY is "%s" - use webhook or none' "$mode" ;;
  esac
}

if [ "${1:-}" = "--self-test" ]; then
  for url in 'https://example.test/n8n/webhook/x' 'http://user@hooks.example.test:8080/x?y' 'http://10.0.0.5/x' 'http://[fd00::1]:9/x'; do
    if [ -n "$(alert_url_refusal "$url")" ]; then
      echo "sync-prod-env: self-test FAILED, refused $url" >&2
      exit 1
    fi
  done
  for url in 'http://n8n:5678/webhook/x' 'http://n8n/webhook' 'http://grafana'; do
    if [ -z "$(alert_url_refusal "$url")" ]; then
      echo "sync-prod-env: self-test FAILED, accepted $url" >&2
      exit 1
    fi
  done
  for pair in 'webhook|https://example.test/x' '|https://example.test/x' 'none|' 'none|http://n8n:5678/x'; do
    if [ -n "$(alert_delivery_refusal "${pair%%|*}" "${pair#*|}")" ]; then
      echo "sync-prod-env: self-test FAILED, refused the delivery $pair" >&2
      exit 1
    fi
  done
  for pair in 'webhook|' '|' 'webhook|http://n8n:5678/x' 'telegram|https://example.test/x' 'None|'; do
    if [ -z "$(alert_delivery_refusal "${pair%%|*}" "${pair#*|}")" ]; then
      echo "sync-prod-env: self-test FAILED, accepted the delivery $pair" >&2
      exit 1
    fi
  done
  dir="$(mktemp -d)"
  trap 'rm -rf "$dir"' EXIT
  upsert KEY 'old' "$dir/env"
  upsert KEY 'a$b$$c' "$dir/env"
  upsert EMPTY '' "$dir/env"
  upsert GONE 'x' "$dir/env"
  drop GONE "$dir/env"
  drop GONE "$dir/missing"
  expected='KEY=a$$b$$$$c'
  if [ "$(cat "$dir/env")" != "$expected" ]; then
    echo "sync-prod-env: self-test FAILED, got: $(cat "$dir/env")" >&2
    exit 1
  fi
  if [ "$(domain_of 'Nexus <noreply@notify.example.test>')" != notify.example.test ] \
    || [ "$(domain_of noreply@notify.example.test)" != notify.example.test ]; then
    echo "sync-prod-env: self-test FAILED, domain_of" >&2
    exit 1
  fi

  # A full run, as a deploy runs it, on env files of a host that a person
  # filled by hand.
  printf '%s\n' APPLICATION_PORT=3000 DB_HOST=db ADMIN_EMAIL=old@example.test \
    JWT_MIN_IAT=5 CORS_ORIGINS= DB_NAME=stale > "$dir/server.env"
  printf '%s\n' PROXY_SUBNET=10.0.0.0/24 > "$dir/root.env"
  cp "$dir/server.env" "$dir/server.before"
  run_sync() {
    env -i PATH="$PATH" SERVER_ENV="$dir/server.env" ROOT_ENV="$dir/root.env" \
      ALERT_DELIVERY=none CLIENT_URL=https://app.example.test DB_NAME=nexus DB_USER=nexus \
      OWNER=acme JWT_PRIVATE_KEY=key "$@" bash "${BASH_SOURCE[0]}" > /dev/null 2>&1
  }
  for key in CLIENT_URL DB_NAME DB_USER; do
    if run_sync "$key=" || ! cmp -s "$dir/server.env" "$dir/server.before" || [ "$(cat "$dir/root.env")" != PROXY_SUBNET=10.0.0.0/24 ]; then
      echo "sync-prod-env: self-test FAILED, an empty $key did not stop the run before any write" >&2
      exit 1
    fi
  done
  if ! run_sync VK_CLIENT_ID=vk-app; then
    echo "sync-prod-env: self-test FAILED, the full run refused" >&2
    exit 1
  fi
  expected_server='CLIENT_URL=https://app.example.test
CORS_ORIGINS=
DB_LOGGING=["warn","error","slow"]
DB_NAME=nexus
DB_SLOW_QUERY_THRESHOLD=200
DB_USER=nexus
JWT_ALGORITHM=RS256
JWT_EXPIRATION=3600
JWT_MIN_IAT=5
JWT_PRIVATE_KEY=key
JWT_REFRESH_EXPIRATION=604800
REQUEST_LOG_LEVEL=warn
VK_CLIENT_ID=vk-app'
  expected_root='CLIENT_IMAGE=ghcr.io/acme/nexus-client:latest
DB_NAME=nexus
DB_USER=nexus
PROXY_SUBNET=10.0.0.0/24
SERVER_IMAGE=ghcr.io/acme/nexus-server:latest'
  if [ "$(LC_ALL=C sort "$dir/server.env")" != "$expected_server" ] \
    || [ "$(LC_ALL=C sort "$dir/root.env")" != "$expected_root" ]; then
    echo "sync-prod-env: self-test FAILED, the full run wrote:" >&2
    LC_ALL=C sort "$dir/server.env" "$dir/root.env" >&2
    exit 1
  fi
  echo "sync-prod-env: self-test OK"
  exit 0
fi

# Refuse before any write, so a refused deploy changes no env file.
refusal="$(alert_delivery_refusal "${ALERT_DELIVERY:-}" "${ALERT_WEBHOOK_URL:-}")"
[ -n "$refusal" ] || refusal="$(pool_config_refusal)"
if [ -n "$refusal" ]; then
  echo "sync-prod-env: ERROR: $refusal" >&2
  exit 1
fi

# --- managed secret keys (server/.env) ---
upsert JWT_PRIVATE_KEY        "${JWT_PRIVATE_KEY:-}"        "$SERVER_ENV"
upsert JWT_PUBLIC_KEY         "${JWT_PUBLIC_KEY:-}"         "$SERVER_ENV"
upsert DB_PASSWORD            "${DB_PASSWORD:-}"            "$SERVER_ENV"
# The passwords of the login roles of the server. The boot steps set them on
# each start, so a change of the secret takes effect on the next deploy.
upsert DB_REGIONAL_PASSWORD   "${DB_REGIONAL_PASSWORD:-}"   "$SERVER_ENV"
upsert DB_SETTINGS_PASSWORD   "${DB_SETTINGS_PASSWORD:-}"   "$SERVER_ENV"
upsert GOOGLE_CLIENT_SECRET   "${GOOGLE_CLIENT_SECRET:-}"   "$SERVER_ENV"
upsert FACEBOOK_CLIENT_SECRET "${FACEBOOK_CLIENT_SECRET:-}" "$SERVER_ENV"
upsert VK_CLIENT_SECRET       "${VK_CLIENT_SECRET:-}"       "$SERVER_ENV"
upsert ADMIN_PASSWORD         "${ADMIN_PASSWORD:-}"         "$SERVER_ENV"
upsert MFA_ENCRYPTION_KEY     "${MFA_ENCRYPTION_KEY:-}"     "$SERVER_ENV"
# Not a credential, but managed here because this script is the only
# channel that survives a from-scratch rebuild of the host.
upsert MFA_REQUIRED_FOR_ADMINS "${MFA_REQUIRED_FOR_ADMINS:-}"  "$SERVER_ENV"
upsert SMTP_FROM              "${SMTP_FROM:-}"              "$SERVER_ENV"
upsert SMTP_DKIM_SELECTOR     "${SMTP_DKIM_SELECTOR:-}"     "$SERVER_ENV"
upsert SMTP_DKIM_PRIVATE_KEY  "${SMTP_DKIM_PRIVATE_KEY:-}"  "$SERVER_ENV"
# docker-compose.yml points the server at the `mail` relay of the cell, so a
# login of an older external provider is dead data on the host: remove it.
for key in SMTP_HOST SMTP_PORT SMTP_USER SMTP_PASS; do
  drop "$key" "$SERVER_ENV"
done
upsert TURNSTILE_SITE_KEY     "${TURNSTILE_SITE_KEY:-}"     "$SERVER_ENV"
upsert TURNSTILE_SECRET_KEY   "${TURNSTILE_SECRET_KEY:-}"   "$SERVER_ENV"
upsert PADDLE_API_KEY         "${PADDLE_API_KEY:-}"         "$SERVER_ENV"
upsert PADDLE_WEBHOOK_SECRET  "${PADDLE_WEBHOOK_SECRET:-}"  "$SERVER_ENV"
upsert PADDLE_CLIENT_TOKEN    "${PADDLE_CLIENT_TOKEN:-}"    "$SERVER_ENV"
upsert YOOKASSA_SHOP_ID       "${YOOKASSA_SHOP_ID:-}"       "$SERVER_ENV"
upsert YOOKASSA_SECRET_KEY    "${YOOKASSA_SECRET_KEY:-}"    "$SERVER_ENV"

# --- the config of the pool: the variables of its environment ---
upsert CLIENT_URL             "$CLIENT_URL"                 "$SERVER_ENV"
put    ADMIN_EMAIL            "${ADMIN_EMAIL:-}"            "$SERVER_ENV"
put    GOOGLE_CLIENT_ID       "${GOOGLE_CLIENT_ID:-}"       "$SERVER_ENV"
put    FACEBOOK_CLIENT_ID     "${FACEBOOK_CLIENT_ID:-}"     "$SERVER_ENV"
put    VK_CLIENT_ID           "${VK_CLIENT_ID:-}"           "$SERVER_ENV"
# The server and the `db` service read the database of the pool.
for file in "$SERVER_ENV" "$ROOT_ENV"; do
  upsert DB_NAME              "$DB_NAME"                    "$file"
  upsert DB_USER              "$DB_USER"                    "$file"
done

# --- the production config of every pool ---
upsert REQUEST_LOG_LEVEL      warn                          "$SERVER_ENV"
upsert DB_LOGGING             '["warn","error","slow"]'     "$SERVER_ENV"
upsert DB_SLOW_QUERY_THRESHOLD 200                          "$SERVER_ENV"
upsert JWT_ALGORITHM          RS256                         "$SERVER_ENV"
upsert JWT_EXPIRATION         3600                          "$SERVER_ENV"
upsert JWT_REFRESH_EXPIRATION 604800                        "$SERVER_ENV"
for key in "${DEFAULT_KEYS[@]}"; do
  drop "$key" "$SERVER_ENV"
done

# The images of the owner; a deploy pulls :latest after it tags the build.
if [ -n "${OWNER:-}" ]; then
  upsert SERVER_IMAGE         "ghcr.io/${OWNER}/nexus-server:latest" "$ROOT_ENV"
  upsert CLIENT_IMAGE         "ghcr.io/${OWNER}/nexus-client:latest" "$ROOT_ENV"
fi

# DB_PASSWORD also feeds the postgres `db` service via root .env — keep in sync.
upsert DB_PASSWORD            "${DB_PASSWORD:-}"            "$ROOT_ENV"

# Grafana reads the alert webhook from the compose environment, so it belongs in
# root .env rather than server/.env. Persisting it there (instead of relying on
# the workflow's exported variable) means a manual `scripts/pool.sh up` on the
# host keeps the real contact point instead of the unroutable compose default.
# A pool with no receiver keeps that default: Grafana starts and evaluates the
# rules, and no alert leaves the host.
if [ "${ALERT_DELIVERY:-}" = none ]; then
  drop ALERT_WEBHOOK_URL "$ROOT_ENV"
  echo "sync-prod-env: WARNING: ALERT_DELIVERY=none - Grafana delivers no alert of this pool"
else
  upsert ALERT_WEBHOOK_URL    "${ALERT_WEBHOOK_URL:-}"      "$ROOT_ENV"
fi

# The server nodes of the pool (serverNodes of .github/deploy-pools.json).
# Compose reads it from root .env for the replicas of `server`, so a rollback,
# a key rotation or a manual `scripts/pool.sh` run keeps the node count.
upsert SERVER_NODES           "${SERVER_NODES:-}"           "$ROOT_ENV"

# The `mail` relay accepts only this sender domain, and compose reads it from
# root .env. It follows SMTP_FROM, from the secret or from server/.env.
mail_from="${SMTP_FROM:-$(grep '^SMTP_FROM=' "$SERVER_ENV" 2>/dev/null | tail -n 1 | cut -d= -f2- || true)}"
if [ -n "$mail_from" ]; then
  upsert MAIL_DOMAIN "$(domain_of "$mail_from")" "$ROOT_ENV"
fi

[ -f "$SERVER_ENV" ] && chmod 600 "$SERVER_ENV"
[ -f "$ROOT_ENV" ]   && chmod 600 "$ROOT_ENV"

echo "sync-prod-env: applied the secrets and the config of the pool to ${SERVER_ENV} and ${ROOT_ENV}"
