#!/usr/bin/env bash
# Runs on the server. Called by deploy-umbrel.sh; safe to run more than once.
set -euo pipefail
APP_DIR="$1"
VERIFY_RESTART="${2:-0}"
STAGE="$APP_DIR/.deploy"
cd "$APP_DIR"

mkdir -p data backups
chmod 700 data backups

# .env: created once, never overwritten.
if [ ! -f .env ]; then
  cp "$STAGE/.env.example" .env
  chmod 600 .env
  echo "  Created .env from .env.example (edit it with: nano $APP_DIR/.env)"
fi
PORT=$(grep -E '^HOST_PORT=' .env | cut -d= -f2 || true); PORT=${PORT:-3977}

RUNNING=0
sudo docker ps --format '{{.Names}}' | grep -qx twitch-first-chat && RUNNING=1

# Port check (only when our container is not the one using it).
if [ "$RUNNING" = 0 ] && sudo ss -tlnH "sport = :$PORT" | grep -q .; then
  echo "  Port $PORT is already used by another service. Set HOST_PORT in .env and re-run." >&2
  exit 1
fi

# Verified backup before touching an existing installation.
if [ -n "$(ls -A data 2>/dev/null)" ]; then
  TS=$(date +%Y%m%d-%H%M%S)
  ARCHIVE="backups/data-$TS.tar.gz"
  if [ "$RUNNING" = 1 ]; then sudo docker compose stop >/dev/null; fi
  sudo tar -czf "$ARCHIVE" data
  sudo chown "$(id -u):$(id -g)" "$ARCHIVE"
  if [ -f data/state.db ] && ! tar -tzf "$ARCHIVE" | grep -q '^data/state.db$'; then
    echo "  Backup verification failed: state.db missing from $ARCHIVE. Aborting." >&2; exit 1
  fi
  tar -tzf "$ARCHIVE" >/dev/null
  echo "  Backup OK: $APP_DIR/$ARCHIVE ($(du -h "$ARCHIVE" | cut -f1))"
  ls -1t backups/data-*.tar.gz 2>/dev/null | tail -n +11 | xargs -r rm -f   # keep the last 10
fi

cp "$STAGE/docker-compose.yml" docker-compose.yml
cp "$STAGE/.env.example" .env.example

sudo docker compose pull
sudo docker compose up -d --remove-orphans

wait_healthy() {
  for _ in $(seq 1 45); do
    STATUS=$(sudo docker inspect -f '{{.State.Health.Status}}' twitch-first-chat 2>/dev/null || echo starting)
    [ "$STATUS" = healthy ] && return 0
    sleep 2
  done
  return 1
}
check_http() {
  local code
  code=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT$1" || echo 000)
  printf '  %-10s %s\n' "$1" "$code"
  [ "$code" = 200 ]
}
verify() {
  if ! wait_healthy; then echo "  Container is not healthy. Last logs:" >&2; sudo docker compose logs --tail 40 >&2; exit 1; fi
  echo "  Healthcheck: healthy"
  check_http /healthz && check_http /admin && check_http /overlay || { echo "  HTTP check failed" >&2; exit 1; }
}

echo "  Verifying…"
verify

if [ "$VERIFY_RESTART" = 1 ]; then
  FILES_BEFORE=$(sudo find data -type f ! -name '*-wal' ! -name '*-shm' | sort)
  echo "  Restarting container to verify persistence…"
  sudo docker compose restart >/dev/null
  verify
  FILES_AFTER=$(sudo find data -type f ! -name '*-wal' ! -name '*-shm' | sort)
  if [ "$FILES_BEFORE" = "$FILES_AFTER" ]; then echo "  Persistence OK: all data files still present after restart"
  else echo "  Persistence check: file list changed after restart" >&2; diff <(echo "$FILES_BEFORE") <(echo "$FILES_AFTER") >&2 || true; exit 1; fi
fi

sudo docker compose ps
echo "  Recent logs:"; sudo docker compose logs --tail 15
IP=$(hostname -I 2>/dev/null | awk '{print $1}')
echo
echo "  Dashboard: http://${IP:-<server-ip>}:$PORT/admin"
echo "  Overlay:   copy the URL (with key) from the dashboard"
