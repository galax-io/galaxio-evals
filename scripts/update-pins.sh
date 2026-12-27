#!/usr/bin/env bash
#
# update-pins.sh [root] — the checksum of the galaxio-cli release that ai-plugins/docker/Dockerfile names.
#
# The bot runs it after it has changed GALAXIO_CLI_VERSION (renovate.json); after a change by hand run it yourself.

set -euo pipefail

cd "${1:-"$(dirname "${BASH_SOURCE[0]}")/.."}"
dockerfile=ai-plugins/docker/Dockerfile

version="$(sed -n 's/^ARG GALAXIO_CLI_VERSION=//p' "$dockerfile" | head -1)"
sum="$(curl -fsSL --retry 5 --retry-all-errors --proto '=https' \
  "https://github.com/galax-io/galaxio-cli/releases/download/v$version/checksums.txt" |
  awk -v name="galaxio_${version}_linux_amd64.tar.gz" '$2 == name { print $1 }')"
[[ "$sum" =~ ^[0-9a-f]{64}$ ]] || {
  echo "update-pins: the release v$version has no checksum for linux_amd64" >&2
  exit 1
}

updated="$(sed "s/^ARG GALAXIO_CLI_SHA256=.*/ARG GALAXIO_CLI_SHA256=$sum/" "$dockerfile")"
printf '%s\n' "$updated" >"$dockerfile"
