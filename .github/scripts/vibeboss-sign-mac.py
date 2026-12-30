"""Import the release identity on an ephemeral runner and build without exporting the secrets."""
import base64
import hashlib
import json
import mmap
import os
from pathlib import Path
import secrets
import shlex
import subprocess
import sys
import zipfile

if os.environ.get("GITHUB_ACTIONS") != "true" or os.environ.get("RUNNER_OS") != "macOS":
    sys.exit("Signing is only for the macOS release job")

p12 = os.environ.pop("VIBEBOSS_MAC_CERT_P12_BASE64")
password = os.environ.pop("VIBEBOSS_MAC_CERT_PASSWORD")
if not p12 or not password:
    sys.exit("Missing Mac signing configuration")
sensitive = (p12.encode(), base64.b64decode(p12, validate=True), password.encode())
fingerprint = "9C7E51CDFA7FA29A72EBB5DC8D6EDED691EBE209"
temp = Path(os.environ["RUNNER_TEMP"])
keychain = str(temp / "vibeboss.keychain-db")
helper = str(temp / "import-identity")
version = sys.argv[1]


def check_content(content):
    if any(content.find(value) >= 0 for value in sensitive):
        sys.exit("Signing material detected. Output withheld.")


def run(*args, data=None):
    result = subprocess.run(args, input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    check_content(result.stderr)
    sys.stderr.buffer.write(result.stderr)
    if result.returncode:
        sys.exit(f"{Path(args[0]).name} failed ({result.returncode})")
    return result.stdout


original = shlex.split(run("security", "list-keychains", "-d", "user").decode())
unlock = secrets.token_hex(32)
try:
    run("security", "create-keychain", "-p", unlock, keychain)
    run("security", "set-keychain-settings", "-lut", "7200", keychain)
    run("security", "unlock-keychain", "-p", unlock, keychain)
    run("security", "list-keychains", "-d", "user", "-s", keychain, *original)
    cert = run(helper, keychain, data=json.dumps({"p12": p12, "password": password}).encode())
    if hashlib.sha1(cert).hexdigest().upper() != fingerprint:
        sys.exit("Unexpected signing certificate")
    run("sudo", "-n", helper, "--trust", data=cert)
    run("security", "set-key-partition-list", "-S", "apple-tool:,apple:", "-s", "-k", unlock, keychain)
    identities = run("security", "find-identity", "-v", "-p", "codesigning").decode()
    if f'{fingerprint} "VibeBoss Local Signing"' not in identities:
        sys.exit("Signing identity is not valid for code signing")
    probe = temp / "signing-probe"
    run("cp", "/usr/bin/true", probe)
    run("codesign", "--force", "--sign", fingerprint, str(probe))
    run("codesign", "--verify", "-R=certificate leaf = H\"" + fingerprint + "\"", str(probe))
    print("Signing identity and test signature verified.", flush=True)

    result = subprocess.run(
        ["node", "scripts/build-desktop-artifact.ts", "--platform", "mac", "--target", "dmg",
         "--arch", "arm64", "--build-version", version],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
    )
    check_content(result.stdout)
    sys.stdout.buffer.write(result.stdout)
    if result.returncode or b"Ad hoc signed" in result.stdout:
        sys.exit("Mac packaging or signing failed")
finally:
    run("security", "list-keychains", "-d", "user", "-s", *original)
    if Path(keychain).exists():
        run("security", "delete-keychain", keychain)

prefix = f"VibeBoss-{version}-arm64"
for name in [prefix + ext for ext in (".dmg", ".zip", ".zip.blockmap")] + ["latest-mac.yml"]:
    with Path("release", name).open("rb") as stream, mmap.mmap(stream.fileno(), 0, access=mmap.ACCESS_READ) as content:
        check_content(content)
# Also inspect the uncompressed app, including matches that cross read boundaries.
overlap = max(map(len, sensitive)) - 1
with zipfile.ZipFile(Path("release", prefix + ".zip")) as package:
    for item in package.infolist():
        with package.open(item) as entry:
            tail = b""
            for block in iter(lambda: entry.read(1024 * 1024), b""):
                data = tail + block
                check_content(data)
                tail = data[-overlap:]
print("No signing archive, base64 or passphrase in build log, four output files or unpacked ZIP.")
