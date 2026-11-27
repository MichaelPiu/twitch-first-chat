# Umbrel package

`twitch-first-chat/` follows the format of the official Umbrel App Store
([getumbrel/umbrel-apps](https://github.com/getumbrel/umbrel-apps)) and passes its linter.
It is kept here for a possible future submission; it has not been submitted.

The app is currently distributed through the community app store
[MichaelPiu/umbrel-store-michaelpiu](https://github.com/MichaelPiu/umbrel-store-michaelpiu), where the
app ID is `michaelpiu-twitch-first-chat`.

Notes for reviewers:

- `app_proxy` keeps Umbrel login on. Only the OBS overlay routes are whitelisted
  (`/overlay`, `/overlay/*`, `/ws/overlay`, `/sound/custom`, `/fonts/*`), because OBS
  cannot sign in; they require the app's own secret overlay key.
- The dashboard password is `${APP_PASSWORD}` (`deterministicPassword: true`).
- All state is under `${APP_DATA_DIR}/data` (SQLite database and uploaded sound).
- Image: `ghcr.io/michaelpiu/twitch-first-chat`, built for linux/amd64 and linux/arm64 by
  the release workflow of this repository.
