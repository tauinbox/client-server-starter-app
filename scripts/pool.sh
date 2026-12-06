#!/usr/bin/env bash
#
# Start the containers of one pool and replace its server nodes one at a time
# (doc/architecture.md 12.8, MR-26).
#
#   scripts/pool.sh up        start every service but the server, then roll
#   scripts/pool.sh roll      replace each stale server node, one at a time
#   scripts/pool.sh health    wait until every container of the pool is healthy
#   scripts/pool.sh host-mem  print the memory of the running containers that a roll counts
#   scripts/pool.sh seen      fail when the monitoring does not see each server node
#   scripts/pool.sh --self-test
#
# Run it in the folder of docker-compose.yml with the env of the pool loaded
# (the deploy workflows evaluate `scripts/cell.sh env <region>` first).
#
# Each command but --self-test first reads the subnets of the proxy network
# into PROXY_SUBNET, which the compose default of TRUSTED_PROXIES trusts, and
# fails when the network does not exist or has no subnet. It writes the value
# into the env file of compose, so a hand-run compose command agrees. health
# fails when a running node does not trust each of those subnets (unless
# TRUSTED_PROXIES is set by hand).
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
# The monitoring also counts as unhealthy while it does not see each node:
# Prometheus has no target with up=1 at an address of the node, or the log
# store has no line of the node since it started. Each of the two checks runs
# only when the pool composes its services (the CI pool has no Prometheus and
# no Grafana).
#
set -euo pipefail

SERVICE=server
MONITORING_SERVICES="prometheus grafana loki log-collector"
# deploy/caddy/cell.caddy re-reads the nodes every 2 s; wait twice as long.
BALANCER_WAIT_SECONDS="${BALANCER_WAIT_SECONDS:-4}"
NODE_HEALTH_TIMEOUT="${NODE_HEALTH_TIMEOUT:-150}"
POOL_HEALTH_TIMEOUT="${POOL_HEALTH_TIMEOUT:-120}"
# Prometheus reads the nodes from DNS every 15 s and scrapes every 15 s.
SEEN_TIMEOUT="${SEEN_TIMEOUT:-90}"
POLL_SECONDS="${POLL_SECONDS:-3}"
# The retention of monitoring/loki/loki.yaml (14 days).
LOG_RETENTION_SECONDS=1209600

log() { printf '\n==> %s\n' "$*"; }
die() {
  printf '\nERROR: %s\n' "$*" >&2
  exit 1
}

# proxy_network_name < "docker compose config" - the name of the network
# that the compose file calls `proxy`.
proxy_network_name() {
  awk '
    /^networks:/ { top = 1; next }
    top && /^[^ ]/ { top = 0 }
    top && /^  proxy:/ { proxy = 1; next }
    proxy && /^  [^ ]/ { proxy = 0 }
    proxy && /^    name:/ { print $2; exit }'
}

# subnet_list < one subnet a line - the subnets joined with commas.
subnet_list() { awk 'NF { s = s (s ? "," : "") $1 } END { print s }'; }

# The compose default of TRUSTED_PROXIES trusts loopback and PROXY_SUBNET.
# Read it from the network, so the trusted list is always the network of the
# proxy: a value that missed the proxy would give every client the address
# of the proxy, and one rate limit.
export_proxy_subnet() {
  local network subnets
  network=$(docker compose config | proxy_network_name)
  [ -n "$network" ] || die "the compose file names no proxy network"
  subnets=$(docker network inspect -f '{{range .IPAM.Config}}{{println .Subnet}}{{end}}' "$network") ||
    die "no network $network: create it first (scripts/cell.sh provision)"
  PROXY_SUBNET=$(subnet_list <<<"$subnets")
  [ -n "$PROXY_SUBNET" ] || die "the network $network has no subnet"
  export PROXY_SUBNET
  persist_proxy_subnet
}

# The env file that compose reads for interpolation; the last one wins.
compose_env_file() {
  local files="${COMPOSE_ENV_FILES:-.env}"
  printf '%s' "${files##*,}"
}

# Writes PROXY_SUBNET into that file, so a `docker compose` command run by
# hand composes the same trusted list as this script.
persist_proxy_subnet() {
  local file tmp
  file=$(compose_env_file)
  [ "$(sed -n 's/^PROXY_SUBNET=//p' "$file" 2>/dev/null | tail -n 1)" != "$PROXY_SUBNET" ] || return 0
  tmp="$file.tmp.$$"
  {
    grep -v '^PROXY_SUBNET=' "$file" 2>/dev/null || true
    printf 'PROXY_SUBNET=%s\n' "$PROXY_SUBNET"
  } >"$tmp"
  chmod 600 "$tmp"
  mv "$tmp" "$file"
}

# trusts_subnets TRUSTED_PROXIES SUBNETS - yes when the comma list of the
# node names each subnet.
trusts_subnets() {
  local subnet
  for subnet in ${2//,/ }; do
    case ",$1," in
      *",$subnet,"*) ;;
      *)
        echo no
        return 0
        ;;
    esac
  done
  echo yes
}

