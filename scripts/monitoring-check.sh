#!/usr/bin/env bash
#
# The check that the scheduled watcher (.github/workflows/monitoring-watch.yml)
# runs on the host. Every alert rule runs in Grafana, so a Grafana that hangs
# stops all alerts, and nothing in Grafana reports it.
#
# The key of the watcher can run this script only. Its line in
# ~/.ssh/authorized_keys of the deploy user:
#
#   restrict,command="bash /home/deploy/nexus/scripts/monitoring-check.sh" ssh-ed25519 AAAA... monitoring-watch
#
# sshd runs the command for each login with that key and ignores the command
# that the client sends. `restrict` removes the PTY and every forwarding.
#
# For each cell of the host (intl, and each cells/<region>/.env), the check
# fails when Grafana does not answer /api/health, when Prometheus does not
# answer /-/healthy, or when an alert rule has no evaluation in the last
# MAX_AGE seconds. A hung evaluator still answers /api/health, so the age of
# the last evaluation is the check of the evaluator. The number of rules must
# equal the number in the provisioning, so a rule that Grafana did not load
# also fails the check.
#
# A failed check is repeated until RETRY_SECONDS have passed: a deploy that
# restarts Grafana or Prometheus does not fail the watcher.
#
#   scripts/monitoring-check.sh
#   scripts/monitoring-check.sh --self-test
#
set -euo pipefail

RULES_FILE=monitoring/grafana/provisioning/alerting/alert-rules.yml
# The rule groups evaluate every minute (RULES_FILE, `interval: 1m`).
MAX_AGE="${MAX_AGE:-300}"
RETRY_SECONDS="${RETRY_SECONDS:-180}"
POLL_SECONDS="${POLL_SECONDS:-15}"

