# Changelog

## [2.1.0] - 2026-12-10

### Added
- **Two-Layer Duplicate Detection (`☑ 跳过重复`, enabled by default)**:
  - **Pre-download filename check**: skips Flow Music tracks immediately (zero network traffic) when an identical filename already exists in the chosen local directory or in Chrome's existing `Downloads`.
  - **Post-fetch SHA-256 content check**: computes native Web Crypto `SHA-256` (prefiltered by exact file size for speed) to detect duplicate content even if the original file was renamed; in `Downloads` mode, verifies the previously saved file still exists on disk before skipping.
  - Distinct **`⏭ 跳过`** badge, duplicate-source caption, and batch `跳过 N` counter.
  - Clearing download history in the toolbar popup now also clears the SHA-256 fingerprint cache.

## [2.0.4] - 2026-12-10

### Improved
- Replaced raw English `Extension context invalidated.` errors with a prominent Chinese reload banner (**「扩展已更新/重载，请刷新当前页面后再下载」** + one-click **`🔄 刷新页面`** button) and fail-fast queue stop so remaining items are not spammed with red error states.
- Cleared stale error labels on queued items at the start of each new batch run.
- Color-coded the batch progress bar on partial failures (amber) and all-failures (red).

## [2.0.3] - 2026-12-10

### Fixed
- **Google Flow right-column (`#2`) cards failing**: Our own right-docked floating panel was sitting directly over right-column cards, causing `elementFromPoint` to hit the panel instead of the card!
  - Replaced `elementFromPoint` with `elementsFromPoint` filtering out `#flow-batch-dl-root`.
  - Added automatic panel dodging (`dodgePanelIfOccluding`): when downloading a card overlapped by the panel, FlowDrop automatically slides to the opposite side so the card and its menu are 100% uncovered, then returns after the batch finishes.
  - Added manual left/right dock toggle button (`⇄`) in the panel header.
  - Prevented `findMoreOptionsNearCard` from searching shared multi-card row parents.

## [2.0.2] - 2026-12-10

### Fixed
- **Flow Music batch downloads**: Moved same-origin streaming `fetch` into `page_hook.js` (MAIN world) so Flow Music receives exact page `Referer` + `Sec-Fetch-Site: same-origin` + cookies (eliminates 403s that caused fallback to UI menus, gives real-time MB/% progress, guarantees exact `songId` matching across all tracks, and retries once after 4s on HTTP 429).
- Hardened Flow Music Layer 2 UI menu fallback with `closeOpenMenus()` + `deepHover()` so `Download -> WAV/MP3` submenu opens reliably if the API path ever changes.

## [2.0.1] - 2026-12-10

### Added
- Added **`📂 打开`** directory button next to the local folder picker: opens the exact last-downloaded folder in Explorer when using `Downloads` (`chrome.downloads.show` / `showDefaultFolder`), or opens a native file dialog directly inside the chosen local folder (`showOpenFilePicker({ startIn })`) when a custom directory is selected.

## [2.0.0] - 2026-12-10

### Added
- **In-Browser MP4 -> WAV Extraction (Zero External Dependencies)**: Uses Chrome's built-in Web Audio API (`AudioContext.decodeAudioData`) + pure-JS 16-bit PCM WAV encoder with optional silence trimming (`裁静音`) and 3 selectable export modes (`MP4 + 自动抽 WAV` / `仅保存 WAV` / `仅保存原 MP4`).
- **Direct Local Folder Output (File System Access API)**: Pick any target project folder on disk (`📁 选择本地保存目录`) directly from the floating panel, persisted per-page in IndexedDB with one-click reuse (`用「...」`). Defaults to flat writing into the chosen folder (WYSIWYG), or honors `分目录` when checked.
- **MAIN-World Blob Hook (`extension/page_hook.js`)**: Cleanly captures in-memory media Blobs during FlowDrop downloads without interfering with normal browsing.
- Version indicator (`v2.0.0`) directly in the floating panel header.

## [1.2.1] - 2026-12-10

### Fixed
- Implemented Chromium HitTest-style `deepHover()` (fires non-bubbling `pointerenter`/`mouseenter` across `elementFromPoint` -> target -> ancestor wrappers & clears previous card hover) so Google Flow mounts `更多选项` on every card AND opens the `下载` submenu wrapper reliably.
- Added right-click (`contextmenu`) fallback on Google Flow cards when hover overlay does not mount.
- Triggered full pointer+mouse+click (plus `Enter` backup) on resolution submenu items (`720p 原始尺寸`) and surfaced explicit submenu diagnostics on failure.
- Expanded `background.js` pending-route matcher to cover Google media CDN origins (`googleapis.com`, `googleusercontent.com`, etc.).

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
