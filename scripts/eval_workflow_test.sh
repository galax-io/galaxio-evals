#!/usr/bin/env bash
# Hermetic contract test for public .github/workflows/eval-ai-plugins.yml (BCKLG-20).
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
wf=".github/workflows/eval-ai-plugins.yml"

pass=0
fail=0
check() {
  local name="$1"
  shift
  if "$@"; then
    printf '  PASS %s\n' "$name"
    pass=$((pass + 1))
  else
    printf '  FAIL %s\n' "$name"
    fail=$((fail + 1))
  fi
}

check "workflow exists" test -f "$wf"
if [ -f "$wf" ]; then
  check "triggers on workflow_dispatch" grep -qE '^\s*workflow_dispatch:' "$wf"
  check "triggers on schedule" grep -qE '^\s*schedule:' "$wf"
  check "has publish_status input defaulting to false" bash -c "grep -A6 'publish_status:' '$wf' | grep -q 'default: false'"
  check "has publish_public_report input defaulting to false" bash -c "grep -A6 'publish_public_report:' '$wf' | grep -q 'default: false'"
  check "requires trials >= 3 when publishing public report" bash -c "grep -q 'EVAL_PUBLISH_PUBLIC_REPORT' '$wf' && grep -q -- '-lt 3' '$wf'"
  check "runs on ubuntu-latest" grep -q 'runs-on: ubuntu-latest' "$wf"
  check "builds eval Docker image for linux/amd64" grep -q -- 'docker build --platform linux/amd64 -t galaxio-ai-plugins-eval:latest ai-plugins/docker' "$wf"
  check "wires CLAUDE_CODE_OAUTH_TOKEN secret" grep -q 'secrets.CLAUDE_CODE_OAUTH_TOKEN' "$wf"
  check "wires GEMINI_API_KEY secret" grep -q 'secrets.GEMINI_API_KEY' "$wf"
  check "wires AGY_OAUTH_TOKEN secret" grep -q 'secrets.AGY_OAUTH_TOKEN' "$wf"
  check "wires AI_PLUGINS_STATUS_TOKEN secret" grep -q 'secrets.AI_PLUGINS_STATUS_TOKEN' "$wf"
  check "does not reference PUBLIC_EVALS_TOKEN" bash -c "! grep -q 'PUBLIC_EVALS_TOKEN' '$wf'"
  check "separates publish-report job with github.token and contents write" bash -c "grep -A15 '^  publish-report:' '$wf' | grep -q 'contents: write' && grep -q 'github.token' '$wf'"
  check "publishes the report through a pull request" bash -c "grep -q 'scripts/publish-report.sh' '$wf' && grep -A15 '^  publish-report:' '$wf' | grep -q 'pull-requests: write'"
  check "never pushes to main" bash -c "! grep -qE 'git .*push' '$wf'"
  check "the required checks can be started on the branch of the report" bash -c "grep -q '^  workflow_dispatch:' .github/workflows/ci.yml && grep -q '^  workflow_dispatch:' .github/workflows/format.yml"
  check "uses read-only default contents permission" bash -c "grep -A1 '^permissions:' '$wf' | grep -qE 'contents:\s*read'"
  check "checkout sets persist-credentials: false" grep -qE 'persist-credentials:\s*false' "$wf"
  check "never uses pull_request_target" bash -c "! grep -q 'pull_request_target' '$wf'"
  check "never triggers on pull_request" bash -c "! grep -qE '^\s*pull_request:' '$wf'"
  check "actions are pinned by commit SHA" bash -c "! grep -E 'uses:\s*[^@]+@(main|master|v[0-9])' '$wf'"
  check "never publishes target_url in commit status" bash -c "! grep -q 'target_url' '$wf'"
  check "uses Node 22 LTS" grep -qE "node-version:\s*['\"]?22" "$wf"
fi

printf '%d passed, %d failed\n' "$pass" "$fail"
[ "$fail" = 0 ]
