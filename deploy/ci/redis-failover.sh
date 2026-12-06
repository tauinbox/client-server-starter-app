#!/usr/bin/env bash
#
# The failover drill of Redis in the CI pool (deploy/ci/compose.yml). The
# server nodes take REDIS_URL=redis-sentinel://redis-sentinel?name=nexus, so
# they ask the sentinel for the master. The drill starts a replica of redis,
# sends a steady load to the readiness route through the balancer (it pings
# Redis, and the rate limit of each request runs a script in Redis), stops
# redis, and prints the time to the promote and to the first ready answer.
# Then a second load must get 200 for each request, the promoted replica must
# run the rate limit scripts of that load (a node that lost Redis counts in
# memory and sends none), and both nodes must subscribe to the notifications
# bus on it.
#
# The replica follows the address of redis, not its name: when redis stops,
# each lookup of the name blocks the replica for seconds, the sentinel sees it
# go down and up, and it does not promote it.
#
#   deploy/ci/redis-failover.sh <OUT_DIR of deploy/ci/write-env.sh>
#
# Load shell.env of OUT_DIR first. Each loop has a time limit.
set -euo pipefail

[ $# -eq 1 ] || {
  echo "usage: $0 <out dir>" >&2
  exit 2
}
out="$1"

url=http://127.0.0.1:18080/api/health/ready
replica=nexus-pool-ci-redis-replica
recovery_limit_s=60
bus_channel=nexus:sse:push:0

now_ms() { date +%s%3N; }

ready() {
  node -e '
    fetch(process.argv[1], { signal: AbortSignal.timeout(2000) })
      .then((r) => process.exit(r.status === 200 ? 0 : 1), () => process.exit(1));
  ' "$url"
}

sentinel() { docker compose exec -T redis-sentinel redis-cli -p 26379 "$@"; }

# wait_for SECONDS MESSAGE COMMAND...: runs COMMAND each second until it
# succeeds, or fails the drill with MESSAGE.
wait_for() {
  local limit="$1" message="$2" deadline
  shift 2
  deadline=$((SECONDS + limit))
  until "$@"; do
    if [ "$SECONDS" -ge "$deadline" ]; then
      echo "::error::$message"
      return 1
    fi
    sleep 1
  done
}

eval_calls() {
  docker exec "$replica" redis-cli info commandstats |
    awk -F'[:=,]' '/^cmdstat_eval(sha)?:/ { calls += $3 } END { print calls + 0 }'
}

replica_streams() {
  docker exec "$replica" redis-cli info replication | grep -q '^master_link_status:up'
}
sentinel_sees_replica() { sentinel info sentinel | grep -q 'slaves=1,'; }
replica_is_master() { sentinel sentinel get-master-addr-by-name nexus | grep -qx "$replica_ip"; }

master=$(docker compose ps -q redis)
image=$(docker inspect -f '{{.Config.Image}}' "$master")
network=$(docker inspect -f '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}' "$master" | awk '{print $1}')
master_ip=$(docker inspect -f "{{(index .NetworkSettings.Networks \"$network\").IPAddress}}" "$master")

docker run -d --name "$replica" --network "$network" "$image" \
  redis-server --replicaof "$master_ip" 6379 \
  --maxmemory 72mb --maxmemory-policy noeviction > /dev/null
replica_ip=$(docker inspect -f "{{(index .NetworkSettings.Networks \"$network\").IPAddress}}" "$replica")

wait_for 60 "the replica did not stream from redis in 60 s" replica_streams
wait_for 60 "the sentinel did not find the replica in 60 s" sentinel_sees_replica
echo "replica $replica_ip streaming from redis $master_ip"

stop="$out/redis-failover.stop"
rm -f "$stop"
node scripts/pool-load.mjs "$url" "$stop" > "$out/redis-failover.log" 2>&1 &
load=$!
sleep 3

stopped=$(now_ms)
docker compose stop -t 1 redis
if ! wait_for 60 "the sentinel did not promote the replica in 60 s" replica_is_master; then
  touch "$stop"
  wait "$load" || true
  docker compose logs --no-color --tail 50 redis-sentinel
  exit 1
fi
promoted=$(now_ms)

deadline=$((SECONDS + recovery_limit_s))
until ready; do
  if [ "$SECONDS" -ge "$deadline" ]; then
    echo "::error::no ready answer ${recovery_limit_s} s after the promote"
    touch "$stop"
    wait "$load" || true
    cat "$out/redis-failover.log"
    exit 1
  fi
  sleep 0.2
done
recovered=$(now_ms)

sleep 3
touch "$stop"
wait "$load" || true
echo "load during the failover (failures expected while no master answers):"
cat "$out/redis-failover.log"
echo "failover: redis stopped and the replica promoted in $((promoted - stopped)) ms;" \
  "ready $((recovered - promoted)) ms after the promote"

before=$(eval_calls)
echo "load after the failover:"
stop="$out/redis-after-failover.stop"
rm -f "$stop"
node scripts/pool-load.mjs "$url" "$stop" > "$out/redis-after-failover.log" 2>&1 &
load=$!
sleep 5
touch "$stop"
status=0
wait "$load" || status=$?
cat "$out/redis-after-failover.log"
after=$(eval_calls)
subscribers=$(docker exec "$replica" redis-cli pubsub numsub "$bus_channel" | sed -n 2p)
echo "rate limit scripts on the promoted replica: $((after - before)); bus subscribers: $subscribers"

if [ "$status" -ne 0 ]; then
  echo "::error::a request failed after the failover"
  exit 1
fi
if [ "$after" -le "$before" ]; then
  echo "::error::the nodes did not run the rate limit script on the promoted replica"
  exit 1
fi
if [ "$subscribers" != 2 ]; then
  echo "::error::want 2 nodes on the bus channel of the promoted replica, got $subscribers"
  exit 1
fi
