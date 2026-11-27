# Twitch First Chat

<img src="assets/icon.svg" width="96" align="right" alt="Twitch First Chat icon">

An iOS-style **Liquid Glass** notification for OBS, with sound, shown **only the first time each viewer writes in your chat during the current stream**. Every later message from the same viewer is ignored until your next stream.

Self-hosted, lightweight (one Node.js container with SQLite), designed for [Umbrel](https://umbrel.com) and any Docker host.

> Italian documentation: [README.it.md](README.it.md)
>
> Not affiliated with or endorsed by Twitch.

![Liquid Glass notification](docs/screenshots/notification-light.jpg)

| Dashboard | Dark theme with first message |
|---|---|
| ![Dashboard](docs/screenshots/dashboard.jpg) | ![Dark notification](docs/screenshots/notification-dark.jpg) |

## Features

- **One notification per viewer per stream.** Viewers are identified by Twitch user ID (renames don't count). The list resets automatically when a new stream starts.
- **Official Twitch APIs, no polling.** EventSub over WebSocket, OAuth Device Code Flow (no public URL, no open ports).
- **Duplicate-proof.** Persistent message-ID de-duplication, safe across EventSub reconnects, `session_reconnect`, OBS reloads and backend restarts.
- **Liquid Glass design.** Translucent layered glass, luminous rim, specular highlight, light sweep, tint from the viewer's chat colour, slide-down with a subtle expansion. GPU-only animations.
- **Custom sound.** Upload MP3/WAV/OGG/M4A from the dashboard (validated by file content, 10 MB default limit), preview, replace or restore the built-in royalty-free chime. OBS picks up changes live.
- **Dashboard.** Twitch connection, live status, preview, test notification, settings, notified viewers with reset, chat simulator, event log.
- **OBS-ready.** Transparent background, auto-scales to 1080p and 1440p, no scrollbars, only one connected widget plays sound.

## How the first-message rule works

| Guarantee | Implementation |
|---|---|
| Viewer identity | `chatter_user_id` of `channel.chat.message`, never the display name |
| One notification per viewer per stream | SQLite primary key `(stream, user_id)`: the insert succeeds only once |
| What "a stream" is | Twitch's stream ID. A new broadcast has a new ID (fresh list); a short drop keeps the same ID (list kept) |
| New stream detection | `stream.online` event, plus a one-off `GET /streams` at start-up and after every EventSub reconnection |
| Duplicates | Each chat `message_id` is processed once (persisted), plus EventSub envelope de-duplication |
| Restarts | All state lives in `data/state.db` |

Offline messages are ignored by default (configurable). Common bots and the broadcaster are ignored (configurable).

## Install

### Option A — Umbrel (no terminal needed)

The app is packaged following the official Umbrel App Store guidelines and is distributed through a community app store:

1. In umbrelOS open **App Store → ⋯ → Community App Stores**.
2. Add `https://github.com/MichaelPiu/umbrel-store-michaelpiu` and open it.
3. Install **Twitch First Chat** and open it. Sign in with the password Umbrel shows for the app.
4. Continue with [Twitch setup](#twitch-setup).

Data is stored in the app's Umbrel data folder (`~/umbrel/app-data/<app-id>/data`) and is included in Umbrel backups. Updates appear in the Umbrel App Store like any other app.

### Option B — Docker Compose (any Linux server)

```bash
mkdir twitch-first-chat && cd twitch-first-chat
curl -fsSLO https://raw.githubusercontent.com/MichaelPiu/twitch-first-chat/main/docker-compose.yml
curl -fsSL https://raw.githubusercontent.com/MichaelPiu/twitch-first-chat/main/.env.example -o .env
mkdir -p data && nano .env        # set at least ADMIN_PASSWORD
docker compose up -d
```

Open `http://<server-ip>:3977/admin`.

The container runs as UID/GID 1000; make sure `./data` is writable by that user (`sudo chown 1000:1000 data`).

### Option C — Deploy over SSH from your computer

```bash
./scripts/deploy-umbrel.sh umbrel@<server-ip> --verify-restart
```

The script copies only `docker-compose.yml` and `.env.example`, never overwrites `.env` or `data/`, makes a verified backup of `data/` before every update, checks the port, waits for the healthcheck, tests `/healthz`, `/admin` and `/overlay`, and optionally restarts the container to prove persistence. You type SSH/sudo passwords in your own terminal; nothing is stored.

## Twitch setup

Each installation uses **its own** Twitch application.

1. Go to <https://dev.twitch.tv/console/apps> (two-factor authentication must be enabled on your Twitch account) and click **Register Your Application**.
2. Fill in:
   - **Name:** anything unique, e.g. `FirstChat-YourName`
   - **OAuth Redirect URLs:** `http://localhost` (required by the form, not used)
   - **Category:** `Broadcaster Suite`
   - **Client Type:** `Confidential`
3. Open the app, copy the **Client ID**, click **New Secret** and copy the **Client Secret**.
4. In the dashboard paste both values and click **Save**, then **Connect Twitch**. A code appears: open <https://www.twitch.tv/activate> with your **channel account**, enter the code and authorize.

Only the `user:read:chat` scope is requested. Tokens stay on your server and are refreshed automatically. To watch a channel with a bot account instead, set `TWITCH_CHANNEL`.

## OBS setup

Copy the overlay URL from the dashboard (**Live → OBS URL**). It looks like `http://<server>:3977/overlay?key=<secret>`.

In OBS: **Sources → + → Browser**

| Field | Value |
|---|---|
| URL | the URL from the dashboard |
| Width × Height | same as your canvas: `1920×1080` or `2560×1440` |
| Control audio via OBS | on, if you want the sound in the OBS mixer |
| Shutdown source when not visible | **off** |

Put the source above your other overlays. Use one Browser Source; to show it in several scenes add it as a reference (*Add Existing*), not a copy. Optional URL parameters: `&scale=1.2`, `&width=480`.

**Glass and OBS:** a Browser Source is a transparent page that cannot see the scene underneath, so background blur/refraction is visible in a browser but not in OBS; there the glass depth comes from the simulated lighting. Adjust **Glass opacity** for readability over busy scenes.

## Configuration

Environment variables (Docker) — see [.env.example](.env.example). On Umbrel, the admin password is set automatically.

| Variable | Default | Description |
|---|---|---|
| `TWITCH_CLIENT_ID` / `TWITCH_CLIENT_SECRET` | empty | Your Twitch app. Optional: can be set in the dashboard |
| `TWITCH_CHANNEL` | empty | Channel login to watch. Empty = the authorizing account |
| `ADMIN_PASSWORD` | generated | Dashboard password. If empty, generated into `data/admin-password.txt` |
| `TFC_VERSION` | `1.0.0` | Image version used by `docker-compose.yml` |
| `HOST_PORT` | `3977` | Host port |
| `PUBLIC_URL` | empty | Base URL shown for OBS. Empty = the address you opened the dashboard with |
| `SOUND_MAX_MB` | `10` | Maximum custom sound size |
| `SECURE_COOKIES` / `TRUST_PROXY` | `false` | Only behind your own HTTPS reverse proxy |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` |

Everything else (sound, volume, duration, theme, position, size, opacity, texts, ignored users, offline behaviour, shared chat) is set in the dashboard and stored in the database.

## Data and backups

All persistent data is in one folder, mounted at `/data`:

| Path | Content |
|---|---|
| `state.db` | SQLite: settings, Twitch tokens, overlay key, notified viewers, stream state |
| `sounds/custom.<ext>` | Uploaded notification sound |
| `admin-password.txt` | Generated dashboard password (only when `ADMIN_PASSWORD` is not set) |

Backup (Docker): `docker compose stop && tar -czf backup-$(date +%F).tar.gz data && docker compose start`. The SSH deploy script does this automatically before each update and keeps the last 10 archives in `backups/`.

## Updating and rolling back

- **Umbrel:** update from the App Store when a new version appears.
- **Docker:** set `TFC_VERSION` in `.env` to the new version, then `docker compose pull && docker compose up -d`. To roll back, set the previous version and run the same commands; if a release notes a data migration, restore the backup taken before updating.
- **SSH script:** run it again; it backs up first.

Images are published as `ghcr.io/michaelpiu/twitch-first-chat:<version>` (plus `<major>.<minor>` and `latest` aliases). Always pin an exact version in production.

## HTTP endpoints

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/admin` | — | Dashboard (login page when signed out) |
| GET | `/overlay?key=…` | key (WebSocket) | OBS widget |
| WS | `/ws/overlay?key=…` | overlay key | Notifications and settings for the widget |
| WS | `/ws/admin` | admin session | Live dashboard state and logs |
| GET | `/sound/custom?key=…` | overlay key or admin | Custom sound file |
| GET | `/healthz` | — | `{ ok, version, eventsub, live }` |
| POST | `/api/login`, `/api/logout` | — | Session cookie (`HttpOnly`, `SameSite=Strict`) |
| GET | `/api/state`, `/api/notified`, `/api/logs` | admin | Dashboard data (never includes tokens or secrets) |
| PUT | `/api/settings` | admin | Update settings |
| PUT | `/api/twitch/credentials` | admin | Save Client ID / Secret |
| POST | `/api/twitch/connect`, `/cancel`, `/disconnect`, `/reconnect` | admin | Twitch connection |
| POST | `/api/test` | admin | Test notification (does not touch the list) |
| POST | `/api/simulate` | admin | Simulated chat message through the real logic |
| POST | `/api/reset` | admin | Reset the list (body `{"confirm":"RESET"}`) |
| DELETE | `/api/notified/:userId` | admin | Remove one viewer from the list |
| POST | `/api/overlay-key/rotate` | admin | New overlay key |
| POST / DELETE | `/api/sound` | admin | Upload (raw body, `X-File-Name` header) / remove custom sound |

"admin" = valid session cookie **and** header `X-Requested-With: dashboard` on state-changing requests (CSRF protection).

## Security

- Twitch tokens and client secret are stored only in `data/state.db` (mode 600) and never sent to the browser.
- Dashboard: password, `HttpOnly`/`SameSite=Strict` cookie, lockout after 5 wrong attempts. On Umbrel it is additionally behind Umbrel login.
- Overlay: random key in the URL (rotatable). On Umbrel only the overlay routes bypass Umbrel login.
- Uploaded sounds are validated by content, stored under a fixed name, size-limited.
- No inbound ports needed for Twitch. Don't port-forward 3977; use a VPN (e.g. Tailscale) for remote access.

## Development

```bash
npm install
npm test          # 33 tests: Twitch logic against a mock Twitch, custom sound
npm run lint      # syntax, JSON, whitespace and secret checks (no dependencies)
npm run demo      # local demo with a mock Twitch: http://localhost:3977/admin, password "demo"
docker compose -f docker-compose.dev.yml up --build   # build the image locally
```

Project layout:

```
src/            backend (server, first-chat tracker, Twitch auth/API/EventSub, sound store)
public/overlay  OBS widget (plain HTML/CSS/JS)
public/admin    dashboard
test/           end-to-end tests with a mock Twitch (OAuth, Helix, EventSub)
umbrel/         Umbrel App Store package
scripts/        deploy, demo, lint
```

### Release process

1. Update `version` in `package.json` and add a section to [CHANGELOG.md](CHANGELOG.md).
2. Commit, then `git tag v1.2.3 && git push origin main v1.2.3`.
3. GitHub Actions runs lint and tests, then builds and publishes the multi-arch image (amd64, arm64) to GHCR, then creates the GitHub release with the image digest. Nothing is published if tests fail.
4. Update the image tag and digest in the Umbrel package.

## Troubleshooting

| Problem | Fix |
|---|---|
| No notifications | Dashboard: Twitch *Connected*? Channel *Live*? (offline needs *Also when offline*) |
| *OBS not connected* | Check the overlay URL/key and that OBS can reach the server and port |
| No sound in OBS | *Sound on*, volume > 0, source not muted in the OBS mixer |
| *Twitch authorization invalid* | Click *Disconnect*, then *Connect Twitch* |
| Can't sign in on Umbrel | Use the password Umbrel shows for the app |
| Port 3977 in use (Docker) | Change `HOST_PORT` in `.env` |
| Container keeps restarting | `docker compose logs --tail 50`; check `data/` is writable by UID 1000 |

## License

[MIT](LICENSE)
