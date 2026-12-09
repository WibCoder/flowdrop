#!/usr/bin/env python3
"""Flow Batch Downloader - Local Auto-Mover & Google Flow MP4 -> WAV Extractor.

Pure Python 3 standard library (no pip packages required). Requires `ffmpeg` on PATH
(or configured via `ffmpeg_path`) only when MP4 -> WAV extraction is enabled.

Usage:
  python sync/flow_sync.py                # One-shot scan & process
  python sync/flow_sync.py --watch        # Continuous background watcher
  python sync/flow_sync.py --dry-run      # Preview actions without touching files
  python sync/flow_sync.py --config path  # Use a custom routes JSON file
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
DEFAULT_LOCAL_CONFIG = SCRIPT_DIR / "routes.local.json"
DEFAULT_CONFIG = SCRIPT_DIR / "routes.json"
EXAMPLE_CONFIG = SCRIPT_DIR / "routes.example.json"
LOG_FILE = SCRIPT_DIR / "sync.log"

TEMP_SUFFIXES = {".crdownload", ".part", ".tmp", ".download", ".partial"}
VIDEO_EXTS = {".mp4", ".webm", ".mov", ".mkv"}
AUDIO_EXTS = {".wav", ".mp3", ".flac", ".ogg", ".m4a"}


def now_str() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def log(msg: str, write_file: bool = True) -> None:
    line = f"[{now_str()}] {msg}"
    print(line, flush=True)
    if write_file:
        try:
            with LOG_FILE.open("a", encoding="utf-8") as f:
                f.write(line + "\n")
        except OSError:
            pass


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def is_ignored_file(path: Path) -> bool:
    name = path.name
    if not name or name.startswith(".") or name.lower() in {"desktop.ini", "thumbs.db"}:
        return True
    if path.suffix.lower() in TEMP_SUFFIXES:
        return True
    return False


def is_file_stable(path: Path, wait_sec: float) -> bool:
    """Confirm file size/mtime stopped changing and file is not locked by browser."""
    try:
        st1 = path.stat()
        if st1.st_size == 0:
            return False
    except OSError:
        return False

    if wait_sec > 0:
        time.sleep(wait_sec)

    try:
        st2 = path.stat()
        if st2.st_size != st1.st_size or st2.st_mtime_ns != st1.st_mtime_ns:
            return False
        with path.open("rb") as f:
            f.read(1)
        return True
    except OSError:
        return False


def resolve_unique_dest(dest_dir: Path, filename: str, src_path: Path) -> tuple[Path, bool]:
    """Return (target_path, is_exact_duplicate). Never overwrites a distinct existing file."""
    candidate = dest_dir / filename
    if not candidate.exists():
        return candidate, False

    try:
        if candidate.stat().st_size == src_path.stat().st_size:
            if sha256_file(candidate) == sha256_file(src_path):
                return candidate, True
    except OSError:
        pass

    stem = candidate.stem
    suffix = candidate.suffix
    idx = 2
    while True:
        alt = dest_dir / f"{stem}_{idx}{suffix}"
        if not alt.exists():
            return alt, False
        try:
            if alt.stat().st_size == src_path.stat().st_size:
                if sha256_file(alt) == sha256_file(src_path):
                    return alt, True
        except OSError:
            pass
        idx += 1


def extract_wav_from_video(
    video_path: Path,
    wav_dir: Path,
    ffmpeg_bin: str,
    wav_cfg: dict[str, Any],
    dry_run: bool,
) -> Path | None:
    sample_rate = int(wav_cfg.get("sample_rate", 48000))
    channels = int(wav_cfg.get("channels", 2))
    trim_silence = bool(wav_cfg.get("trim_silence", False))
    silence_threshold_db = float(wav_cfg.get("silence_threshold_db", -50.0))

    wav_name = f"{video_path.stem}.wav"
    wav_out = wav_dir / wav_name

    if wav_out.exists():
        idx = 2
        while (wav_dir / f"{video_path.stem}_{idx}.wav").exists():
            idx += 1
        wav_out = wav_dir / f"{video_path.stem}_{idx}.wav"

    if dry_run:
        log(f"[DRY-RUN] Extract WAV: {video_path.name} -> {wav_out}", write_file=False)
        return wav_out

    wav_dir.mkdir(parents=True, exist_ok=True)
    tmp_wav = wav_out.with_suffix(".tmp.wav")

    cmd = [
        ffmpeg_bin,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        str(video_path),
        "-vn",
        "-acodec",
        "pcm_s16le",
        "-ar",
        str(sample_rate),
        "-ac",
        str(channels),
    ]
    if trim_silence:
        # Remove leading/trailing near-silence gently while preserving transient attacks
        af = (
            f"silenceremove=start_periods=1:start_duration=0.02:start_threshold={silence_threshold_db}dB,"
            f"areverse,silenceremove=start_periods=1:start_duration=0.05:start_threshold={silence_threshold_db}dB,areverse"
        )
        cmd.extend(["-af", af])

    cmd.append(str(tmp_wav))

    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    except FileNotFoundError:
        log(f"ERROR: ffmpeg not found ('{ffmpeg_bin}'). Skipping WAV extraction for {video_path.name}.")
        return None

    if proc.returncode != 0 or not tmp_wav.exists() or tmp_wav.stat().st_size == 0:
        err = (proc.stderr or "").strip() or f"exit code {proc.returncode}"
        if tmp_wav.exists():
            tmp_wav.unlink(missing_ok=True)
        log(f"WARN: WAV extraction failed for {video_path.name}: {err}")
        return None

    tmp_wav.replace(wav_out)
    size_kb = wav_out.stat().st_size / 1024.0
    log(f"WAV OK: {video_path.name} -> {wav_out} ({size_kb:.1f} KB)")
    return wav_out


def build_alias_lookup(projects: dict[str, dict[str, Any]]) -> dict[str, str]:
    lookup: dict[str, str] = {}
    for proj_name, cfg in projects.items():
        lookup[proj_name.lower()] = proj_name
        for alias in cfg.get("aliases", []) or []:
            if isinstance(alias, str) and alias.strip():
                lookup[alias.strip().lower()] = proj_name
    return lookup


def discover_jobs(downloads_dir: Path, config: dict[str, Any]) -> list[dict[str, Any]]:
    """Find files matching configured project routes in both extension layouts:
      1) Downloads/<ProjectName>/(FlowMusic|GoogleFlow|Downloads)/**
      2) Downloads/(FlowMusic|GoogleFlow)/<ProjectOrAlias>/**
    """
    projects: dict[str, dict[str, Any]] = config.get("projects", {}) or {}
    alias_map = build_alias_lookup(projects)
    jobs: list[dict[str, Any]] = []
    seen_files: set[Path] = set()

    def add_dir_files(root_dir: Path, proj_name: str, kind: str) -> None:
        if not root_dir.is_dir():
            return
        proj_cfg = projects[proj_name]
        dest_key = {
            "flow_music": "flow_music_dest",
            "google_flow": "google_flow_dest",
            "generic": "generic_dest",
        }[kind]
        dest_raw = proj_cfg.get(dest_key)
        if not dest_raw:
            return
        dest_dir = Path(os.path.expanduser(dest_raw))
        wav_dest_raw = proj_cfg.get("wav_dest")
        wav_dest = Path(os.path.expanduser(wav_dest_raw)) if wav_dest_raw else None

        for p in sorted(root_dir.rglob("*")):
            if not p.is_file() or is_ignored_file(p):
                continue
            rp = p.resolve()
            if rp in seen_files:
                continue
            seen_files.add(rp)
            jobs.append(
                {
                    "src": p,
                    "project": proj_name,
                    "kind": kind,
                    "dest_dir": dest_dir,
                    "wav_dest": wav_dest,
                    "proj_cfg": proj_cfg,
                }
            )

    if not downloads_dir.is_dir():
        return jobs

    # Layout 1: Downloads/<ProjectOrAlias>/(FlowMusic|GoogleFlow|Downloads)
    for child in sorted(downloads_dir.iterdir()):
        if not child.is_dir():
            continue
        matched_proj = alias_map.get(child.name.lower())
        if matched_proj:
            add_dir_files(child / "FlowMusic", matched_proj, "flow_music")
            add_dir_files(child / "GoogleFlow", matched_proj, "google_flow")
            add_dir_files(child / "Downloads", matched_proj, "generic")

    # Layout 2: Downloads/GoogleFlow/<ProjectOrAlias> and Downloads/FlowMusic/<ProjectOrAlias>
    for site_folder, kind in (("FlowMusic", "flow_music"), ("GoogleFlow", "google_flow")):
        site_dir = downloads_dir / site_folder
        if not site_dir.is_dir():
            continue
        for sub in sorted(site_dir.iterdir()):
            if not sub.is_dir():
                continue
            matched_proj = alias_map.get(sub.name.lower())
            if matched_proj:
                add_dir_files(sub, matched_proj, kind)

    return jobs


def process_once(
    config: dict[str, Any],
    dry_run: bool,
    processed_copy_keys: set[tuple[str, int, int]],
) -> int:
    downloads_dir = Path(os.path.expanduser(config.get("downloads_dir", "~/Downloads")))
    mode = str(config.get("mode", "move")).lower()  # "move" or "copy"
    stable_wait = float(config.get("stable_wait_sec", 1.5))
    ffmpeg_bin = str(config.get("ffmpeg_path", "ffmpeg"))
    global_wav_cfg = config.get("mp4_to_wav", {}) or {}

    jobs = discover_jobs(downloads_dir, config)
    count = 0

    for job in jobs:
        src: Path = job["src"]
        dest_dir: Path = job["dest_dir"]
        kind: str = job["kind"]
        proj_cfg: dict[str, Any] = job["proj_cfg"]

        try:
            st = src.stat()
            copy_key = (str(src.resolve()), st.st_size, st.st_mtime_ns)
        except OSError:
            continue

        if mode == "copy" and copy_key in processed_copy_keys:
            continue

        if not dry_run and not is_file_stable(src, stable_wait):
            continue

        wav_cfg = dict(global_wav_cfg)
        if isinstance(proj_cfg.get("mp4_to_wav"), dict):
            wav_cfg.update(proj_cfg["mp4_to_wav"])

        wav_enabled = bool(wav_cfg.get("enabled", True))
        keep_mp4 = bool(wav_cfg.get("keep_original_mp4", True))
        should_extract = wav_enabled and kind == "google_flow" and src.suffix.lower() in VIDEO_EXTS

        target_path, is_dup = resolve_unique_dest(dest_dir, src.name, src)

        if is_dup:
            if dry_run:
                log(f"[DRY-RUN] Skip duplicate: {src} == {target_path}", write_file=False)
            else:
                log(f"SKIP duplicate: {src.name} already exists at {target_path}")
                if mode == "move":
                    src.unlink(missing_ok=True)
                else:
                    processed_copy_keys.add(copy_key)
            continue

        if dry_run:
            action = "MOVE" if mode == "move" else "COPY"
            if should_extract and not keep_mp4:
                log(f"[DRY-RUN] {job['project']} | Extract WAV only (delete source MP4): {src}", write_file=False)
            else:
                log(f"[DRY-RUN] {job['project']} | {action}: {src} -> {target_path}", write_file=False)
            if should_extract:
                wav_dir = job["wav_dest"] or (dest_dir / str(wav_cfg.get("wav_subfolder", "wav")))
                extract_wav_from_video(src, wav_dir, ffmpeg_bin, wav_cfg, dry_run=True)
            count += 1
            continue

        dest_dir.mkdir(parents=True, exist_ok=True)
        media_for_wav = target_path

        if should_extract and not keep_mp4:
            wav_dir = job["wav_dest"] or (dest_dir / str(wav_cfg.get("wav_subfolder", "wav")))
            wav_out = extract_wav_from_video(src, wav_dir, ffmpeg_bin, wav_cfg, dry_run=False)
            if wav_out is not None:
                if mode == "move":
                    src.unlink(missing_ok=True)
                else:
                    processed_copy_keys.add(copy_key)
                count += 1
            continue

        if mode == "move":
            shutil.move(str(src), str(target_path))
            log(f"MOVED [{job['project']}]: {src.name} -> {target_path}")
        else:
            shutil.copy2(str(src), str(target_path))
            processed_copy_keys.add(copy_key)
            log(f"COPIED [{job['project']}]: {src.name} -> {target_path}")

        if should_extract:
            wav_dir = job["wav_dest"] or (dest_dir / str(wav_cfg.get("wav_subfolder", "wav")))
            extract_wav_from_video(media_for_wav, wav_dir, ffmpeg_bin, wav_cfg, dry_run=False)

        count += 1

    return count


def load_config(cli_path: str | None) -> tuple[dict[str, Any], Path]:
    if cli_path:
        cfg_path = Path(cli_path).expanduser().resolve()
    elif DEFAULT_LOCAL_CONFIG.exists():
        cfg_path = DEFAULT_LOCAL_CONFIG
    elif DEFAULT_CONFIG.exists():
        cfg_path = DEFAULT_CONFIG
    else:
        print(
            f"Config not found.\n"
            f"Please copy:\n  {EXAMPLE_CONFIG}\n"
            f"to:\n  {DEFAULT_LOCAL_CONFIG}\n"
            f"and fill in your project target folders.",
            file=sys.stderr,
        )
        sys.exit(1)

    with cfg_path.open("r", encoding="utf-8") as f:
        return json.load(f), cfg_path


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Auto-move Flow Music / Google Flow downloads into project folders and extract WAV from MP4."
    )
    parser.add_argument("--config", help="Path to routes JSON config (default: sync/routes.local.json)")
    parser.add_argument("--watch", action="store_true", help="Continuously watch Downloads directory")
    parser.add_argument("--dry-run", action="store_true", help="Preview what would be moved/extracted without modifying files")
    args = parser.parse_args()

    config, cfg_path = load_config(args.config)
    poll_sec = max(0.5, float(config.get("poll_interval_sec", 2.0)))
    downloads_dir = Path(os.path.expanduser(config.get("downloads_dir", "~/Downloads")))
    processed_copy_keys: set[tuple[str, int, int]] = set()

    log(
        f"Flow Sync started | config={cfg_path.name} | downloads={downloads_dir} | "
        f"mode={config.get('mode', 'move')} | watch={args.watch} | dry_run={args.dry_run}",
        write_file=not args.dry_run,
    )

    if not args.watch:
        n = process_once(config, dry_run=args.dry_run, processed_copy_keys=processed_copy_keys)
        log(f"Done. Processed {n} file(s).", write_file=not args.dry_run)
        return

    print("Watching for new downloads... Press Ctrl+C to stop.", flush=True)
    try:
        while True:
            # Reload config dynamically so user edits take effect without restart
            try:
                with cfg_path.open("r", encoding="utf-8") as f:
                    config = json.load(f)
            except (OSError, json.JSONDecodeError):
                pass
            process_once(config, dry_run=args.dry_run, processed_copy_keys=processed_copy_keys)
            time.sleep(poll_sec)
    except KeyboardInterrupt:
        log("Watcher stopped by user.", write_file=not args.dry_run)


if __name__ == "__main__":
    main()
