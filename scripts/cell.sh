#!/usr/bin/env bash
#
# Run, back up and restore one data-region cell (docs/design/architecture.md 12.6a).
#
#   scripts/cell.sh compose <region> <docker compose args...>
#   scripts/cell.sh backup  <region> [--stop-writers]
#   scripts/cell.sh restore <region> <backup dir>
#   scripts/cell.sh scheduled-backup <region>
#   scripts/cell.sh backup-schedule  <region>
#   scripts/cell.sh env     <region>
#   scripts/cell.sh orphan-resources <region> <declared resource names>
#   scripts/cell.sh --self-test
#
# env prints shell lines that make a plain `docker compose` use the cell and
# name its two env files (ROOT_ENV, SERVER_ENV). The deploy workflows evaluate
# them, so a deploy writes the secrets where the containers of the cell read.
#
# The intl cell uses the root .env and server/.env, as before cells existed.
# Another cell uses cells/<region>/.env and cells/<region>/server/.env (both
# gitignored); its .env must say CELL=<region>. docker-compose.yml derives the
# project, the volume, the proxy network and the aliases from CELL, so a cell
# env file without the right CELL would compose the intl cell. This script
# refuses that before docker sees the file.
#
# backup writes <BACKUP_ROOT>/<project>-<UTC time>/ (default BACKUP_ROOT:
# $HOME/nexus-backups) with db.dump (pg_dump custom format), counts.txt (exact
# row count of each table), manifest and SHA256SUMS. Redis has
# no volume and holds no state to keep. Prometheus and Grafana data are not
# kept: the repository provisions the dashboards and alerts, and the metrics
# history starts again.
#
# scheduled-backup is the daily job. It writes a backup into
# <BACKUP_ROOT>/scheduled under a lock, keeps the newest BACKUP_KEEP (default
# 7) backups of the cell there, and removes the .partial directories of failed
# runs. A manual backup outside that directory is never removed. When a step
# fails, it posts one firing alert to ALERT_WEBHOOK_URL of the cell, in the
# payload shape of a Grafana webhook, and exits non-zero. A store outside the
# host pulls the directories with their SHA256SUMS.
#
# backup-schedule writes the crontab line of scheduled-backup for the cell and
# keeps every other line. Each deploy runs it, so a new host gets the job with
# its first deploy.
#
# restore works only on a host where the cell does not exist yet: it refuses
# when the database volume or a container of the cell is present. It starts
# only the db, restores the dump and compares the row
# counts. Then it ends every session and every pending reset or email-change
# link of the dump, and sets JWT_MIN_IAT in the server env file of the cell to
# the restore time: a session revoked after the backup is a deleted row, and
# the dump would bring it back. It does not start the application: start it
# after the counts match.
#
# orphan-resources is the last step of a deploy, on the home pool: it runs
# scripts/orphan-resources.sql with psql in the db container, so no second Node
# runtime starts beside the server. The names are the comma-separated
# RESOURCE_NAMES of the deployed build; psql sends them as one parameter.
#
set -euo pipefail

log() { printf '\n==> %s\n' "$*"; }
die() {
  printf '\nERROR: %s\n' "$*" >&2
  exit 1
}

# env_value, set_env_value
# shellcheck source=lib/env-file.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib/env-file.sh"

# check_cell REGION ROOT - refuse an env layout that would compose the wrong
# cell. Prints nothing on success.
check_cell() {
  local region="$1" root="$2"
  [[ "$region" =~ ^[a-z]+$ ]] || die "region '$region' is not a region name"
  if [ "$region" = intl ]; then
    [ -z "$(env_value CELL "$root/.env")" ] \
      || die "$root/.env sets CELL; the intl cell runs with CELL unset"
    [ -z "$(env_value COMPOSE_PROJECT_NAME "$root/.env")" ] \
      || die "$root/.env sets COMPOSE_PROJECT_NAME; docker-compose.yml names the project"
    return 0
  fi
  local env_file="$root/cells/$region/.env"
  [ -f "$env_file" ] || die "$env_file not found"
  [ -f "$root/cells/$region/server/.env" ] || die "$root/cells/$region/server/.env not found"
  [ "$(env_value CELL "$env_file")" = "$region" ] \
    || die "$env_file must set CELL=$region"
  [ -z "$(env_value COMPOSE_PROJECT_NAME "$env_file")" ] \
    || die "$env_file sets COMPOSE_PROJECT_NAME; docker-compose.yml names the project"
  local port
  port="$(env_value CLIENT_HOST_PORT "$env_file")"
  [[ "$port" =~ ^[0-9]+$ ]] || die "$env_file must set CLIENT_HOST_PORT"
  [ "$port" != 4200 ] || die "$env_file: CLIENT_HOST_PORT 4200 belongs to the intl cell"
  # With the port of the intl cell, the daemon would send the log lines of
  # this cell to the log store of intl, in another country (MR-01).
  port="$(env_value LOG_FORWARD_PORT "$env_file")"
  [[ "$port" =~ ^[0-9]+$ ]] || die "$env_file must set LOG_FORWARD_PORT"
  [ "$port" != 24224 ] || die "$env_file: LOG_FORWARD_PORT 24224 belongs to the intl cell"
  for key in DB_NAME DB_USER DB_PASSWORD GRAFANA_ADMIN_PASSWORD; do
    [ -n "$(env_value "$key" "$env_file")" ] || die "$env_file must set $key"
  done
}