# untrusting_nodes - each server node that does not trust every subnet of
# the proxy network: one started with another TRUSTED_PROXIES would read the
# address of the proxy as the client of every request.
untrusting_nodes() {
  local id trusted
  for id in $(docker compose ps -q "$SERVICE"); do
    trusted=$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$id" | sed -n 's/^TRUSTED_PROXIES=//p')
    [ "$(trusts_subnets "$trusted" "$PROXY_SUBNET")" = yes ] ||
      echo "$(node_name "$id"): TRUSTED_PROXIES=$trusted does not name $PROXY_SUBNET"
  done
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

urlencode() {
  local s="$1" out="" c i
  for ((i = 0; i < ${#s}; i++)); do
    c=${s:i:1}
    case "$c" in
      [a-zA-Z0-9.~_-]) out+="$c" ;;
      *) out+=$(printf '%%%02X' "'$c") ;;
    esac
  done
  printf '%s' "$out"
}

# up_addresses < the JSON of a Prometheus query of `up` - the address of each
# target that answers (value "1").
up_addresses() {
  { grep -o '"instance":"[^"]*"[^]]*\]' || true; } |
    sed -n 's/^"instance":"\([^"]*\):[0-9]*".*,"1"\]$/\1/p'
}

# has_sample < the JSON of a Loki query - yes when the result holds a sample.
has_sample() { if grep -q '"result":\[{'; then echo yes; else echo no; fi; }

# log_window AGE_SECONDS - the seconds that the log query looks back: the age
# of the node and one minute, at most the retention of the log store.
log_window() {
  local window=$(($1 + 60))
  [ "$window" -le "$LOG_RETENTION_SECONDS" ] || window=$LOG_RETENTION_SECONDS
  echo "$window"
}

composes() {
  case " $(docker compose config --services | tr '\n' ' ') " in
    *" $1 "*) return 0 ;;
    *) return 1 ;;
  esac
}

