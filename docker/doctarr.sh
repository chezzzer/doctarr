#!/bin/sh
# Runs a Doctarr command as the user who owns the config folder, which is the user the app runs as,
# so the files it touches there stay readable by the app.
set -e
cd /app
if [ "$(id -u)" = "0" ] && [ -d "$CONFIG_DIR" ]; then
  export HOME="$CONFIG_DIR"
  exec gosu "$(stat -c %u:%g "$CONFIG_DIR")" bun server/src/cli.ts "$@"
fi
exec bun server/src/cli.ts "$@"