project_of() {
  if [ "$1" = intl ]; then echo nexus; else echo "nexus-$1"; fi
}

server_env_of() {
  if [ "$1" = intl ]; then echo server/.env; else echo "cells/$1/server/.env"; fi
}

root_env_of() {
  if [ "$1" = intl ]; then echo .env; else echo "cells/$1/.env"; fi
}

cmd_env() {
  local region="$1"
  echo "unset CELL COMPOSE_PROJECT_NAME COMPOSE_ENV_FILES"
  [ "$region" = intl ] \
    || echo "export CELL=$region COMPOSE_ENV_FILES=$(root_env_of "$region")"
  echo "export ROOT_ENV=$(root_env_of "$region") SERVER_ENV=$(server_env_of "$region")"
}

proxy_network_of() { echo "nexus-$1-proxy"; }

# The shell environment wins over an env file in compose, so a CELL or
# COMPOSE_PROJECT_NAME left in the shell would override the checks above.
cell_compose() {
  local region="$1"
  shift
  if [ "$region" = intl ]; then
    env -u CELL -u COMPOSE_PROJECT_NAME docker compose "$@"
  else
    env -u COMPOSE_PROJECT_NAME CELL="$region" \
      docker compose --env-file "$(root_env_of "$region")" "$@"
  fi
}

db_env() {
  cell_compose "$1" exec -T db printenv "$2"
}

# Exact row count of each table, one "schema.table count" line, sorted. With
# SNAPSHOT, the counts read that exported snapshot.
exact_counts() {
  local region="$1" user="$2" db="$3" snapshot="${4:-}"
  local -a in_snapshot=()
  [ -z "$snapshot" ] \
    || in_snapshot=(-c 'begin isolation level repeatable read' -c "set transaction snapshot '$snapshot'")
  # shellcheck disable=SC2086 # ${snapshot:+-c commit} is two words or none.
  cell_compose "$region" exec -T db psql -U "$user" -d "$db" -v ON_ERROR_STOP=1 -qAt "${in_snapshot[@]}" -c "
    select format('%s.%s %s', table_schema, table_name,
      (xpath('/row/c/text()', query_to_xml(
        format('select count(*) as c from %I.%I', table_schema, table_name),
        false, true, '')))[1]::text)
    from information_schema.tables
    where table_schema not in ('pg_catalog', 'information_schema')
      and table_type = 'BASE TABLE'
    order by table_schema, table_name" ${snapshot:+-c commit}
}

# -a: during a restore the db container is created but not started yet.
db_image() {
  docker inspect -f '{{.Config.Image}}' "$(cell_compose "$1" ps -aq db)"
}

