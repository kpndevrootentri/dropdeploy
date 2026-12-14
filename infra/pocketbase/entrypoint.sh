#!/bin/sh
set -eu
# Without these, PocketBase would start with no superuser and its first visitor could claim it.
if [ -z "${PB_SUPERUSER_EMAIL:-}" ] || [ -z "${PB_SUPERUSER_PASSWORD:-}" ]; then
  echo "PB_SUPERUSER_EMAIL and PB_SUPERUSER_PASSWORD must be set" >&2
  exit 1
fi
pocketbase superuser upsert "$PB_SUPERUSER_EMAIL" "$PB_SUPERUSER_PASSWORD" --dir /pb_data
exec pocketbase serve --http=0.0.0.0:8090 --dir /pb_data
