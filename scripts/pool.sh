#!/usr/bin/env bash
#
# Start the containers of one pool and replace its server nodes one at a time
# (doc/architecture.md 12.8, MR-26).
#
#   scripts/pool.sh up        start every service but the server, then roll
#   scripts/pool.sh roll      replace each stale server node, one at a time
#   scripts/pool.sh health    wait until every container of the pool is healthy
#   scripts/pool.sh host-mem  print the memory of the running containers that a roll counts
#   scripts/pool.sh --self-test
#
# Run it in the folder of docker-compose.yml with the env of the pool loaded
# (the deploy workflows evaluate `scripts/cell.sh env <region>` first).
#
# Compose outside Swarm has no rolling update: `up` stops a changed container,
# and the containers that depend on it, before it starts the new one. This
# script is the only place that starts or recreates a server node, and
# scripts/check-server-roll.mjs refuses a workflow or a script that does it
# another way.
#
# roll: a node is stale when its compose config hash or its image differs from
# what the compose file asks for now (an env change gives a new hash, a pulled
# or retagged image a new image id). For each stale node, one fresh node is
# added (`--scale <count + 1> --no-recreate`), and the stale node is stopped
# only after the fresh one is healthy and the balancer has re-read the nodes.
# A fresh node that does not become healthy is removed, and the stale nodes
# keep serving: the script fails, and the caller rolls back. At the end the
# pool has SERVER_NODES fresh nodes (compose `deploy.replicas` of `server`).
#
# Memory: before each add, the caps of every running container of the host
# (other projects included) plus one node must fit in MemTotal. When they do
# not and 2 or more nodes run, the roll stops the stale node first and then
# adds the fresh one, so the pool serves on one node less for that step. With
# one node, or with no stale node to stop, it fails. A container with no
# memory cap counts at its current use, with a warning. POOL_MEM_TOTAL_KB
# replaces MemTotal (CI forces the stop-first order with it, and reads the
# sum that the roll counts with `host-mem`).
#
# health: exit 0 when every service runs, each container with a healthcheck
# is healthy and the server has SERVER_NODES nodes. When only the monitoring
# (prometheus, grafana, loki, log-collector) stays unhealthy, it restarts those once and waits
# again; if they are still unhealthy, exit 3, so the caller can record the
# release and still fail the run. Any other state at the timeout: exit 1.
#
set -euo pipefail

SERVICE=server
MONITORING_SERVICES="prometheus grafana loki log-collector"
# deploy/caddy/cell.caddy re-reads the nodes every 2 s; wait twice as long.
BALANCER_WAIT_SECONDS="${BALANCER_WAIT_SECONDS:-4}"
NODE_HEALTH_TIMEOUT="${NODE_HEALTH_TIMEOUT:-150}"
POOL_HEALTH_TIMEOUT="${POOL_HEALTH_TIMEOUT:-120}"
POLL_SECONDS="${POLL_SECONDS:-3}"

log() { printf '\n==> %s\n' "$*"; }
die() {
  printf '\nERROR: %s\n' "$*" >&2
  exit 1
}

# node_is_fresh HASH IMAGE WANT_HASH WANT_IMAGE STATE
node_is_fresh() {
  [ "$1" = "$3" ] && [ "$2" = "$4" ] && [ "$5" = running ]
}

# pool_verdict WANT_NODES SERVICES < "service|state|health" lines
# Prints ok, monitoring (only a monitoring service is not ready) or app.
pool_verdict() {
  local want="$1" services="$2" app_ok=1 mon_ok=1 service state health count
  local lines
  lines=$(cat)
  for service in $services; do
    local ready=1
    count=0
    while IFS='|' read -r s state health; do
      [ "$s" = "$service" ] || continue
      count=$((count + 1))
      if [ "$state" != running ] || { [ -n "$health" ] && [ "$health" != healthy ]; }; then
        ready=0
      fi
    done <<<"$lines"
    [ "$count" -gt 0 ] || ready=0
    if [ "$service" = "$SERVICE" ] && [ "$count" -ne "$want" ]; then
      ready=0
    fi
    if [ "$ready" -eq 0 ]; then
      case " $MONITORING_SERVICES " in
        *" $service "*) mon_ok=0 ;;
        *) app_ok=0 ;;
      esac
    fi
  done
  if [ "$app_ok" -eq 0 ]; then
    echo app
  elif [ "$mon_ok" -eq 0 ]; then
    echo monitoring
  else
    echo ok
  fi
}

