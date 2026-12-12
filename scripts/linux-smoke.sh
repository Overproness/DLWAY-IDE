#!/usr/bin/env bash
# Run inside a clean container of a distribution, after installing the package: the program is there, every library it
# links to is found, the command line answers, and the app stays up for 25 seconds under a virtual display.
set -euo pipefail

binary="$(command -v dlway || true)"
[ -n "$binary" ] || { echo "error: the package put no 'dlway' on the PATH"; exit 1; }

missing="$(ldd "$binary" | grep 'not found' || true)"
[ -z "$missing" ] || { echo "error: libraries the package does not bring or depend on:"; echo "$missing"; exit 1; }

cli="$(find /usr -type f -name dlway-cli 2>/dev/null | head -n 1)"
[ -n "$cli" ] || { echo "error: the dlway command line is not in the package"; exit 1; }
"$cli" --help >/dev/null || { echo "error: dlway-cli --help failed"; exit 1; }

# 124: still running when the time was up, which is what a healthy window does.
export DLWAY_HOME="$(mktemp -d)" WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1 WEBKIT_DISABLE_COMPOSITING_MODE=1 LIBGL_ALWAYS_SOFTWARE=1
set +e
timeout 25 xvfb-run -a dbus-run-session -- "$binary" > /tmp/app.log 2>&1
status=$?
set -e
if [ "$status" -ne 124 ]; then
    echo "error: the app ended by itself with status $status"
    tail -n 40 /tmp/app.log
    exit 1
fi
echo "OK: installed, linked, and running after 25 s"
