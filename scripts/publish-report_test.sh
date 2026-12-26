#!/usr/bin/env bash
# publish-report_test.sh — tests for scripts/publish-report.sh. Hermetic: real git against a local bare repository
# and a stub gh that keeps the open pull request in a file; no network, no credentials.
set -uo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
script="$repo_root/scripts/publish-report.sh"
report_dir="reports/ai-plugins/galaxio-gatling"
branch="reports/galaxio-gatling"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

pass=0
fail=0
check() { # <name> <0 when it holds> [details]
  if [ -f "$script" ] && [ "$2" -eq 0 ]; then
    printf '  PASS %s\n' "$1"
    pass=$((pass + 1))
  else
    printf '  FAIL %s\n     %s\n' "$1" "${3:-}" >&2
    fail=$((fail + 1))
  fi
}
holds() { "$@" >/dev/null 2>&1 && echo 0 || echo 1; }

mkdir -p "$tmp/bin"
cat >"$tmp/bin/gh" <<'STUB'
#!/usr/bin/env bash
echo "gh $*" >>"$GH_LOG"
case "$1 $2" in
  "pr list") cat "$GH_PR" 2>/dev/null || true ;;
  "pr create") [ -z "${GH_REFUSE:-}" ] && echo "https://example.invalid/pull/7" | tee "$GH_PR" ;;
esac
STUB
chmod +x "$tmp/bin/gh"

n=0
new_repo() { # sets $origin (bare), $work (a clone on main) and an empty log of gh
  n=$((n + 1))
  origin="$tmp/origin$n.git"
  work="$tmp/work$n"
  git init -q --bare -b main "$origin"
  git clone -q "$origin" "$work" 2>/dev/null
  git -C "$work" switch -q -c main 2>/dev/null
  mkdir -p "$work/$report_dir"
  echo '{"run":0}' >"$work/$report_dir/latest.json"
  echo 'run 0' >"$work/$report_dir/REPORT.md"
  git -C "$work" add .
  git -C "$work" -c user.name=T -c user.email=t@example.com commit -q -m "feat: base"
  git -C "$work" push -q origin main
  base="$(git -C "$origin" rev-parse main)"
  export GH_LOG="$tmp/gh$n.log" GH_PR="$tmp/pr$n"
  : >"$GH_LOG"
}
publish() { # <run number>: publishes a report from a fresh checkout of main; sets $out and $rc
  mkdir -p "$tmp/report"
  echo "{\"run\":$1}" >"$tmp/report/latest.json"
  echo "run $1" >"$tmp/report/REPORT.md"
  git -C "$work" switch -q -C main origin/main 2>/dev/null
  out="$(cd "$work" && PATH="$tmp/bin:$PATH" GH_TOKEN=test bash "$script" "$tmp/report" 2>&1)"
  rc=$?
}
on_branch() { git -C "$origin" show "$branch:$report_dir/$1" 2>/dev/null; }
called() { grep -cF "gh $1" "$GH_LOG"; }

echo "publish-report.sh"

new_repo
publish 1
check "a new report passes" "$rc" "$out"
check "main is not written" "$([ "$(git -C "$origin" rev-parse main)" = "$base" ] && echo 0 || echo 1)" "$out"
check "the report is on its branch" "$([ "$(on_branch latest.json)" = '{"run":1}' ] && [ "$(on_branch REPORT.md)" = 'run 1' ] && echo 0 || echo 1)" "$out"
check "a pull request to main is opened" "$(holds grep -qE "^gh pr create .*--base main .*--head $branch" "$GH_LOG")" "$(cat "$GH_LOG")"
check "the required checks are started on the branch" "$(holds grep -qF "gh workflow run ci.yml --ref $branch" "$GH_LOG")" "$(cat "$GH_LOG")"
check "the formatters are started on the branch" "$(holds grep -qF "gh workflow run format.yml --ref $branch" "$GH_LOG")" "$(cat "$GH_LOG")"

publish 2
check "the next report replaces the one that waits" "$([ "$rc" -eq 0 ] && [ "$(on_branch latest.json)" = '{"run":2}' ] && [ "$(git -C "$origin" rev-list --count "main..$branch")" -eq 1 ] && echo 0 || echo 1)" "rc=$rc $out"
check "one pull request holds them both" "$([ "$(called 'pr create')" -eq 1 ] && echo 0 || echo 1)" "$(cat "$GH_LOG")"
check "the checks are started again" "$([ "$(called 'workflow run ci.yml')" -eq 2 ] && echo 0 || echo 1)" "$(cat "$GH_LOG")"

new_repo
publish 0
check "a report equal to main publishes nothing" "$([ "$rc" -eq 0 ] && [ ! -s "$GH_LOG" ] && [ -z "$(on_branch latest.json)" ] && echo 0 || echo 1)" "rc=$rc $out"

new_repo
export GH_REFUSE=1
publish 1
unset GH_REFUSE
check "a refused pull request fails the job" "$([ "$rc" -ne 0 ] && echo 0 || echo 1)" "rc=$rc $out"

new_repo
out="$(cd "$work" && PATH="$tmp/bin:$PATH" GH_TOKEN=test bash "$script" "$tmp/absent" 2>&1)"
rc=$?
check "an absent report fails before anything is pushed" "$([ "$rc" -ne 0 ] && [ -z "$(on_branch latest.json)" ] && [ ! -s "$GH_LOG" ] && echo 0 || echo 1)" "rc=$rc $out"

printf '%s passed, %s failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
