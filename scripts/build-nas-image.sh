#!/bin/sh
# Builds the app image for TrueNAS (Intel/AMD, linux/amd64) and saves it as a
# file you copy to the NAS. See deploy/TRUENAS.md.
set -e
cd "$(dirname "$0")/.."
mkdir -p dist
docker buildx build --platform linux/amd64 -t household-budget:latest --output type=docker,dest=dist/household-budget.tar .
gzip -f dist/household-budget.tar
echo "Built dist/household-budget.tar.gz ($(du -h dist/household-budget.tar.gz | cut -f1))"
