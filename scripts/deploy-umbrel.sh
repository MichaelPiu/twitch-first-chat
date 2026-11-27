#!/usr/bin/env bash
# Install or update Twitch First Chat on a server with Docker (e.g. Umbrel) over SSH,
# using the published image. Alternative to the Umbrel App Store install.
#
#   ./scripts/deploy-umbrel.sh [user@host] [--verify-restart]
#
# - Copies only docker-compose.yml and .env.example (no source code on the server).
# - Never overwrites an existing .env or data/.
# - Backs up data/ (database + sounds) before every update and verifies the archive.
# - Checks the port, waits for the healthcheck, tests dashboard and overlay.
# - Asks for passwords only in your terminal (SSH and sudo); stores none.
set -euo pipefail

TARGET="umbrel@umbrel.local"
VERIFY_RESTART=0
for arg in "$@"; do
  case "$arg" in
    --verify-restart) VERIFY_RESTART=1 ;;
    -*) echo "Unknown option: $arg" >&2; exit 2 ;;
    *) TARGET="$arg" ;;
  esac
done
HOST="${TARGET#*@}"
DIR="twitch-first-chat"
cd "$(dirname "$0")/.."

# One SSH connection for the whole run: you type the password at most once.
CTL="$HOME/.ssh/tfc-%r@%h-%p"
SSH_OPTS=(-o ControlMaster=auto -o "ControlPath=$CTL" -o ControlPersist=120 -o ConnectTimeout=8)
trap 'ssh "${SSH_OPTS[@]}" -O exit "$TARGET" 2>/dev/null || true' EXIT

echo "→ 1/3 Checking $HOST"
if ! nc -z -G3 "$HOST" 22 2>/dev/null && ! nc -z -w3 "$HOST" 22 2>/dev/null; then
  echo "  SSH port 22 on $HOST is not reachable." >&2; exit 1
fi

echo "→ 2/3 Copying compose file and helper (you may be asked for the SSH password)"
COPYFILE_DISABLE=1 tar -czf - docker-compose.yml .env.example scripts/remote-deploy.sh \
  | ssh "${SSH_OPTS[@]}" "$TARGET" "mkdir -p ~/$DIR/.deploy && tar -xzf - -C ~/$DIR/.deploy"

echo "→ 3/3 Installing / updating (you may be asked for the sudo password)"
ssh -t "${SSH_OPTS[@]}" "$TARGET" "bash ~/$DIR/.deploy/scripts/remote-deploy.sh ~/$DIR $VERIFY_RESTART"
