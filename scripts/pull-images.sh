#!/usr/bin/env bash
#
# Pulls each named image that Docker does not have, with 3 attempts, before a
# CI step starts it. Without it, the step pulls the image once on its first
# use, and one connection reset of the registry fails the job. An image that
# Docker has (the cache of a local run, an image built in the same job) is
# not pulled, so a later `docker run`, `compose run` or `docker build` starts
# it with no registry call.
#
# Usage: bash scripts/pull-images.sh IMAGE...
#        bash scripts/pull-images.sh --self-test
#
set -euo pipefail

ATTEMPTS=3
DELAY="${PULL_IMAGES_DELAY:-5}"

pull_images() {
  local image n
  for image in "$@"; do
    if docker image inspect "$image" > /dev/null 2>&1; then
      echo "pull-images: $image is present"
      continue
    fi
    for ((n = 1; ; n++)); do
      if docker pull -q "$image" > /dev/null; then
        echo "pull-images: $image pulled (attempt $n)"
        break
      fi
      if [ "$n" -ge "$ATTEMPTS" ]; then
        echo "pull-images: FAILED, $image after $ATTEMPTS attempts" >&2
        return 1
      fi
      echo "pull-images: $image attempt $n failed, retry in ${DELAY}s" >&2
      sleep "$DELAY"
    done
  done
}

self_test() {
  local root failures=0
  root="$(mktemp -d)"
  trap 'rm -rf "$root"' RETURN

  # A fake docker: `image inspect` passes for the image in $root/present;
  # `pull` fails the number of times in $root/fails, then passes. Each pull
  # adds a line to $root/pulls.
  mkdir -p "$root/bin"
  cat > "$root/bin/docker" <<'EOF'
#!/usr/bin/env bash
root="$(dirname "$0")/.."
case "$1" in
  image) [ "$3" = "$(cat "$root/present")" ] ;;
  pull)
    echo "$3" >> "$root/pulls"
    left=$(cat "$root/fails")
    [ "$left" -gt 0 ] || exit 0
    echo $((left - 1)) > "$root/fails"
    exit 1 ;;
esac
EOF
  chmod +x "$root/bin/docker"

  # expect NAME WANT_EXIT WANT_PULLS FAILS PRESENT IMAGE...
  expect() {
    local name="$1" want_exit="$2" want_pulls="$3"
    echo "$4" > "$root/fails"
    echo "$5" > "$root/present"
    : > "$root/pulls"
    shift 5
    local got_exit=0 got_pulls
    (PATH="$root/bin:$PATH" DELAY=0 pull_images "$@") > /dev/null 2>&1 || got_exit=$?
    got_pulls=$(grep -c . "$root/pulls" || true)
    if [ "$got_exit" != "$want_exit" ] || [ "$got_pulls" != "$want_pulls" ]; then
      echo "pull-images: self-test FAILED: $name (want exit $want_exit and $want_pulls pulls, got exit $got_exit and $got_pulls pulls)" >&2
      failures=$((failures + 1))
    fi
  }

  expect 'a pull that passes at once' 0 1 0 none a:1
  expect 'a pull that fails twice, then passes' 0 3 2 none a:1
  expect 'a pull that always fails' 1 3 9 none a:1
  expect 'a present image is not pulled' 0 0 9 a:1 a:1
  expect 'a present image beside a missing one' 0 1 0 a:1 a:1 b:1
  expect 'a failed image stops the list' 1 3 9 none a:1 b:1

  if [ "$failures" -gt 0 ]; then return 1; fi
  echo "pull-images: self-test OK"
}

if [ "${1:-}" = --self-test ]; then
  self_test
  exit
fi
[ $# -ge 1 ] || { echo "usage: $0 IMAGE... | --self-test" >&2; exit 2; }
pull_images "$@"
