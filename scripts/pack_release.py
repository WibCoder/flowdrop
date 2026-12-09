#!/usr/bin/env python3
"""Package extension/ into dist/flow-batch-downloader-v<version>.zip for GitHub Releases."""

import json
import os
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXT_DIR = ROOT / "extension"
DIST_DIR = ROOT / "dist"


def main() -> None:
    manifest = json.loads((EXT_DIR / "manifest.json").read_text(encoding="utf-8"))
    version = manifest.get("version", "0.0.0")
    DIST_DIR.mkdir(parents=True, exist_ok=True)
    out_zip = DIST_DIR / f"flow-batch-downloader-v{version}.zip"

    with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for path in sorted(EXT_DIR.rglob("*")):
            if path.is_file():
                arcname = path.relative_to(EXT_DIR).as_posix()
                zf.write(path, arcname)

    print(f"Packed {out_zip} ({out_zip.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
