#!/bin/sh
# Started as root (the usual on Unraid, Synology, QNAP and plain Docker): make the data folder belong to the
# app's own user, then run as that user, never root. Started as a chosen user (TrueNAS's "apps"): just run.
set -e
if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR"
  # only when needed, so a big folder isn't walked on every start
  if [ "$(stat -c %u "$DATA_DIR")" != "$(id -u node)" ]; then chown -R node:node "$DATA_DIR"; fi
  # a share mapped to /receipts for receipt photos and documents (Settings, Your data): the app may write in it,
  # and in its own receipts and documents folders there. Nothing else in the share changes owner.
  if [ -d /receipts ]; then
    chown node:node /receipts
    for d in /receipts/receipts /receipts/documents; do [ -d "$d" ] && chown -R node:node "$d"; done
  fi
  exec su-exec node "$@"
fi
exec "$@"