cmd_backup() {
  local region="$1" stop_writers="${2:-}"
  [ -z "$stop_writers" ] || [ "$stop_writers" = --stop-writers ] \
    || die "unknown option '$stop_writers'"
  local project
  project="$(project_of "$region")"
  [ -n "$(cell_compose "$region" ps -q --status running db)" ] \
    || die "the db of cell $region is not running"

  # Written under a .partial name and renamed at the end, so a failed backup
  # never looks complete.
  local final dir
  final="${BACKUP_ROOT:-$HOME/nexus-backups}/${project}-$(date -u +%Y%m%dT%H%M%SZ)"
  dir="${final}.partial"
  mkdir -p "$dir"
  chmod 700 "$dir"

  if [ -n "$stop_writers" ]; then
    log "Stopping the server of cell $region (no writes from here on)"
    cell_compose "$region" stop server
  fi

  local user db
  user="$(db_env "$region" POSTGRES_USER)"
  db="$(db_env "$region" POSTGRES_DB)"

  # The counts and the dump read one snapshot, so a server that writes
  # between them cannot make the restore refuse the backup. The session that
  # exported the snapshot stays open until the dump ends.
  log "Exporting one snapshot for the row counts and the dump"
  local snapshot="" session_in session_out session_pid
  coproc SNAPSHOT_SESSION {
    cell_compose "$region" exec -T db psql -U "$user" -d "$db" -v ON_ERROR_STOP=1 -qAt
  }
  # A session that ends at once is reaped: bash closes its pipes and unsets
  # these variables. SIGPIPE is ignored for each write, so the die names it.
  session_in="${SNAPSHOT_SESSION[1]:-}"
  session_out="${SNAPSHOT_SESSION[0]:-}"
  session_pid="${SNAPSHOT_SESSION_PID:-}"
  trap '' PIPE
  if [ -n "$session_in" ] && [ -n "$session_out" ]; then
    printf '%s\n' 'begin isolation level repeatable read;' 'select pg_export_snapshot();' 2> /dev/null >&"$session_in" \
      && read -r -t 60 snapshot <&"$session_out" 2> /dev/null || true
  fi
  trap - PIPE
  [[ "$snapshot" =~ ^[0-9A-F]+-[0-9A-F]+(-[0-9]+)?$ ]] \
    || die "the db of cell $region exported no snapshot"

  log "Row counts -> $dir/counts.txt"
  exact_counts "$region" "$user" "$db" "$snapshot" > "$dir/counts.txt"

  log "Database dump -> $dir/db.dump"
  cell_compose "$region" exec -T db \
    pg_dump -U "$user" -d "$db" -Fc --no-owner --no-privileges --snapshot="$snapshot" > "$dir/db.dump"

  trap '' PIPE
  local ended=yes
  printf '%s\n' 'commit;' '\q' 2> /dev/null >&"$session_in" || ended=no
  trap - PIPE
  wait "$session_pid" && [ "$ended" = yes ] \
    || die "the snapshot session of cell $region did not end cleanly"

  {
    echo "region=$region"
    echo "project=$project"
    echo "created=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo "stopped_writers=$([ -n "$stop_writers" ] && echo yes || echo no)"
    echo "postgres=$(cell_compose "$region" exec -T db postgres --version)"
  } > "$dir/manifest"
  (cd "$dir" && sha256sum db.dump counts.txt manifest > SHA256SUMS)
  mv "$dir" "$final"

  log "Backup complete: $final ($(du -sh "$final" | cut -f1))"
  if [ -n "$stop_writers" ]; then
    echo "The server of cell $region stays stopped. Start it again only if the cell does not move."
  fi
}

# The UTC time in the name of a backup directory. It sorts as text.
BACKUP_TIME_GLOB='[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z'

scheduled_root() { echo "${BACKUP_ROOT:-$HOME/nexus-backups}/scheduled"; }

# prune_backups DIR PROJECT KEEP - keep the newest KEEP complete backups of
# PROJECT in DIR, and remove the .partial directories of failed runs. The
# glob of the time keeps the backups of nexus-ru out of the set of nexus.
prune_backups() {
  local dir="$1" project="$2" keep="$3" old
  [[ "$keep" =~ ^[1-9][0-9]*$ ]] || die "BACKUP_KEEP '$keep' is not a positive number"
  rm -rf -- "$dir/$project-"$BACKUP_TIME_GLOB.partial
  mapfile -t old < <(compgen -G "$dir/$project-$BACKUP_TIME_GLOB" | sort | head -n "-$keep")
  [ "${#old[@]}" -eq 0 ] || rm -rf -- "${old[@]}"
}

# backup_alert_payload REGION TEXT - one firing alert in the payload shape of
# a Grafana webhook, so the receiver of the Grafana alerts reads it. TEXT keeps
# only characters that need no JSON escape.
backup_alert_payload() {
  local region="$1" text summary
  text="$(printf '%s' "$2" | tr -c 'A-Za-z0-9 .,:;=_/()+-' ' ')"
  summary="The scheduled backup of cell $region failed: $text"
  printf '{"receiver":"cell-backup","status":"firing","state":"alerting","version":"1",'
  printf '"title":"[FIRING:1] Scheduled backup failed (%s)","message":"%s",' "$region" "$summary"
  printf '"commonLabels":{"alertname":"Scheduled backup failed","region":"%s","severity":"critical"},' "$region"
  printf '"alerts":[{"status":"firing","startsAt":"%s",' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  printf '"labels":{"alertname":"Scheduled backup failed","region":"%s","severity":"critical"},' "$region"
  printf '"annotations":{"summary":"%s"}}]}\n' "$summary"
}

post_alert() {
  local url="$1" body="$2"
  if command -v curl > /dev/null; then
    curl -fsS -m 30 -o /dev/null -H 'Content-Type: application/json' --data-binary "$body" "$url"
  else
    wget -q -T 30 -O /dev/null --header='Content-Type: application/json' --post-data="$body" "$url"
  fi
}

