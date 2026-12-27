#!/usr/bin/env bash
set -euo pipefail

server_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
target="${1:-root@46.28.65.210}"
context="$(mktemp -d)"
trap 'rm -rf -- "$context"' EXIT

node "$server_dir/scripts/export-city.mjs" "$server_dir/.." "$context/.generated"
mkdir "$context/test"
cp "$server_dir/deploy/Dockerfile" "$context/"
cp "$server_dir"/{package.json,package-lock.json,tsconfig.json} "$context/"
cp -R "$server_dir/src" "$context/"
cp "$server_dir"/test/*.test.ts "$context/test/"

deploy="$(cat <<'REMOTE'
set -euo pipefail

exec 9>/run/lock/kuzmata-backend-deploy.lock
flock 9

context="$(mktemp -d /tmp/kuzmata-backend.XXXXXXXX)"
name=kuzmata-backend
image="$name:${context##*.}"
previous=
switching=false

cleanup() {
  result=$?
  if "$switching"; then
    docker rm -f "$name" >/dev/null 2>&1 || true
    if [[ -n "$previous" ]]; then
      if docker rename "$previous" "$name" && docker start "$name" >/dev/null; then
        echo 'Previous KuzmaTA container restored.' >&2
      else
        echo "Could not restore $previous." >&2
      fi
    fi
  fi
  rm -rf -- "$context"
  exit "$result"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

tar -xzf - -C "$context"
docker build --tag "$image" "$context"

if docker container inspect "$name" >/dev/null 2>&1; then
  previous="$name-previous-${context##*.}"
  docker rename "$name" "$previous"
fi
switching=true
if [[ -n "$previous" ]]; then
  docker stop "$previous" >/dev/null
fi

docker run -d --name "$name" --init --restart unless-stopped \
  --log-driver local --publish 127.0.0.1:2567:2567 "$image" >/dev/null

for (( attempt = 0; attempt < 30; attempt++ )); do
  if city="$(curl --fail --silent --max-time 1 http://127.0.0.1:2567/city)"; then
    switching=false
    if [[ -n "$previous" ]]; then
      docker rm "$previous" >/dev/null
    fi
    printf '%s\n' "$city"
    exit 0
  fi
  sleep 1
done

docker logs --tail 50 "$name" >&2
echo 'KuzmaTA did not become ready.' >&2
exit 1
REMOTE
)"

remote_command="$(printf 'bash -c %q' "$deploy")"
tar -czf - -C "$context" . |
  ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -- "$target" "$remote_command"
