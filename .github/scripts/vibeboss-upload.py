"""Transfer this run's three Windows outputs to an existing, unpublished GitHub release."""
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
    tag = 'test-windows-direct-78a62b2a-59cf-42cb-bcc7-fdf30ebb456d'
    commit = os.environ["GITHUB_SHA"]
    require(re.fullmatch(r"[1-9][0-9]*", release_id), "Invalid draft ID")
    require(release_id == "503500208" and os.environ["GITHUB_REF"] == "refs/heads/t3/github-desktop-release-builds", "Unexpected trial")
    endpoint = f"releases/{release_id}"
    root = Path("packages-to-upload")
    version = "0.1.115"
    win = f"VibeBoss-{version}-x64.exe"
    files = json.loads((root / "windows.json").read_text())
    require(set(files) == {win, win + ".blockmap", "latest.yml"}, "Wrong Windows outputs")
    for name, record in files.items():
        path = root / name
        with path.open("rb") as stream:
            digest = "sha256:" + hashlib.file_digest(stream, "sha256").hexdigest()
        require(record["digest"] == digest and path.stat().st_size == record["size"] > 0,
                f"Artifact changed in transit: {name}")

    def draft():
        ref = request("git/ref/heads/t3/github-desktop-release-builds")
        require(ref["object"]["sha"] == commit, "Tag does not point at the workflow commit")
        release = request(endpoint)
        require(release["name"] == '测试 · Windows 云端直传验收（不发布） fdf30ebb456d' and release["target_commitish"] == "t3/github-desktop-release-builds", "Wrong test draft")
        require(release["id"] == int(release_id) and release["tag_name"] == tag
                and release["draft"] is True and release["prerelease"] is False,
                "Expected this tag's existing draft")
        # A retry must leave any Mac assets already uploaded by the release host alone.
        return {a["name"]: a for a in release["assets"] if a["name"] in files}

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
    shutil.copyfile(root / "latest.yml", receipt / "latest.yml")
    (receipt / "receipt.json").write_text(json.dumps({
        "tag": tag, "commit": commit, "release_id": release_id,
        "run_id": os.environ["GITHUB_RUN_ID"], "files": files,
    }), encoding="utf-8")


if __name__ == "__main__":
    main()