# roll_order TOTAL_KB CAPS_BYTES NODE_BYTES RUNNING_NODES
# Prints add-first, stop-first or refuse.
roll_order() {
  local total_bytes=$(($1 * 1024))
  if [ $(($2 + $3)) -le "$total_bytes" ]; then
    echo add-first
  elif [ "$4" -ge 2 ] && [ "$2" -le "$total_bytes" ]; then
    echo stop-first
  else
    echo refuse
  fi
}

mem_total_kb() {
  if [ -n "${POOL_MEM_TOTAL_KB:-}" ]; then
    echo "$POOL_MEM_TOTAL_KB"
  else
    awk '/^MemTotal:/ {print $2}' /proc/meminfo
  fi
}

# usage_bytes "12.5MiB" - the bytes of one `docker stats` memory value.
usage_bytes() {
  awk -v v="$1" 'BEGIN {
    n = v + 0; u = v; sub(/^[0-9.]+/, "", u)
    m["B"] = 1; m["kB"] = 1000; m["KiB"] = 1024; m["MB"] = 1e6; m["MiB"] = 1048576
    m["GB"] = 1e9; m["GiB"] = 1073741824
    if (!(u in m)) exit 1
    printf "%d\n", n * m[u]
  }'
}

# The memory of the running containers of the host: the cap of each, or the
# current use of a container with no cap (it has no bound, so warn).
host_caps_bytes() {
  local sum=0 id name cap use
  while read -r id name cap; do
    if [ "$cap" -eq 0 ]; then
      use=$(docker stats --no-stream --format '{{.MemUsage}}' "$id" | awk '{print $1}')
      cap=$(usage_bytes "$use") || die "cannot read the memory use '$use' of container ${name#/}"
      echo "warning: container ${name#/} has no memory cap; counted at its current use, $use" >&2
    fi
    sum=$((sum + cap))
  done < <(docker ps -q | xargs -r docker inspect -f '{{.Id}} {{.Name}} {{.HostConfig.Memory}}')
  echo "$sum"
}

node_cap_bytes() {
  local cap
  cap=$(docker compose config | awk -v s="  $SERVICE:" '
    /^  [^ ]/ { inside = ($0 == s) }
    inside && /^    mem_limit:/ { gsub(/"/, "", $2); print $2 }')
  case "$cap" in
    '' | *[!0-9]*) die "the $SERVICE service has no mem_limit in the compose file" ;;
    *) echo "$cap" ;;
  esac
}

running_nodes() { docker compose ps -q "$SERVICE" | grep -c . || true; }

# Prints the order of the next add (see roll_order).
next_order() {
  local total caps node running order
  # A command substitution does not inherit `set -e`, so a die inside one
  # ends only that subshell.
  total=$(mem_total_kb) || exit 1
  caps=$(host_caps_bytes) || exit 1
  node=$(node_cap_bytes) || exit 1
  running=$(running_nodes) || exit 1
  order=$(roll_order "$total" "$caps" "$node" "$running")
  echo "memory: caps $((caps / 1048576)) MiB + node $((node / 1048576)) MiB, host $((total / 1024)) MiB, $running nodes: $order" >&2
  echo "$order"
}

want_nodes() {
  local n
  n=$(docker compose config "$SERVICE" | sed -n 's/^ *replicas: *//p' | head -n 1)
  case "$n" in
    '' ) echo 1 ;;
    *[!0-9]* | 0) die "the replicas of $SERVICE must be a positive number, got '$n'" ;;
    *) echo "$n" ;;
  esac
}

want_hash() { docker compose config --hash "$SERVICE" | awk '{print $2}'; }

want_image() {
  local name
  name=$(docker compose config --images "$SERVICE" | head -n 1)
  docker image inspect -f '{{.Id}}' "$name"
}

nodes() { docker compose ps -a -q "$SERVICE"; }

node_info() {
  docker inspect -f '{{index .Config.Labels "com.docker.compose.config-hash"}} {{.Image}} {{.State.Status}}' "$1"
}

node_name() { docker inspect -f '{{.Name}}' "$1" | sed 's|^/||'; }

