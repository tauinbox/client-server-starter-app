#!/usr/bin/env bash
#
# The failover drill of Postgres in the CI pool (deploy/ci/compose.yml). The
# server nodes take the host list `db,db-replica` (DB_HOST of compose.yml), so
# they connect to the host that accepts writes. Between the stop of `db` and
# the promote, a node finds `db` gone and the replica read-only, so the drill
# runs both refusals of the host list. The drill starts a streaming
# replica of `db` with the network alias `db-replica`, sends a steady load to
# the readiness route (it reads both data sources) through the balancer, stops
# `db`, promotes the replica, and prints the answers of the load and the time
# from the promote to the first ready answer. Then a second load must get 200
# for each request: the nodes write to the promoted replica.
#
#   deploy/ci/postgres-failover.sh <OUT_DIR of deploy/ci/write-env.sh>
#
# Load shell.env of OUT_DIR first. Each loop has a time limit.
set -euo pipefail

[ $# -eq 1 ] || {
  echo "usage: $0 <out dir>" >&2
  exit 2
}
out="$1"
set -a
# shellcheck disable=SC1091
. "$out/pool.env"
set +a

url=http://127.0.0.1:18080/api/health/ready
replica=nexus-pool-ci-db-replica
recovery_limit_s=60

now_ms() { date +%s%3N; }

ready() {
  node -e '
    fetch(process.argv[1], { signal: AbortSignal.timeout(2000) })
      .then((r) => process.exit(r.status === 200 ? 0 : 1), () => process.exit(1));
  ' "$url"
}

# Runs pool-load.mjs for $2 seconds into $1.log and returns its exit code.
load_for() {
  local name="$1" seconds="$2" stop="$out/$1.stop" pid status=0
  rm -f "$stop"
  node scripts/pool-load.mjs "$url" "$stop" > "$out/$name.log" 2>&1 &
  pid=$!
  sleep "$seconds"
  touch "$stop"
  wait "$pid" || status=$?
  cat "$out/$name.log"
  return "$status"
}

db=$(docker compose ps -q db)
image=$(docker inspect -f '{{.Config.Image}}' "$db")
network=$(docker inspect -f '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}' "$db" | awk '{print $1}')

docker compose exec -T db sh -c \
  'echo "host replication all all scram-sha-256" >> "$PGDATA/pg_hba.conf"'
docker compose exec -T db psql -U "$DB_USER" -d "$DB_NAME" -tAc 'SELECT pg_reload_conf()' > /dev/null

docker run -d --name "$replica" --network "$network" --network-alias db-replica \
  --user postgres -e PGPASSWORD="$DB_PASSWORD" --entrypoint sh "$image" -c \
  'pg_basebackup -h db -U "$0" -D /tmp/replica -R -X stream && chmod 700 /tmp/replica && exec postgres -D /tmp/replica' \
  "$DB_USER" > /dev/null

deadline=$((SECONDS + 60))
until [ "$(docker exec "$replica" psql -U "$DB_USER" -d "$DB_NAME" -tAc 'SELECT pg_is_in_recovery()' 2>/dev/null)" = t ]; do
  if [ "$SECONDS" -ge "$deadline" ]; then
    echo "::error::the replica did not start streaming in 60 s"
    docker logs --tail 50 "$replica"
    exit 1
  fi
  sleep 1
done
echo "replica streaming from db"

stop="$out/failover.stop"
rm -f "$stop"
node scripts/pool-load.mjs "$url" "$stop" > "$out/failover.log" 2>&1 &
load=$!
sleep 3

stopped=$(now_ms)
docker compose stop -t 5 db
docker exec "$replica" psql -U "$DB_USER" -d "$DB_NAME" -tAc 'SELECT pg_promote()' > /dev/null
promoted=$(now_ms)

deadline=$((SECONDS + recovery_limit_s))
until ready; do
  if [ "$SECONDS" -ge "$deadline" ]; then
    echo "::error::no ready answer ${recovery_limit_s} s after the promote"
    touch "$stop"
    wait "$load" || true
    cat "$out/failover.log"
    exit 1
  fi
  sleep 0.2
done
recovered=$(now_ms)

sleep 3
touch "$stop"
wait "$load" || true
echo "load during the failover (failures expected while no host accepts writes):"
cat "$out/failover.log"
echo "failover: db stopped and the replica promoted in $((promoted - stopped)) ms;" \
  "ready $((recovered - promoted)) ms after the promote"

echo "load after the failover:"
load_for after-failover 5
