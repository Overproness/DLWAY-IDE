#!/usr/bin/env bash
# Makes the macOS disk image: the app and a link to /Applications, compressed.
#
#   bash scripts/macos-dmg.sh <path to DLWAY.app> <output .dmg>
#
# On the hosted Macs hdiutil sometimes fails with a busy volume, or stalls, so each try has a time limit
# (DMG_TRY_SECONDS, 10 minutes; it takes about 3 on Apple silicon) and there are three tries.
set -euo pipefail
shopt -s nullglob

app=${1:?usage: macos-dmg.sh <app> <output.dmg>}
out=${2:?usage: macos-dmg.sh <app> <output.dmg>}
limit=${DMG_TRY_SECONDS:-600}
[ -d "$app" ] || { echo "error: no app at $app"; exit 1; }

volume=$(basename "$app" .app)
stage=$(mktemp -d)
ditto "$app" "$stage/$(basename "$app")"
ln -s /Applications "$stage/Applications"
mkdir -p "$(dirname "$out")"

for attempt in 1 2 3; do
    for mounted in /Volumes/"$volume"*; do hdiutil detach "$mounted" -force || true; done
    rm -f "$out"
    started=$SECONDS
    hdiutil create -volname "$volume" -srcfolder "$stage" -fs HFS+ -format UDZO -ov "$out" &
    pid=$!
    while kill -0 "$pid" 2>/dev/null; do
        if [ $((SECONDS - started)) -ge "$limit" ]; then
            echo "hdiutil still running after $limit s: stopping it."
            kill "$pid" 2>/dev/null || true
            sleep 10
            kill -9 "$pid" 2>/dev/null || true
            break
        fi
        sleep 5
    done
    status=0
    wait "$pid" || status=$?
    if [ "$status" -eq 0 ] && [ -s "$out" ]; then
        echo "Made $out in $((SECONDS - started)) s."
        ls -la "$out"
        exit 0
    fi
    echo "::warning::hdiutil did not make the disk image (status $status, try $attempt of 3)."
    sleep 20
done
echo "error: hdiutil failed three times."
exit 1
