#!/usr/bin/env bash
set -euo pipefail

server_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
project="$(cd "$server_dir/.." && pwd)"
target="${1:-root@46.28.65.210}"
context="$(mktemp -d)"
trap 'rm -rf -- "$context"' EXIT

npm --prefix "$project" ci --no-audit --no-fund
KUZMATA_PUBLIC_SERVER= node "$project/multiplayer/build.mjs" "$context/site"
mkdir -p "$context/backend/test"
node "$server_dir/scripts/export-city.mjs" "$project" "$context/backend/.generated"
cp "$server_dir/deploy/Caddyfile" "$context/"
cp "$server_dir/deploy/Dockerfile" "$context/backend/"
cp "$server_dir"/{package.json,package-lock.json,tsconfig.json} "$context/backend/"
cp -R "$server_dir/src" "$context/backend/"
cp "$server_dir"/test/*.test.ts "$context/backend/test/"

deploy="$(cat <<'REMOTE'
set -euo pipefail

exec 9>/run/lock/kuzmata-backend-deploy.lock
flock 9

context="$(mktemp -d /tmp/kuzmata-release.XXXXXXXX)"
release="release-${context##*.}"
name=kuzmata-backend
image="$name:$release"
proxy=kuzmata-caddy
domain=kuzmata.mistapp.io
www=/opt/kuzmata/www
previous_backend=
previous_proxy=
previous_site=
backend_switched=false
proxy_switched=false
site_switched=false
published=false

point_site_at() {
  ln -s "$1" "$www/.next-$release"
  mv -Tf "$www/.next-$release" "$www/current"
}

restore_container() {
  local container="$1" previous="$2"
  docker rm -f "$container" >/dev/null 2>&1 || true
  if [[ -n "$previous" ]]; then
    if docker rename "$previous" "$container" && docker start "$container" >/dev/null; then
      echo "Restored $container." >&2
    else
      echo "Could not restore $previous." >&2
    fi
  fi
}

cleanup() {
  local result=$?
  set +e
  if ! "$published"; then
    rm -f -- "$www/.next-$release"
    if "$site_switched"; then
      if [[ -n "$previous_site" ]]; then
        point_site_at "$previous_site" || echo 'Could not restore the previous frontend.' >&2
      else
        rm -f -- "$www/current"
      fi
    fi
    if "$proxy_switched"; then
      if [[ -f "$context/previous.Caddyfile" ]]; then
        install -m 644 "$context/previous.Caddyfile" "$www/Caddyfile"
      else
        rm -f -- "$www/Caddyfile"
      fi
    fi
    if "$backend_switched"; then
      restore_container "$name" "$previous_backend"
    fi
    if "$proxy_switched"; then
      restore_container "$proxy" "$previous_proxy"
    fi
    if [[ "$(readlink "$www/current")" != "$release" ]]; then
      rm -rf -- "$www/$release"
    fi
  fi
  rm -rf -- "$context"
  exit "$result"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

tar -xzf - -C "$context"
docker build --tag "$image" "$context/backend"
install -d -m 755 "$www"
mv "$context/site" "$www/$release"
chmod 755 "$www/$release"
previous_site="$(readlink "$www/current" || true)"

update_proxy=false
if ! cmp -s "$context/Caddyfile" "$www/Caddyfile" ||
   [[ "$(docker inspect --format '{{.State.Running}}' "$proxy" 2>/dev/null || true)" != true ]]; then
  update_proxy=true
  docker run --rm --entrypoint caddy \
    --volume "$context/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2-alpine \
    validate --config /etc/caddy/Caddyfile --adapter caddyfile
  if [[ -f "$www/Caddyfile" ]]; then
    cp "$www/Caddyfile" "$context/previous.Caddyfile"
  fi
fi

if docker container inspect "$name" >/dev/null 2>&1; then
  docker rename "$name" "$name-previous-$release"
  previous_backend="$name-previous-$release"
fi
backend_switched=true
if [[ -n "$previous_backend" ]]; then
  docker stop "$previous_backend" >/dev/null
fi

docker run -d --name "$name" --init --restart unless-stopped \
  --log-driver local --publish 127.0.0.1:2567:2567 "$image" >/dev/null

city=
for (( attempt = 0; attempt < 30; attempt++ )); do
  if city="$(curl --fail --silent --max-time 1 http://127.0.0.1:2567/city)" && [[ -n "$city" ]]; then
    break
  fi
  sleep 1
done
if [[ -z "$city" ]]; then
  docker logs --tail 50 "$name" >&2
  echo 'KuzmaTA did not become ready.' >&2
  exit 1
fi

site_switched=true
point_site_at "$release"
if "$update_proxy"; then
  if docker container inspect "$proxy" >/dev/null 2>&1; then
    docker rename "$proxy" "$proxy-previous-$release"
    previous_proxy="$proxy-previous-$release"
  fi
  proxy_switched=true
  install -m 644 "$context/Caddyfile" "$www/Caddyfile"
  if [[ -n "$previous_proxy" ]]; then
    docker stop "$previous_proxy" >/dev/null
  fi
  docker run -d --name "$proxy" --restart unless-stopped --log-driver local --network host \
    --volume "$www:/srv/kuzmata:ro" \
    --volume kuzmata-caddy-data:/data --volume kuzmata-caddy-config:/config caddy:2-alpine \
    caddy run --config /srv/kuzmata/Caddyfile --adapter caddyfile >/dev/null
fi

fetch_site() {
  curl --fail --silent --max-time 3 --resolve "$domain:443:127.0.0.1" "https://$domain$1"
}

for (( attempt = 0; attempt < 30; attempt++ )); do
  if [[ "$(fetch_site /city)" == "$city" ]] &&
     fetch_site / | cmp -s "$www/$release/index.html" - &&
     fetch_site /assets/shared-city-client.js | cmp -s "$www/$release/assets/shared-city-client.js" -; then
    published=true
    for previous in "$previous_backend" "$previous_proxy"; do
      if [[ -n "$previous" ]]; then
        docker rm "$previous" >/dev/null || echo "Could not remove $previous." >&2
      fi
    done
    if [[ "$previous_site" =~ ^release-[a-zA-Z0-9]{8}$ ]]; then
      rm -rf -- "$www/$previous_site" || echo "Could not remove $previous_site." >&2
    fi
    printf 'https://%s/\n%s\n' "$domain" "$city"
    exit 0
  fi
  sleep 1
done

docker logs --tail 50 "$proxy" >&2
echo 'Caddy did not serve the new frontend and city over HTTPS.' >&2
exit 1
REMOTE
)"

remote_command="$(printf 'bash -c %q' "$deploy")"
tar -czf - -C "$context" . |
  ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -- "$target" "$remote_command"