cmd_scheduled_backup() {
  local region="$1" root project lock log status url reason
  root="$(scheduled_root)"
  project="$(project_of "$region")"
  mkdir -p "$root"
  chmod 700 "$root"
  log="$(mktemp)"

  # mkdir is atomic, and flock is not on every host. A lock that a killed run
  # left makes each later run fail and alert, with the path in the alert.
  lock="$root/.lock-$project"
  set +e
  (
    set -e
    mkdir "$lock" 2> /dev/null || die "the lock $lock exists: another run holds it, or a killed run left it"
    trap 'rmdir "$lock"' EXIT
    BACKUP_ROOT="$root" cmd_backup "$region"
    prune_backups "$root" "$project" "${BACKUP_KEEP:-7}"
    echo "Kept: $(compgen -G "$root/$project-$BACKUP_TIME_GLOB" | wc -l) backups in $root"
  ) > "$log" 2>&1
  status=$?
  set -e
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$([ "$status" -eq 0 ] && echo ok || echo FAILED)"
  cat "$log"

  if [ "$status" -ne 0 ]; then
    reason="$(grep -m 1 '^ERROR:' "$log" || tail -n 1 "$log")"
    url="$(env_value ALERT_WEBHOOK_URL "$(root_env_of "$region")")"
    if [ -z "$url" ]; then
      echo "ERROR: ALERT_WEBHOOK_URL is empty - the alert was not sent" >&2
    elif ! post_alert "$url" "$(backup_alert_payload "$region" "$reason")"; then
      echo "ERROR: the alert was not delivered to ALERT_WEBHOOK_URL" >&2
    fi
  fi
  rm -f "$log"
  return "$status"
}

# backup_cron_line REGION CHECKOUT - the crontab line of the scheduled backup
# of the cell. The marker at the end finds the line again.
backup_cron_line() {
  printf '17 3 * * * cd %q && bash scripts/cell.sh scheduled-backup %s >> "$HOME/nexus-backups/scheduled/%s.log" 2>&1 # nexus-backup %s\n' \
    "$2" "$1" "$1" "$1"
}

cmd_backup_schedule() {
  local region="$1" line current next
  mkdir -p "$HOME/nexus-backups/scheduled"
  chmod 700 "$HOME/nexus-backups/scheduled"
  line="$(backup_cron_line "$region" "$(pwd)")"
  current="$(crontab -l 2> /dev/null || true)"
  next="$line"
  if [ -n "$current" ]; then
    next="$(grep -v " # nexus-backup $region\$" <<< "$current" || true)"
    next="${next:+$next$'\n'}$line"
  fi
  if [ "$next" = "$current" ]; then
    echo "The scheduled backup of cell $region is in the crontab"
    return 0
  fi
  printf '%s\n' "$next" | crontab -
  echo "The scheduled backup of cell $region is now in the crontab: $line"
}

cmd_restore() {
  local region="$1" dir="${2:-}"
  [ -n "$dir" ] && [ -d "$dir" ] || die "usage: $0 restore <region> <backup dir>"
  local project volume
  project="$(project_of "$region")"
  volume="${project}_postgres_data_18"

  log "Checking the backup"
  (cd "$dir" && sha256sum -c --quiet SHA256SUMS) || die "SHA256SUMS does not match"
  [ "$(env_value region "$dir/manifest")" = "$region" ] \
    || die "the backup is of region '$(env_value region "$dir/manifest")', not '$region'"
  ! docker volume inspect "$volume" > /dev/null 2>&1 \
    || die "volume $volume exists: restore runs only on a host without cell $region"
  [ -z "$(cell_compose "$region" ps -aq)" ] \
    || die "containers of cell $region exist: restore runs only on a host without them"
  [ -f "$(server_env_of "$region")" ] || die "$(server_env_of "$region") not found"

  log "Creating the proxy network and the database volume"
  local network
  network="$(proxy_network_of "$region")"
  docker network inspect "$network" > /dev/null 2>&1 || docker network create "$network" > /dev/null
  docker volume create "$volume" > /dev/null

  log "Creating the containers of cell $region (none starts)"
  cell_compose "$region" create

  log "Starting the db only"
  cell_compose "$region" up -d --wait db

  local user db
  user="$(db_env "$region" POSTGRES_USER)"
  db="$(db_env "$region" POSTGRES_DB)"

  log "Restoring the database"
  cell_compose "$region" exec -T db \
    pg_restore -U "$user" -d "$db" --no-owner --no-privileges --exit-on-error < "$dir/db.dump"

  log "Comparing the row counts with the backup"
  local after
  after="$(mktemp)"
  exact_counts "$region" "$user" "$db" > "$after"
  if ! diff -u "$dir/counts.txt" "$after"; then
    rm -f "$after"
    die "row counts differ: do not start the cell. The db of cell $region still runs."
  fi
  rm -f "$after"
  echo "  OK: $(wc -l < "$dir/counts.txt") tables, every count matches"

  log "Ending the sessions and the pending one-time links of the backup"
  cell_compose "$region" exec -T db psql -U "$user" -d "$db" -v ON_ERROR_STOP=1 -At \
    < scripts/restore-end-sessions.sql

  log "Renewing the epoch of the settings change log"
  cell_compose "$region" exec -T db psql -U "$user" -d "$db" -v ON_ERROR_STOP=1 -At \
    < scripts/restore-renew-settings-epoch.sql

  # The purpose tokens minted before the restore carry no session row, and
  # their single-use ledger was in the Redis of the old cell.
  local server_env min_iat
  server_env="$(server_env_of "$region")"
  min_iat="$(date +%s)"
  set_env_value JWT_MIN_IAT "$min_iat" "$server_env"
  echo "  JWT_MIN_IAT=$min_iat in $server_env"
  echo
  echo "Every user signs in again. A password, factor or email change made after"
  echo "$(env_value created "$dir/manifest") (the backup time) is reverted."
  echo "Next: scripts/cell.sh compose $region up -d --wait, then check it before any DNS change."
}

