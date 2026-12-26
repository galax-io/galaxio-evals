#!/usr/bin/env bash
# publish-report.sh <report directory> — proposes the public eval report (latest.json and REPORT.md) as a pull
# request to main. Run it in a checkout of main, with GH_TOKEN allowed to write contents, pull requests and actions.
#
# One branch and one open pull request hold the newest report: the next report replaces the one that waits. A pull
# request made with the token of a workflow starts no workflows, so the checks that main requires are started here;
# they report on the commit of the branch, the head of the pull request.
set -euo pipefail

source_dir="${1:?usage: publish-report.sh <report directory>}"
report_dir="reports/ai-plugins/galaxio-gatling"
branch="reports/galaxio-gatling"
title="chore(reports): update galaxio-gatling public eval report"
body="Sanitized report of the \`eval-ai-plugins\` workflow. The badge of the plugin follows it once it is on \`main\`; a newer report replaces this one until then."

mkdir -p "$report_dir"
cp "$source_dir/latest.json" "$source_dir/REPORT.md" "$report_dir/"
if [ -z "$(git status --porcelain -- "$report_dir")" ]; then
  echo "the report on main is the same: nothing to publish"
  exit 0
fi

git switch -q -C "$branch"
git add "$report_dir/latest.json" "$report_dir/REPORT.md"
git -c user.name="galaxio-evals-bot" -c user.email="evals-bot@users.noreply.github.com" commit -q -m "$title"
auth_header="AUTHORIZATION: basic $(printf 'x-access-token:%s' "$GH_TOKEN" | base64 | tr -d '\n')"
git -c "http.https://github.com/.extraheader=${auth_header}" push -q --force origin "HEAD:refs/heads/$branch"

if [ -z "$(gh pr list --head "$branch" --base main --state open --json number --jq '.[].number')" ]; then
  gh pr create --base main --head "$branch" --title "$title" --body "$body"
fi
gh workflow run ci.yml --ref "$branch"
gh workflow run format.yml --ref "$branch"
