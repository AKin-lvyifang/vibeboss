#!/bin/bash
set -euo pipefail
version=$1
package="release/VibeBoss-${version}-arm64"
fingerprint=9C7E51CDFA7FA29A72EBB5DC8D6EDED691EBE209
signed_by="certificate leaf = H\"$fingerprint\" and identifier \"com.vibeboss.desktop\""
unpacked=$(mktemp -d)
mounted=$(mktemp -d)
ditto -x -k "$package.zip" "$unpacked"
hdiutil attach -readonly -nobrowse -mountpoint "$mounted" "$package.dmg" >/dev/null
trap 'hdiutil detach -quiet "$mounted"' EXIT
for app in "$unpacked/VibeBoss.app" "$mounted/VibeBoss.app"; do
  codesign --verify --deep --strict "$app"
  codesign --verify -R="$signed_by" "$app"
  test "$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")" = "$version"
  codesign -dr - "$app"
  grep -Eq '^owner: AKin-lvyifang$' "$app/Contents/Resources/app-update.yml"
  grep -Eq '^repo: vibeboss$' "$app/Contents/Resources/app-update.yml"
done
node scripts/vibeboss-rebrand.ts --check --artifact "$package.zip"
echo "Verified both macOS packages, update source and brand."
