"""Transfer a single run's seven outputs to an existing, unpublished GitHub release."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import urllib.request


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def request(path, *, method="GET", file=None):
    host = "uploads.github.com" if file else "api.github.com"
    url = f"https://{host}/repos/AKin-lvyifang/vibeboss/{path}"
    headers = {
        "Authorization": "Bearer " + os.environ["GH_TOKEN"],
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    if file:
        headers["Content-Length"] = str(os.fstat(file.fileno()).st_size)
        headers["Content-Type"] = "application/octet-stream"
    req = urllib.request.Request(url, data=file, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=180) as response:
        return json.loads(response.read() or b"null")


def main():
    release_id = os.environ["RELEASE_ID"]
    tag = os.environ["GITHUB_REF_NAME"]
    commit = os.environ["GITHUB_SHA"]
    require(re.fullmatch(r"[1-9][0-9]*", release_id), "Invalid draft ID")
    require(re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+", tag), "Invalid release tag")
    endpoint = f"releases/{release_id}"
    root = Path("packages-to-upload")
    mac, win = f"VibeBoss-{tag[1:]}-arm64", f"VibeBoss-{tag[1:]}-x64.exe"
    files = {}
    for platform, names in {
        "mac": {mac + ".dmg", mac + ".zip", mac + ".zip.blockmap", "latest-mac.yml"},
        "windows": {win, win + ".blockmap", "latest.yml"},
    }.items():
        manifest = json.loads((root / f"{platform}.json").read_text())
        require(names == set(manifest), f"Wrong {platform} outputs")
        for name, record in manifest.items():
            path = root / name
            with path.open("rb") as stream:
                digest = "sha256:" + hashlib.file_digest(stream, "sha256").hexdigest()
            require(record["digest"] == digest and path.stat().st_size == record["size"] > 0,
                    f"Artifact changed in transit: {name}")
        files.update(manifest)

    def draft():
        ref = request(f"git/ref/tags/{tag}")
        require(ref["object"]["sha"] == commit, "Tag does not point at the workflow commit")
        release = request(endpoint)
        require(release["id"] == int(release_id) and release["tag_name"] == tag
                and release["draft"] is True and release["prerelease"] is False,
                "Expected this tag's existing draft")
        assets = {a["name"]: a for a in release["assets"]}
        require(len(assets) == len(release["assets"]) and assets.keys() <= files.keys(),
                "Duplicate or unexpected release assets")
        return assets

    def matches(asset, record):
        return (asset["state"] == "uploaded" and asset["size"] == record["size"]
                and asset["digest"] == record["digest"])

    for name, record in files.items():
        asset = draft().get(name)
        if asset:
            if matches(asset, record):
                print("Already verified:", name)
                continue
            # An interrupted upload can leave an empty placeholder with the same name.
            require(asset["state"] == "starter" and asset["size"] == 0, f"Conflicting asset: {name}")
            request(f"releases/assets/{asset['id']}", method="DELETE")
        with (root / name).open("rb") as stream:
            uploaded = request(f"{endpoint}/assets?name={name}", method="POST", file=stream)
        require(uploaded["name"] == name and matches(uploaded, record), f"Upload mismatch: {name}")
        print("Uploaded and verified:", name)

    remote = draft()
    require(remote.keys() == files.keys() and all(matches(remote[n], files[n]) for n in files),
            "Draft verification failed")
    receipt = Path("verification")
    receipt.mkdir(exist_ok=True)
    for feed in ("latest.yml", "latest-mac.yml"):
        shutil.copyfile(root / feed, receipt / feed)
    (receipt / "receipt.json").write_text(json.dumps({
        "tag": tag, "commit": commit, "release_id": release_id,
        "run_id": os.environ["GITHUB_RUN_ID"], "files": files,
    }), encoding="utf-8")


if __name__ == "__main__":
    main()
