# Changelog

## [1.2.0] - 2026-12-10

### Added
- Real-time batch total progress bar (`总进度 X/N · %`) and per-item inline download progress bar with live byte/MB progress (`chrome.downloads.search` polling in `background.js`), plus smooth indeterminate animation and stage captions while Google Flow generates client-side `blob:` streams.

## [1.1.1] - 2026-12-10

### Fixed
- Fixed Google Flow menu automation failing with `菜单中未找到「下载 / Download」项`:
  - Prevented Radix/Angular dropdown trigger double-toggle (`pointerdown` + `click` closing the menu immediately) by introducing `openMenuFromButton()` staged trigger (`click` -> `pointerdown` -> `Enter`/`Space`).
  - Matched menu items via `innerText` / `aria-label` / cleaned text so Material Symbols ligature text inside `[role="menuitem"]` no longer breaks `下载 / Download` matching.
  - Added clear diagnostic error details when a menu fails to open or lacks a matching item.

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