wait_node_healthy() {
  local id="$1" waited=0 status
  while [ "$waited" -lt "$NODE_HEALTH_TIMEOUT" ]; do
    status=$(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$id")
    case "$status" in
      'running healthy') return 0 ;;
      *unhealthy) break ;;
    esac
    sleep "$POLL_SECONDS"
    waited=$((waited + POLL_SECONDS))
  done
  echo "node $(node_name "$id") is '$status' after ${waited}s; its last log lines:" >&2
  docker logs --tail 40 "$id" >&2 || true
  return 1
}

retire_node() {
  local id="$1"
  echo "stopping node $(node_name "$id")"
  docker stop "$id" >/dev/null
  docker rm "$id" >/dev/null
}

# Adds one fresh node and prints its id, or removes it and fails.
add_node() {
  local before after id
  before=$(nodes | sort)
  docker compose up -d --no-deps --no-recreate --scale "$SERVICE=$(($(printf '%s\n' "$before" | grep -c .) + 1))" "$SERVICE" >&2
  after=$(nodes | sort)
  id=$(comm -13 <(printf '%s\n' "$before") <(printf '%s\n' "$after") | grep . | head -n 1) ||
    die "compose started no new $SERVICE node"
  echo "started node $(node_name "$id"), waiting until it is healthy" >&2
  if ! wait_node_healthy "$id"; then
    retire_node "$id" >&2
    return 1
  fi
  sleep "$BALANCER_WAIT_SECONDS"
  echo "$id"
}

cmd_roll() {
  local want hash image id info order fresh=0 stale=()
  want=$(want_nodes)
  hash=$(want_hash)
  image=$(want_image)
  for id in $(nodes); do
    info=$(node_info "$id")
    # shellcheck disable=SC2086
    if node_is_fresh $info "$hash" "$image" && [ "$fresh" -lt "$want" ]; then
      fresh=$((fresh + 1))
    else
      stale+=("$id")
    fi
  done
  log "roll $SERVICE: $want wanted, $fresh fresh, ${#stale[@]} to replace"

  for id in ${stale[@]+"${stale[@]}"}; do
    if [ "$fresh" -ge "$want" ]; then
      retire_node "$id"
      continue
    fi
    order=$(next_order)
    case "$order" in
      add-first)
        add_node >/dev/null || die "a new $SERVICE node did not become healthy; the old nodes still serve"
        retire_node "$id"
        ;;
      stop-first)
        retire_node "$id"
        add_node >/dev/null || die "a new $SERVICE node did not become healthy; the pool serves on one node less"
        ;;
      *) die "the memory of the host has no room for one more $SERVICE node, and fewer than 2 nodes run" ;;
    esac
    fresh=$((fresh + 1))
  done
  while [ "$fresh" -lt "$want" ]; do
    order=$(next_order)
    [ "$order" = add-first ] || die "the memory of the host has no room for one more $SERVICE node"
    add_node >/dev/null || die "a new $SERVICE node did not become healthy"
    fresh=$((fresh + 1))
  done
  log "roll $SERVICE: done, $(nodes | grep -c .) nodes"
}

cmd_up() {
  local others
  others=$(docker compose config --services | grep -vx "$SERVICE" | tr '\n' ' ')
  log "start $others"
  # Bounded so the caller, not the SSH client, decides what a slow start
  # means. The `|| echo` keeps `set -e` from ending the run at the timeout.
  # shellcheck disable=SC2086
  timeout 300 docker compose up -d --no-deps --remove-orphans $others ||
    echo "up -d did not return in 300s - continuing"
  cmd_roll
}

pool_state() { docker compose ps -a --format '{{.Service}}|{{.State}}|{{.Health}}'; }

# wait_pool SERVICES WANT - prints the last verdict.
wait_pool() {
  local services="$1" want="$2" waited=0 verdict
  while :; do
    verdict=$(pool_state | pool_verdict "$want" "$services")
    if [ "$verdict" = ok ] || [ "$waited" -ge "$POOL_HEALTH_TIMEOUT" ]; then
      echo "$verdict"
      return
    fi
    sleep "$POLL_SECONDS"
    waited=$((waited + POLL_SECONDS))
  done
}

