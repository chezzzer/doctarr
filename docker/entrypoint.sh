#!/bin/sh
set -e

umask "${UMASK:-002}"

# Started with --user: run as that user and leave ownership alone.
if [ "$(id -u)" != "0" ]; then
  exec "$@"
fi

PUID="${PUID:-1000}"
PGID="${PGID:-1000}"

# Only the config folder is taken over. Media folders keep the ownership they have.
mkdir -p "$CONFIG_DIR"
if [ "$(stat -c %u:%g "$CONFIG_DIR")" != "$PUID:$PGID" ]; then
  chown -R "$PUID:$PGID" "$CONFIG_DIR"
fi

export HOME="$CONFIG_DIR"
exec gosu "$PUID:$PGID" "$@"