# home_region ROOT - HOME_DATA_REGION of the region constants of a checkout.
home_region() {
  sed -n "s/^export const HOME_DATA_REGION: DataRegion = '\([a-z]*\)';\$/\1/p" \
    "$1/shared/src/constants/data-region.constants.ts"
}

# check_orphan_resources REGION NAMES ROOT - refuse a call that would write
# the settings replica of another pool, or orphan the wrong resources.
check_orphan_resources() {
  local region="$1" names="$2" root="$3" home server_env
  home="$(home_region "$root")"
  [ -n "$home" ] || die "HOME_DATA_REGION not found in the region constants"
  [ "$region" = "$home" ] \
    || die "Settings are written only on the $home pool; this pool is $region"
  # An empty list would orphan every resource.
  [[ "$names" =~ ^[a-z-]+(,[a-z-]+)*$ ]] \
    || die "the resource names '$names' are not a comma-separated list of names"
  server_env="$root/$(server_env_of "$region")"
  for key in SETTINGS_DB_HOST SETTINGS_DB_PORT SETTINGS_DB_NAME; do
    [ -z "$(env_value "$key" "$server_env")" ] \
      || die "$server_env sets $key: the settings are in a database that this command does not reach"
  done
}

cmd_orphan_resources() {
  local region="$1" names="${2:-}"
  check_orphan_resources "$region" "$names" .
  local user db orphaned
  user="$(db_env "$region" POSTGRES_USER)"
  db="$(db_env "$region" POSTGRES_DB)"
  orphaned="$(
    { printf '%s %s\n' '\bind' "'$names'"; cat scripts/orphan-resources.sql; } \
      | cell_compose "$region" exec -T db psql -U "$user" -d "$db" -v ON_ERROR_STOP=1 -qAt
  )"
  if [ -z "$orphaned" ]; then
    echo "No resource to orphan"
  else
    echo "Orphaned resources: $(sort <<< "$orphaned" | paste -sd , | sed 's/,/, /g')"
  fi
}

