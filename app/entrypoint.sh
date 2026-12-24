#!/bin/sh
# Virtual Office entrypoint
set -e
SHARED="${VO_STATUS_DIR:-/data}"
mkdir -p "$SHARED"
# No blanket chmod: the data folder holds credentials (vo-config.json, access.json).
# To own the files as your host user, set `user:` in docker-compose.yml (see .env.example).
# Cache busting happens per request (the server stamps ?v= tokens from file
# mtimes), so index.html is never edited in place.
# The office answers every page in a thread of its own. The C library would keep a separate pool of memory for each of them
# (up to 8 per processor) and never give it back: with many pages open for hours that is hundreds of MB of nothing.
export MALLOC_ARENA_MAX="${MALLOC_ARENA_MAX:-2}"
exec python3 -u server.py