node_addresses() { docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' "$1"; }

node_age() {
  local started
  started=$(docker inspect -f '{{.State.StartedAt}}' "$1")
  echo $(($(date +%s) - $(date -d "$started" +%s)))
}

# Prints one line for each server node that the monitoring does not see.
unseen_nodes() {
  local scrape=0 logs=0 targets="" id name addr seen query
  composes prometheus && scrape=1
  composes grafana && composes loki && logs=1
  if [ "$scrape" -eq 1 ]; then
    targets=$(docker compose exec -T prometheus wget -qO- \
      "http://127.0.0.1:9090/api/v1/query?query=$(urlencode 'up{job="nestjs-server"}')" | up_addresses) || targets=""
  fi
  for id in $(docker compose ps -q "$SERVICE"); do
    name=$(node_name "$id")
    if [ "$scrape" -eq 1 ]; then
      seen=no
      for addr in $(node_addresses "$id"); do
        if grep -qxF "$addr" <<<"$targets"; then seen=yes; fi
      done
      [ "$seen" = yes ] || echo "$name: Prometheus has no target with up=1 at its address"
    fi
    if [ "$logs" -eq 1 ]; then
      # The fluentd log driver sends the container name with its leading slash.
      query=$(printf 'count_over_time({service="server"} | node="/%s" [%ss])' "$name" "$(log_window "$(node_age "$id")")")
      seen=$(docker compose exec -T grafana wget -qO- \
        "http://loki:3100/loki/api/v1/query?query=$(urlencode "$query")" | has_sample) || seen=no
      [ "$seen" = yes ] || echo "$name: the log store has no line of it since it started"
    fi
  done
}

# Waits until the monitoring sees each node; prints what it does not see at
# the timeout and fails.
wait_seen() {
  local waited=0 unseen
  while :; do
    unseen=$(unseen_nodes)
    [ -n "$unseen" ] || return 0
    if [ "$waited" -ge "$SEEN_TIMEOUT" ]; then
      echo "$unseen" >&2
      return 1
    fi
    sleep "$POLL_SECONDS"
    waited=$((waited + POLL_SECONDS))
  done
}

# wait_pool SERVICES WANT - prints the last verdict. A healthy pool whose
# monitoring does not see each node is "monitoring".
wait_pool() {
  local services="$1" want="$2" waited=0 verdict
  while :; do
    verdict=$(pool_state | pool_verdict "$want" "$services")
    if [ "$verdict" = ok ] || [ "$waited" -ge "$POOL_HEALTH_TIMEOUT" ]; then
      break
    fi
    sleep "$POLL_SECONDS"
    waited=$((waited + POLL_SECONDS))
  done
  if [ "$verdict" = ok ] && ! wait_seen; then
    verdict=monitoring
  fi
  echo "$verdict"
}

want_trusted() {
  docker compose config "$SERVICE" | sed -n 's/^ *TRUSTED_PROXIES: *//p' | head -n 1
}

cmd_health() {
  local services want verdict service untrusting
  if [ "$(trusts_subnets "$(want_trusted)" "$PROXY_SUBNET")" = yes ]; then
    untrusting=$(untrusting_nodes)
    [ -z "$untrusting" ] || die "a $SERVICE node does not trust the proxy network (run scripts/pool.sh roll):
$untrusting"
  else
    log "TRUSTED_PROXIES is set by hand, so the trust of the proxy network is not checked"
  fi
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

  # The answers of the intl host (Prometheus) and of Loki 3.7.11, 2026-12-05.
  local up='{"status":"success","data":{"resultType":"vector","result":[{"metric":{"__name__":"up","instance":"172.19.0.7:3000","job":"nestjs-server"},"value":[1796496414.071,"1"]},{"metric":{"__name__":"up","instance":"172.19.0.8:3000","job":"nestjs-server"},"value":[1796496414.071,"0"]}]}}'
  expect 'the target that answers' 172.19.0.7 "$(up_addresses <<<"$up")"
  expect 'no target' '' "$(up_addresses <<<'{"status":"success","data":{"resultType":"vector","result":[]}}')"
  expect 'a log sample' yes "$(has_sample <<<'{"status":"success","data":{"resultType":"vector","result":[{"metric":{"node":"/nexus-server-7"},"value":[1796496529.029,"1"]}],"stats":{}}}')"
  expect 'no log sample' no "$(has_sample <<<'{"status":"success","data":{"resultType":"vector","result":[],"stats":{}}}')"
  expect 'an empty answer' no "$(has_sample </dev/null)"
  expect 'the query encoding' 'count_over_time%28%7Bservice%3D%22server%22%7D%20%7C%20node%3D%22%2Fnexus-server-7%22%20%5B60s%5D%29' \
    "$(urlencode 'count_over_time({service="server"} | node="/nexus-server-7" [60s])')"
  local config='services:
  server:
    networks:
      proxy:
        aliases:
          - nexus-intl-server
networks:
  default:
    name: nexus_default
  proxy:
    name: nexus-intl-proxy
    external: true
volumes:
  data:
    name: nexus_data'
  expect 'the proxy network' nexus-intl-proxy "$(proxy_network_name <<<"$config")"
  expect 'no proxy network' '' "$(proxy_network_name <<<"${config/  proxy:
    name: nexus-intl-proxy/  other:
    name: x}")"
  expect 'one subnet' 172.18.0.0/16 "$(subnet_list <<<'172.18.0.0/16
')"
  expect 'IPv4 and IPv6' 172.18.0.0/16,fd00::/64 "$(subnet_list <<<'172.18.0.0/16
fd00::/64
')"
  expect 'no subnet' '' "$(subnet_list <<<'')"
  expect 'trusts the subnet' yes "$(trusts_subnets loopback,172.18.0.0/16 172.18.0.0/16)"
  expect 'trusts both subnets' yes "$(trusts_subnets loopback,172.18.0.0/16,fd00::/64 172.18.0.0/16,fd00::/64)"
  expect 'misses one subnet' no "$(trusts_subnets loopback,172.18.0.0/16 172.18.0.0/16,fd00::/64)"
  expect 'loopback only' no "$(trusts_subnets loopback,loopback 172.18.0.0/16)"
  expect 'a wider list is not the subnet' no "$(trusts_subnets loopback,uniquelocal 172.18.0.0/16)"
  expect 'a prefix of the subnet' no "$(trusts_subnets loopback,172.18.0.0/1 172.18.0.0/16)"
  expect 'the env file' .env "$(COMPOSE_ENV_FILES='' compose_env_file)"
  expect 'the last env file' b.env "$(COMPOSE_ENV_FILES=a.env,b.env compose_env_file)"
  local envdir
  envdir=$(mktemp -d)
  printf 'A=1\nPROXY_SUBNET=10.0.0.0/24\nB=2\n' >"$envdir/e"
  (cd "$envdir" && COMPOSE_ENV_FILES=e PROXY_SUBNET=172.18.0.0/16 persist_proxy_subnet)
  expect 'the persisted subnet' 'A=1
B=2
PROXY_SUBNET=172.18.0.0/16' "$(cat "$envdir/e")"
  rm -rf "$envdir"

  expect 'a young node' 75 "$(log_window 15)"
  expect 'a node older than the retention' 1209600 "$(log_window 2000000)"

  [ "$failed" -eq 0 ] || exit 1
  echo "pool: self-test OK"
}

case "${1:-}" in
  up | roll | health | host-mem | seen) export_proxy_subnet ;;
esac

case "${1:-}" in
  up) cmd_up ;;
  roll) cmd_roll ;;
  health) cmd_health ;;
  host-mem) host_caps_bytes ;;
  seen)
    unseen=$(unseen_nodes)
    [ -z "$unseen" ] || die "the monitoring does not see each node:
$unseen"
    echo "the monitoring sees each of the $(running_nodes) $SERVICE nodes"
    ;;
  --self-test) self_test ;;
  *) die "usage: $0 {up|roll|health|host-mem|seen|--self-test}" ;;
esac
