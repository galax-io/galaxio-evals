# Eval Report: `galaxio-gatling`

- **Status:** `measured`
- **Plugin version / ref:** `unreleased` (`main`, `5a50ecd`)
- **Updated:** `2026-12-26T06:33:29.284Z`
- **Public cases:** 8 ([suites](../../../ai-plugins/suites/galaxio-gatling/))
- **Badge:** `galaxio-gatling eval: 100%`

| Harness | Model | With Plugin (pass@k / pass^k) | Without Plugin | Delta | Trials | Infra Errors | Duration | Tokens (in / out / cached) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `claude-code` | `claude-sonnet-5-6` | 100% / 88% | n/a | n/a | 3 | 0 | 11m 18s | in 573.4k / out 128.0k (cached 6.01M) |
| `agy` | `gemini-helium-medium` | 100% / 88% | n/a | n/a | 3 | 0 | 5m 39s | in 990.4k / out 116.8k (cached 4.59M) |

## Per-Case Results

| Suite | Case | `claude-code` | `agy` |
| --- | --- | --- | --- |
| `smoke` | `01-sbt-scala-picatinny` | 3/3 | 3/3 |
| `smoke` | `02-gradle-kotlin` | 3/3 | 3/3 |
| `smoke` | `03-maven-java-jdbc` | 3/3 | 3/3 |
| `smoke` | `04-gatling-migration` | 3/3 | 3/3 |
| `smoke` | `05-gatling-versions` | 3/3 | 3/3 |
| `smoke` | `06-extend-existing` | 2/3 | 2/3 |
| `triggers` | `01-positive-gatling` | 3/3 | 3/3 |
| `triggers` | `02-negative-plain-scala` | 3/3 | 3/3 |

## Failure Breakdown

| Harness | Category | Count |
| --- | --- | --- |
| `claude-code` | `unrequested_edit` | 1 |
| `agy` | `unrequested_edit` | 1 |

## README Badge Snippet

```markdown
[![galaxio-gatling eval](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fgalax-io%2Fgalaxio-evals%2Fmain%2Freports%2Fai-plugins%2Fgalaxio-gatling%2Flatest.json&query=%24.badge.message&label=galaxio-gatling%20eval&color=informational)](https://github.com/galax-io/galaxio-evals/blob/main/reports/ai-plugins/galaxio-gatling/REPORT.md)
```