self_test() {
  local root scripts failures=0
  root="$(mktemp -d)"
  scripts="$(cd "$(dirname "$0")" && pwd)"
  trap 'rm -rf "$root"' RETURN

  expect() {
    local want="$1" name="$2"
    shift 2
    local got=pass
    ("$@") > /dev/null 2>&1 || got=refuse
    if [ "$got" != "$want" ]; then
      echo "cell: self-test FAILED: $name (want $want, got $got)" >&2
      failures=$((failures + 1))
    fi
  }

  good_ru() {
    mkdir -p "$root/cells/ru/server"
    : > "$root/cells/ru/server/.env"
    printf '%s\n' 'CELL="ru"' CLIENT_HOST_PORT=4201 LOG_FORWARD_PORT=24225 DB_NAME=nexus DB_USER=nexus \
      DB_PASSWORD=secret GRAFANA_ADMIN_PASSWORD=secret > "$root/cells/ru/.env"
  }

  # synced_by ROOT REGION WRITTEN KEPT KEPT_VALUE - the sync script, run as a
  # deploy of REGION runs it, changes WRITTEN and keeps KEPT.
  synced_by() (
    cd "$1" \
      && eval "$(cmd_env "$2")" \
      && JWT_PRIVATE_KEY=new ALERT_WEBHOOK_URL=https://alerts.example.test/hook \
        CLIENT_URL=https://app.example.test DB_NAME=nexus DB_USER=nexus bash "$scripts/sync-prod-env.sh" \
      && grep -qx JWT_PRIVATE_KEY=new "$3" \
      && grep -qx "JWT_PRIVATE_KEY=$5" "$4"
  )

  : > "$root/.env"
  expect pass "intl with no CELL" check_cell intl "$root"
  echo CELL=ru > "$root/.env"
  expect refuse "intl .env with CELL" check_cell intl "$root"
  echo COMPOSE_PROJECT_NAME=nexus > "$root/.env"
  expect refuse "intl .env with COMPOSE_PROJECT_NAME" check_cell intl "$root"

  expect refuse "ru with no env file" check_cell ru "$root"
  good_ru
  expect pass "ru with a complete env file" check_cell ru "$root"
  expect refuse "a region that is not a name" check_cell '../ru' "$root"
  sed -i 's/^CELL=.*/CELL=intl/' "$root/cells/ru/.env"
  expect refuse "ru env file with CELL=intl" check_cell ru "$root"
  good_ru
  sed -i '/^CELL=/d' "$root/cells/ru/.env"
  expect refuse "ru env file with no CELL" check_cell ru "$root"
  good_ru
  echo COMPOSE_PROJECT_NAME=nexus >> "$root/cells/ru/.env"
  expect refuse "ru env file with COMPOSE_PROJECT_NAME" check_cell ru "$root"
  good_ru
  sed -i 's/^CLIENT_HOST_PORT=.*/CLIENT_HOST_PORT=4200/' "$root/cells/ru/.env"
  expect refuse "ru env file with the intl port" check_cell ru "$root"
  good_ru
  sed -i 's/^LOG_FORWARD_PORT=.*/LOG_FORWARD_PORT=24224/' "$root/cells/ru/.env"
  expect refuse "ru env file with the intl log port" check_cell ru "$root"
  good_ru
  sed -i '/^LOG_FORWARD_PORT=/d' "$root/cells/ru/.env"
  expect refuse "ru env file with no log port" check_cell ru "$root"
  good_ru
  sed -i 's/^DB_PASSWORD=.*/DB_PASSWORD=/' "$root/cells/ru/.env"
  expect refuse "ru env file with an empty DB_PASSWORD" check_cell ru "$root"
  good_ru
  rm "$root/cells/ru/server/.env"
  expect refuse "ru with no server env file" check_cell ru "$root"

  local env_file="$root/server.env"
  printf '%s\n' A=1 'JWT_MIN_IAT="5"' B=2 ' JWT_MIN_IAT = 6' > "$env_file"
  set_env_value JWT_MIN_IAT 9 "$env_file"
  expect pass "set_env_value replaces each line of the key" \
    test "$(cat "$env_file")" = "$(printf '%s\n' A=1 B=2 JWT_MIN_IAT=9)"
  printf 'A=1' > "$env_file"
  set_env_value JWT_MIN_IAT 9 "$env_file"
  expect pass "set_env_value appends to a file with no final newline" \
    test "$(cat "$env_file")" = "$(printf '%s\n' A=1 JWT_MIN_IAT=9)"
  printf '%s\n' K=first "K='last'" > "$env_file"
  expect pass "env_value reads the last value of a key, quotes removed" \
    test "$(env_value K "$env_file")" = last

  # The secrets that a deploy writes must reach the env files that the
  # containers of the cell read, whatever the shell held before.
  good_ru
  printf 'JWT_PRIVATE_KEY=old\n' > "$root/cells/ru/server/.env"
  : > "$root/.env"
  mkdir -p "$root/server"
  printf 'JWT_PRIVATE_KEY=home\n' > "$root/server/.env"
  expect pass "env of ru sends the secrets to the env file of ru only" \
    synced_by "$root" ru cells/ru/server/.env server/.env home
  printf 'JWT_PRIVATE_KEY=other\n' > "$root/cells/ru/server/.env"
  printf 'JWT_PRIVATE_KEY=old\n' > "$root/server/.env"
  expect pass "env of intl sends the secrets to server/.env only" \
    synced_by "$root" intl server/.env cells/ru/server/.env other
  expect pass "env of ru makes compose read the env file of ru" \
    test "$(CELL=intl COMPOSE_PROJECT_NAME=x; eval "$(cmd_env ru)"; \
      echo "$CELL ${COMPOSE_PROJECT_NAME-unset} $COMPOSE_ENV_FILES")" \
    = "ru unset cells/ru/.env"
  expect pass "env of intl leaves compose with its defaults" \
    test "$(CELL=ru COMPOSE_ENV_FILES=x; eval "$(cmd_env intl)"; \
      echo "${CELL-unset} ${COMPOSE_ENV_FILES-unset}")" = "unset unset"

  # The copy of the real constants proves that home_region parses them.
  mkdir -p "$root/shared/src/constants"
  cp "$scripts/../shared/src/constants/data-region.constants.ts" "$root/shared/src/constants/"
  local home names=billing,feature-flags,users
  home="$(home_region "$root")"
  expect pass "home_region reads HOME_DATA_REGION" test -n "$home"
  : > "$root/$(server_env_of "$home")"
  expect pass "orphan-resources on the home pool" \
    check_orphan_resources "$home" "$names" "$root"
  good_ru
  expect refuse "orphan-resources on another pool" \
    check_orphan_resources ru "$names" "$root"
  expect refuse "orphan-resources with an empty list" \
    check_orphan_resources "$home" '' "$root"
  expect refuse "orphan-resources with an empty name in the list" \
    check_orphan_resources "$home" 'users,,roles' "$root"
  expect refuse "orphan-resources with a quote in a name" \
    check_orphan_resources "$home" "users','roles" "$root"
  echo SETTINGS_DB_NAME=settings > "$root/$(server_env_of "$home")"
  expect refuse "orphan-resources with a settings database of its own" \
    check_orphan_resources "$home" "$names" "$root"

  # backup_run SNAPSHOT - cmd_backup with a stub compose that records each
  # call in $root/calls. Its psql session exports SNAPSHOT, or exits at once
  # when SNAPSHOT is empty.
  backup_run() (
    cd "$root"
    export BACKUP_ROOT="$root/manual"
    calls="$root/calls" exported="$1"
    : > "$calls"
    cell_compose() {
      shift
      case "$*" in
        "ps -q --status running db") echo db ;;
        "exec -T db printenv "*) echo nexus ;;
        "exec -T db postgres --version") echo "postgres (PostgreSQL) 18" ;;
        *" psql "*" -c "*) printf 'counts %s\n' "$*" >> "$calls"; echo "public.users 1" ;;
        *" psql "*)
          [ -n "$exported" ] || return 0
          while read -r line; do
            printf 'session %s\n' "$line" >> "$calls"
            [[ "$line" != *pg_export_snapshot* ]] || echo "$exported"
            [ "$line" != '\q' ] || break
          done
          ;;
        *" pg_dump "*) printf 'dump %s\n' "$*" >> "$calls"; echo dump ;;
        *) return 1 ;;
      esac
    }
    cmd_backup intl
  )
  # first_call PREFIX - the line number of the first call with PREFIX.
  first_call() { grep -n -m 1 "^$1" "$root/calls" | cut -d: -f1; }
  expect pass "a backup with an exported snapshot passes" backup_run 00000003-0000001B-1
  expect pass "a backup counts the rows in the exported snapshot" \
    grep -q "^counts .*set transaction snapshot '00000003-0000001B-1'" "$root/calls"
  expect pass "a backup dumps the exported snapshot" \
    grep -q '^dump .*--snapshot=00000003-0000001B-1' "$root/calls"
  expect pass "a backup holds the snapshot session until the dump ends" \
    test "$(first_call dump)" -lt "$(first_call 'session commit;')"
  snapshot_error_named() {
    local out
    out="$(backup_run '' 2>&1)" && return 1
    grep -q 'exported no snapshot' <<< "$out"
  }
  expect pass "a backup with no exported snapshot fails with the snapshot error" snapshot_error_named
  expect pass "a backup with no exported snapshot dumps nothing" test -z "$(first_call dump)"

  # Scheduled backups: what stays, what goes, and the alert of a failed run.
  local backups="$root/backups"
  fake_backups() {
    rm -rf "$backups"
    mkdir -p "$backups/nexus-20261201T000000Z.partial" "$backups/nexus-ru-20261201T000000Z" \
      "$backups/nexus-20261130T120000Z-manual"
    for day in 1 2 3 4 5; do mkdir -p "$backups/nexus-2026120${day}T030000Z"; done
  }
  kept() { (cd "$backups" && ls -d -- */ | tr -d / | paste -sd ' '); }
  fake_backups
  prune_backups "$backups" nexus 2
  expect pass "prune keeps the newest backups of the cell and no partial" \
    test "$(kept)" = "nexus-20261130T120000Z-manual nexus-20261204T030000Z nexus-20261205T030000Z nexus-ru-20261201T000000Z"
  fake_backups
  expect refuse "prune with BACKUP_KEEP 0" prune_backups "$backups" nexus 0

  local payload
  payload="$(backup_alert_payload intl "$(printf 'ERROR: "x" \\ broke\nnext')")"
  expect pass "the alert payload is one line of valid JSON" \
    node -e 'const p = JSON.parse(require("fs").readFileSync(0, "utf8")); if (!p.alerts[0].annotations.summary.includes("broke")) process.exit(1)' \
    <<< "$payload"
  expect pass "the alert payload is one line" test "$(wc -l <<< "$payload")" -eq 1

  # scheduled_run RESULT - one run in a checkout under $root with a stub
  # backup that fails or writes a backup, and a stub delivery that records
  # the body in $root/alert.
  scheduled_run() (
    cd "$root"
    printf 'ALERT_WEBHOOK_URL=https://alerts.example/hook\n' > .env
    rm -f alert
    export BACKUP_ROOT="$backups"
    # cmd_scheduled_backup has a local root, so the stub cannot read $root.
    alert_sink="$root/alert"
    post_alert() { printf '%s %s' "$1" "$2" > "$alert_sink"; }
    if [ "$1" = fail ]; then
      cmd_backup() { die "pg_dump broke"; }
    else
      cmd_backup() { mkdir -p "$BACKUP_ROOT/nexus-20261206T030000Z"; }
    fi
    cmd_scheduled_backup intl
  )
  rm -rf "$backups"
  expect refuse "a failed scheduled backup fails the run" scheduled_run fail
  expect pass "a failed scheduled backup posts the reason to the webhook" \
    grep -q '^https://alerts.example/hook .*pg_dump broke' "$root/alert"
  expect pass "a failed scheduled backup frees the lock" test ! -e "$backups/scheduled/.lock-nexus"
  expect pass "a scheduled backup that works passes" scheduled_run ok
  expect pass "a scheduled backup that works posts no alert" test ! -e "$root/alert"
  expect pass "a scheduled backup writes into the scheduled directory" \
    test -d "$backups/scheduled/nexus-20261206T030000Z"
  mkdir "$backups/scheduled/.lock-nexus"
  expect refuse "a held lock fails the run" scheduled_run ok
  expect pass "a held lock posts an alert" grep -q 'lock' "$root/alert"
  rmdir "$backups/scheduled/.lock-nexus"

  # schedule_twice - backup-schedule run two times, in a checkout at $root, on
  # the crontab in $root/crontab.
  schedule_twice() (
    cd "$root"
    export HOME="$root/home"
    crontab() { if [ "$1" = -l ]; then cat "$root/crontab"; else cat > "$root/crontab"; fi; }
    cmd_backup_schedule intl > /dev/null
    cmd_backup_schedule intl
  )
  local others
  others="$(printf '%s\n' '* * * * * /home/deploy/memwatch.sh' "$(backup_cron_line ru /old)")"
  printf '%s\n%s\n' "$others" "$(backup_cron_line intl /old)" > "$root/crontab"
  expect pass "backup-schedule changes nothing on a second run" \
    test "$(schedule_twice)" = "The scheduled backup of cell intl is in the crontab"
  expect pass "backup-schedule keeps the other jobs and replaces the line of its cell" \
    test "$(cat "$root/crontab")" = "$others"$'\n'"$(backup_cron_line intl "$root")"
  : > "$root/crontab"
  schedule_twice > /dev/null
  expect pass "backup-schedule fills an empty crontab with its line only" \
    test "$(cat "$root/crontab")" = "$(backup_cron_line intl "$root")"
  expect pass "backup-schedule makes the directory of its log" test -d "$root/home/nexus-backups/scheduled"

  [ "$failures" -eq 0 ] || exit 1
  echo "cell: self-test OK"
}

if [ "${1:-}" = --self-test ]; then
  self_test
  exit 0
fi

[ $# -ge 2 ] || die "usage: $0 {compose|backup|scheduled-backup|backup-schedule|restore|env|orphan-resources} <region> ... | --self-test"
command="$1"
region="$2"
shift 2

cd "$(dirname "$0")/.."
check_cell "$region" .

case "$command" in
  compose) cell_compose "$region" "$@" ;;
  backup) cmd_backup "$region" "$@" ;;
  scheduled-backup) cmd_scheduled_backup "$region" ;;
  backup-schedule) cmd_backup_schedule "$region" ;;
  restore) cmd_restore "$region" "$@" ;;
  env) cmd_env "$region" ;;
  orphan-resources) cmd_orphan_resources "$region" "$@" ;;
  *) die "unknown command '$command'" ;;
esac
