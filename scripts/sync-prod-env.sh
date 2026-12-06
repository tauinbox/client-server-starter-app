#!/usr/bin/env bash
#
# Sync production credentials from CI-injected environment variables into the
# VPS env files. The source of truth for these keys is the GitHub
# secrets of the pool; this script makes the on-disk server/.env (and root .env for
# DB_PASSWORD) a DERIVED artifact, so a from-scratch VPS rebuild restores them
# instead of silently losing email / auth / DB access.
#
# Run from the deploy checkout root (where docker-compose.yml lives), with the
# managed keys exported as environment variables (the deploy workflow passes
# them via appleboy/ssh-action `envs:` from `${{ secrets.* }}`).
#
# Rules:
#   - Each key is written ONLY when its env var is non-empty; otherwise the
#     existing on-disk value is preserved. This makes the script safe to run
#     before a secret has been populated (it is a no-op for that key).
#   - Keys NOT listed here are never touched: JWT_MIN_IAT and JWT_ALGORITHM
#     (managed by rotate-keys.yml), and all non-secret config (CLIENT_URL,
#     CORS_ORIGINS, OAuth client IDs, ADMIN_EMAIL, pool/log settings, ...).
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
  echo "sync-prod-env: self-test OK"
  exit 0
fi

# Refuse before any write, so a refused deploy changes no env file.
refusal="$(alert_delivery_refusal "${ALERT_DELIVERY:-}" "${ALERT_WEBHOOK_URL:-}")"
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

echo "sync-prod-env: applied managed keys (non-empty only) to ${SERVER_ENV} and ${ROOT_ENV}"
