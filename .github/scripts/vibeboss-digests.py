"""Record the exact installer bytes on the build host, before artifact transfer."""
import base64
import hashlib
import json
from pathlib import Path
import sys

platform, version = sys.argv[1:]
mac = f"VibeBoss-{version}-arm64"
win = f"VibeBoss-{version}-x64.exe"
names = {
    "windows": [win, win + ".blockmap", "latest.yml"],
    "mac": [mac + ".dmg", mac + ".zip", mac + ".zip.blockmap", "latest-mac.yml"],
}[platform]

assets = {}
for name in names:
    path = Path("release", name)
    sha256, sha512 = hashlib.sha256(), hashlib.sha512()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            sha256.update(block)
            sha512.update(block)
    size = path.stat().st_size
    if size == 0:
        sys.exit(f"Empty build output: {name}")
    assets[name] = {
        "size": size,
        "digest": "sha256:" + sha256.hexdigest(),
        "sha512": base64.b64encode(sha512.digest()).decode("ascii"),
    }
    print(name, size, assets[name]["digest"])

Path("release", platform + ".json").write_text(json.dumps(assets), encoding="utf-8")