cmd_health() {
  local services want verdict service
  services=$(docker compose config --services | tr '\n' ' ')
  want=$(want_nodes)
  log "wait until the pool is healthy ($want $SERVICE nodes)"
  verdict=$(wait_pool "$services" "$want")
  if [ "$verdict" = monitoring ]; then
    for service in $MONITORING_SERVICES; do
      case " $services " in
        *" $service "*)
          echo "restarting $service once"
          docker compose restart "$service"
          ;;
      esac
    done
    verdict=$(wait_pool "$services" "$want")
  fi
  docker compose ps -a --format 'table {{.Name}}\t{{.Status}}\t{{.Image}}'
  case "$verdict" in
    ok) echo "pool healthy" ;;
    monitoring)
      echo "the application is healthy, the monitoring is not" >&2
      exit 3
      ;;
    *)
      echo "the pool is not healthy after ${POOL_HEALTH_TIMEOUT}s" >&2
      exit 1
      ;;
  esac
}

self_test() {
  local failed=0 got
  expect() {
    if [ "$2" != "$3" ]; then
      echo "pool: self-test FAILED: $1 (want $2, got $3)" >&2
      failed=1
    fi
  }
  fresh() { if node_is_fresh "$@"; then echo yes; else echo no; fi; }

  expect 'same hash, image, running' yes "$(fresh h i h i running)"
  expect 'env change' no "$(fresh h1 i h2 i running)"
  expect 'new image' no "$(fresh h i1 h i2 running)"
  expect 'exited node' no "$(fresh h i h i exited)"

  local all="db server client prometheus grafana loki log-collector"
  local good='db|running|healthy
server|running|healthy
server|running|healthy
client|running|healthy
prometheus|running|healthy
grafana|running|
loki|running|
log-collector|running|'
  expect 'all healthy' ok "$(pool_verdict 2 "$all" <<<"$good")"
  expect 'one node short' app "$(pool_verdict 3 "$all" <<<"$good")"
  expect 'one node too many' app "$(pool_verdict 1 "$all" <<<"$good")"
  got=$(pool_verdict 2 "$all" <<<"${good/server|running|healthy/server|running|starting}")
  expect 'a starting node' app "$got"
  got=$(pool_verdict 2 "$all" <<<"${good/db|running|healthy/db|exited|}")
  expect 'an exited db' app "$got"
  got=$(pool_verdict 2 "$all" <<<"${good/grafana|running|/grafana|running|unhealthy}")
  expect 'grafana unhealthy' monitoring "$got"
  got=$(pool_verdict 2 "$all" <<<"$(grep -v '^prometheus' <<<"$good")")
  expect 'no prometheus container' monitoring "$got"
  got=$(pool_verdict 2 "$all" <<<"${good/log-collector|running|/log-collector|exited|}")
  expect 'an exited log collector' monitoring "$got"
  got=$(pool_verdict 2 "$all" <<<"$(grep -v '^client' <<<"$good")")
  expect 'no client container' app "$got"
  got=$(pool_verdict 2 "$all" <<<"${good/grafana|running|/grafana|running|unhealthy}
db|running|unhealthy")
  expect 'monitoring and app down' app "$got"

  local mib=1048576
  # The intl host of 2026-12-05: 3916 MiB, caps of 3552 MiB, a node of 384 MiB.
  expect 'room for one more node' add-first "$(roll_order $((4096 * 1024)) $((3552 * mib)) $((384 * mib)) 2)"
  expect 'no room, two nodes run' stop-first "$(roll_order $((3916 * 1024)) $((3552 * mib)) $((384 * mib)) 2)"
  expect 'no room, one node runs' refuse "$(roll_order $((3916 * 1024)) $((3552 * mib)) $((384 * mib)) 1)"
  expect 'the caps alone do not fit' refuse "$(roll_order $((3000 * 1024)) $((3552 * mib)) $((384 * mib)) 2)"
  expect 'an exact fit' add-first "$(roll_order $((3936 * 1024)) $((3552 * mib)) $((384 * mib)) 2)"
  expect 'use in MiB' 13107200 "$(usage_bytes 12.5MiB)"
  expect 'use in GiB' 1610612736 "$(usage_bytes 1.5GiB)"
  expect 'use in kB' 512000 "$(usage_bytes 512kB)"
  expect 'an unknown unit' fail "$(usage_bytes 3XB || echo fail)"

  [ "$failed" -eq 0 ] || exit 1
  echo "pool: self-test OK"
}

case "${1:-}" in
  up) cmd_up ;;
  roll) cmd_roll ;;
  health) cmd_health ;;
  host-mem) host_caps_bytes ;;
  --self-test) self_test ;;
  *) die "usage: $0 {up|roll|health|host-mem|--self-test}" ;;
esac
