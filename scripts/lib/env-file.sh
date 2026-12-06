# The read and the write of one key of an env file, for the scripts that
# source this file (cell.sh, pool.sh, sync-prod-env.sh).

# env_value KEY FILE - the last value of KEY in an env file, quotes removed.
env_value() {
  local key="$1" file="$2"
  [ -f "$file" ] || return 0
  sed -n "s/^[[:space:]]*${key}[[:space:]]*=[[:space:]]*//p" "$file" \
    | tail -n 1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'\$/\1/"
}

# set_env_value KEY VALUE FILE - replace each line of KEY in an env file with
# one KEY=VALUE line, and keep every other line. The file is replaced in one
# rename and stays readable by its owner only.
set_env_value() {
  local key="$1" value="$2" file="$3" tmp
  touch "$file"
  tmp="$(mktemp "$file.XXXXXX")"
  chmod 600 "$tmp"
  {
    grep -v "^[[:space:]]*${key}[[:space:]]*=" "$file" || true
    printf '%s=%s\n' "$key" "$value"
  } > "$tmp"
  mv "$tmp" "$file"
}