# cells ROOT - the region of each cell in the checkout at ROOT.
cells() {
  local env_file
  echo intl
  for env_file in "$1"/cells/*/.env; do
    [ -f "$env_file" ] || continue
    basename "$(dirname "$env_file")"
  done
}

# rule_times < the JSON of the Grafana rules API - the last evaluation of each
# alert rule in seconds since the epoch, one line each. A rule that never ran
# has the time 0001-01-01. The group object has a lastEvaluation too; it does
# not follow "type":"alerting", so it is not counted.
rule_times() {
  local time
  { grep -o '"type":"alerting","lastEvaluation":"[^"]*"' || true; } |
    sed 's/.*"lastEvaluation":"\([^"]*\)"$/\1/' |
    while read -r time; do date -u -d "$time" +%s; done
}

# rules_verdict WANT NOW < the JSON of the rules API - "ok", or the problem.
rules_verdict() {
  local want="$1" now="$2" times count stale
  times=$(rule_times)
  count=$(grep -c . <<<"$times" || true)
  if [ "$count" -ne "$want" ]; then
    echo "the rules API lists $count alert rules, the provisioning has $want"
    return
  fi
  stale=$(awk -v now="$now" -v max="$MAX_AGE" 'now - $1 > max' <<<"$times" | wc -l)
  if [ "$stale" -gt 0 ]; then
    echo "$stale of $count alert rules have no evaluation in the last ${MAX_AGE}s"
    return
  fi
  echo ok
}

# cell_problems REGION WANT - one line for each problem of the cell.
cell_problems() {
  local region="$1" want="$2" out verdict
  out=$(bash scripts/cell.sh compose "$region" exec -T grafana \
    wget -qO- http://127.0.0.1:3000/api/health 2>&1) || out=""
  grep -q '"database": *"ok"' <<<"$out" || echo "$region: Grafana does not answer /api/health"
  bash scripts/cell.sh compose "$region" exec -T prometheus \
    wget -qO- http://127.0.0.1:9090/-/healthy > /dev/null 2>&1 \
    || echo "$region: Prometheus does not answer /-/healthy"
  # The password is read inside the container, so it is not in the process
  # table of the host.
  # shellcheck disable=SC2016
  out=$(bash scripts/cell.sh compose "$region" exec -T grafana sh -c \
    'wget -qO- --header "Authorization: Basic $(printf "admin:%s" "$GF_SECURITY_ADMIN_PASSWORD" | base64 -w0)" http://127.0.0.1:3000/api/prometheus/grafana/api/v1/rules' \
    2> /dev/null) || out=""
  verdict=$(rules_verdict "$want" "$(date +%s)" <<<"$out")
  [ "$verdict" = ok ] || echo "$region: $verdict"
}

check() {
  local want deadline problems region
  want=$(grep -c '^ *- uid: ' "$RULES_FILE")
  deadline=$((SECONDS + RETRY_SECONDS))
  while :; do
    problems=$(for region in $(cells .); do cell_problems "$region" "$want"; done)
    if [ -z "$problems" ]; then
      echo "monitoring-check: OK - cells $(cells . | tr '\n' ' ')- $want alert rules each"
      return 0
    fi
    if [ "$SECONDS" -ge "$deadline" ]; then
      echo "monitoring-check: FAILED after ${RETRY_SECONDS}s:" >&2
      echo "$problems" >&2
      return 1
    fi
    sleep "$POLL_SECONDS"
  done
}

self_test() {
  local failures=0 root now
  expect() {
    if [ "$2" != "$3" ]; then
      echo "monitoring-check: self-test FAILED: $1 (want '$2', got '$3')" >&2
      failures=$((failures + 1))
    fi
  }
  # The shape of the answer of grafana/grafana:13.0.1, read on 2026-12-07.
  rule() {
    printf '{"state":"inactive","name":"%s","health":"ok","type":"alerting","lastEvaluation":"%s","evaluationTime":0.01,"isPaused":false}' "$1" "$2"
  }
  rules() {
    local IFS=,
    printf '{"status":"success","data":{"groups":[{"name":"platform","rules":[%s],"interval":60,"lastEvaluation":"0001-01-01T00:00:00Z","evaluationTime":0}]}}' "$*"
  }
  now=$(date -u -d 2026-12-07T04:52:00Z +%s)
  local fresh old never
  fresh=$(rule a 2026-12-07T04:51:00Z)
  old=$(rule b 2026-12-07T04:46:59Z)
  never=$(rule c 0001-01-01T00:00:00Z)

  expect 'two fresh rules' ok "$(rules_verdict 2 "$now" <<<"$(rules "$fresh" "$fresh")")"
  expect 'a rule at the limit' ok "$(rules_verdict 1 "$now" <<<"$(rules "$(rule d 2026-12-07T04:47:00Z)")")"
  expect 'a rule older than the limit' '1 of 2 alert rules have no evaluation in the last 300s' \
    "$(rules_verdict 2 "$now" <<<"$(rules "$fresh" "$old")")"
  expect 'a rule that never ran' '1 of 2 alert rules have no evaluation in the last 300s' \
    "$(rules_verdict 2 "$now" <<<"$(rules "$fresh" "$never")")"
  expect 'a rule that Grafana did not load' 'the rules API lists 1 alert rules, the provisioning has 2' \
    "$(rules_verdict 2 "$now" <<<"$(rules "$fresh")")"
  expect 'no answer' 'the rules API lists 0 alert rules, the provisioning has 2' \
    "$(rules_verdict 2 "$now" <<<"")"
  expect 'a refused login' 'the rules API lists 0 alert rules, the provisioning has 2' \
    "$(rules_verdict 2 "$now" <<<'{"message":"Unauthorized"}')"

  root=$(mktemp -d)
  expect 'a host with the intl cell only' intl "$(cells "$root")"
  mkdir -p "$root/cells/ru" "$root/cells/eu"
  : > "$root/cells/ru/.env"
  expect 'a cells folder without an env file' "intl ru" "$(cells "$root" | tr '\n' ' ' | sed 's/ $//')"
  rm -rf "$root"

  local rules_in_repo
  rules_in_repo=$(grep -c '^ *- uid: ' "$(dirname "${BASH_SOURCE[0]}")/../$RULES_FILE")
  expect 'the count of the provisioning is the count of rule titles' \
    "$(grep -c '^ *title: ' "$(dirname "${BASH_SOURCE[0]}")/../$RULES_FILE")" "$rules_in_repo"

  [ "$failures" -eq 0 ] || exit 1
  echo "monitoring-check: self-test OK"
}

if [ "${1:-}" = --self-test ]; then
  self_test
  exit 0
fi

cd "$(dirname "${BASH_SOURCE[0]}")/.."
check
