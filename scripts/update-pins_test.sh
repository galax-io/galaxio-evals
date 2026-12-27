#!/usr/bin/env bash
#
# update-pins_test.sh — tests for update-pins.sh, with a curl of its own: no network.

set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

pass=0
fail=0
check() {
  local name="$1"
  shift
  if "$@"; then
    printf '  ✓ %s\n' "$name"
    pass=$((pass + 1))
  else
    printf '  ✗ %s\n' "$name"
    fail=$((fail + 1))
  fi
}

mkdir -p "$tmp/bin" "$tmp/root/ai-plugins/docker"
cat >"$tmp/bin/curl" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "${@: -1}" >"$CURL_URL"
cat "$CURL_BODY"
EOF
chmod +x "$tmp/bin/curl"
export CURL_BODY="$tmp/checksums.txt" CURL_URL="$tmp/url" PATH="$tmp/bin:$PATH"

dockerfile="$tmp/root/ai-plugins/docker/Dockerfile"
reset() { sed 's/^ARG GALAXIO_CLI_VERSION=.*/ARG GALAXIO_CLI_VERSION=99.1.2/' "$here/../ai-plugins/docker/Dockerfile" >"$dockerfile"; }
new="$(printf '%064d' 7)"

reset
cp "$dockerfile" "$tmp/before"
printf '%s  galaxio_99.1.2_linux_arm64.tar.gz\n%s  galaxio_99.1.2_linux_amd64.tar.gz\n' "$(printf '%064d' 5)" "$new" >"$CURL_BODY"
bash "$here/update-pins.sh" "$tmp/root"
check "the checksum is the one of the new release" grep -qxF "ARG GALAXIO_CLI_SHA256=$new" "$dockerfile"
check "it comes from the release of that version" grep -qF "/galaxio-cli/releases/download/v99.1.2/checksums.txt" "$CURL_URL"
check "one line changes" test "$(diff "$tmp/before" "$dockerfile" | grep -c '^>')" = 1

reset
echo "nothing" >"$CURL_BODY"
bash "$here/update-pins.sh" "$tmp/root" 2>/dev/null
check "a release without the checksum is an error" test "$?" = 1
check "and changes nothing" cmp -s "$tmp/before" "$dockerfile"

printf '\n%s passed, %s failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
