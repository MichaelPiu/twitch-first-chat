# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [1.0.0] - 2026-11-27

First stable release.

### Added
- iOS-style Liquid Glass notification for OBS (light and dark themes, auto-scaling for 1080p/1440p).
- First-message-only logic per viewer per stream, keyed by Twitch user ID and stream ID, persisted in SQLite.
- Twitch EventSub over WebSocket with reconnection, `session_reconnect` migration and de-duplication.
- OAuth Device Code Flow with automatic token refresh and hourly validation.
- Admin dashboard: connection status, preview, test notification, settings, notified viewers, reset, chat simulator, event log.
- Custom notification sound upload (MP3, WAV, OGG, M4A; content-validated; 10 MB default limit) with preview, replace and restore.
- Docker image for linux/amd64 and linux/arm64, healthcheck, Umbrel App Store package.
- SSH deploy script with verified backups and post-deploy checks.
