# Changelog

## [1.1.0] - 2026-12-09

### Changed
- Renamed project and Chrome/Edge extension to **FlowDrop** (`flowdrop`).

### Added
- Companion local auto-mover & Google Flow MP4 -> WAV extractor (`sync/flow_sync.py`, zero third-party Python deps, supports `--watch` and `--dry-run`).
- `sync/routes.example.json` template (with `aliases` and per-project `mp4_to_wav` overrides) and Windows launchers (`sync/run_once.bat`, `sync/run_watch.bat`).

## [1.0.0] - 2026-12-09

### Added
- Initial Manifest V3 Chrome/Edge extension for batch-downloading assets from **Google Flow Music** (`WAV`/`MP3`) and **Google Flow** (`720p` original `MP4`, `1080p`, `270p GIF`).
- Shadow DOM isolated floating drawer with keyword filter, select all / undone / clear, per-item download, serial queue with configurable interval, and download history tracking.
- Automatic per-project folder organization (`Downloads/<Project>/FlowMusic/` and `Downloads/<Project>/GoogleFlow/`), per-URL binding memory, live path preview, and automatic `.AudioFormat.WAV` filename cleanup.
- SPA route-change watcher and toolbar popup supporting one-click persistent enablement on future custom domains.
- Release packaging script (`scripts/pack_release.py`).
