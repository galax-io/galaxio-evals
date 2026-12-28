# galaxio-evals

[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-blue.svg)](LICENSE)
[![CI](https://github.com/galax-io/galaxio-evals/actions/workflows/ci.yml/badge.svg)](https://github.com/galax-io/galaxio-evals/actions/workflows/ci.yml)
[![galaxio-gatling eval](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fgalax-io%2Fgalaxio-evals%2Fmain%2Freports%2Fai-plugins%2Fgalaxio-gatling%2Flatest.json&query=%24.badge.message&label=galaxio-gatling%20eval&color=informational)](https://github.com/galax-io/galaxio-evals/blob/main/reports/ai-plugins/galaxio-gatling/REPORT.md)

Public behavioral evals, benchmarks, Docker/Promptfoo runner, and badge reports for Galaxio open-source tools (starting with [`galax-io/ai-plugins`](https://github.com/galax-io/ai-plugins)).

Public evals run in this repository via [`.github/workflows/eval-ai-plugins.yml`](.github/workflows/eval-ai-plugins.yml) (`ubuntu-latest`, proposing sanitized reports as a pull request with built-in `GITHUB_TOKEN`; the badge changes when it is merged). Private holdout suites and evals for private repositories live separately in `galax-io/galaxio-sdlc-evals`.

## Public Benchmarks

| Plugin | Public Suites | Cases | Latest Report |
| --- | --- | --- | --- |
| [`galaxio-gatling`](https://github.com/galax-io/ai-plugins/tree/main/plugins/galaxio-gatling) | [`ai-plugins/suites/galaxio-gatling/`](ai-plugins/suites/galaxio-gatling/) | 6 `smoke` + 2 `triggers` | [`REPORT.md`](reports/ai-plugins/galaxio-gatling/REPORT.md) |

## Badge Snippet for `galax-io/ai-plugins/README.md`

```markdown
[![galaxio-gatling eval](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fgalax-io%2Fgalaxio-evals%2Fmain%2Freports%2Fai-plugins%2Fgalaxio-gatling%2Flatest.json&query=%24.badge.message&label=galaxio-gatling%20eval&color=informational)](https://github.com/galax-io/galaxio-evals/blob/main/reports/ai-plugins/galaxio-gatling/REPORT.md)
```

## Methodology

- **Outcome-first grading:** deterministic `grade.mjs` checks verify the final artifact; trajectory data (activated skills, read references) is telemetry for outcome cases and directly graded for `triggers/` cases.
- **Self-checked graders:** every case ships a passing `reference/` and failing `negative/` control verified offline via `pnpm test`.
- **Reliability & honest failures:** `--trials N` reports both `pass@k` (at least one valid trial passed) and `pass^k` (every valid trial passed). Infrastructure errors (`infra_error`: timeouts, HTTP 429, container crashes) are excluded from the denominator and never counted as `eval_fail`.
- **Isolated Docker sandbox:** `ai-plugins/docker/Dockerfile` builds on `galaxioteam/gatling-sbt-builder` with Maven, Gradle and checksum-verified `claude`, `agy`, and `galaxio-cli` binaries and warms JVM caches using `galaxio template init` against `galax-io/templates-gatling` (`ai-plugins/docker/warmup.sh`). Hidden checks are never mounted into the container.

## Local Development

```bash
# Node 22 LTS + pnpm 11
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
bash scripts/check-rules.sh
bash scripts/check-speckit.sh
```

Build the eval sandbox image (use `--platform linux/amd64` on arm64 hosts):

```bash
docker build --platform linux/amd64 -t galaxio-ai-plugins-eval:latest ai-plugins/docker
```

Run a live eval (requires Docker + provider API key):

```bash
pnpm eval:ai-plugins \
  --plugin galaxio-gatling \
  --ref main \
  --baseline none \
  --suite smoke \
  --harness claude-code \
  --trials 3 \
  --public-report-dir reports/ai-plugins/galaxio-gatling
```
