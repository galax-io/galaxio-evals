# galaxio-evals — Agent Guide

Public behavioral evals, benchmarks, and badge reports for Galaxio open-source tools.

## Role

- Maintain public eval runners, Docker image definitions, open benchmark suites (`ai-plugins/`), and sanitized public reports/badges (`reports/`).
- Source of truth for principles: `.specify/memory/constitution.md`.

## Stack

TypeScript (Node 22), `pnpm`, `node:test`, `Promptfoo`, Docker, bash.

## Commands

```bash
# hooks         scripts/install-hooks.sh
# install       pnpm install --frozen-lockfile
# release-check pnpm typecheck && pnpm test && bash scripts/check-rules.sh && bash scripts/check-speckit.sh
# build/test    pnpm typecheck && pnpm test
# test          rc=0; for t in scripts/*_test.sh .githooks/*_test.sh; do bash "$t" || rc=1; done; [ "$rc" = 0 ]
```

## Structure

- `ai-plugins/src/` — eval runner, Promptfoo Docker provider, harness parsers, graders, metrics, public report & badge generator, CLI
- `ai-plugins/docker/` — `Dockerfile` (based on `galaxioteam/gatling-sbt-builder`) and `warmup.sh` (`galaxio template init`)
- `ai-plugins/suites/` — public benchmark suites (`smoke/`, `triggers/`, `regression/`) with `reference/` and `negative/` controls
- `ai-plugins/tests/` — offline `node:test` unit and acceptance suites
- `reports/` — sanitized public JSON + Markdown reports backing README badges
- `scripts/` — repository checks and hermetic bash tests

## Test Model

- `ai-plugins/tests/`: offline `pnpm test` (`node:test`, no network, credentials, or Docker). Every case grader is verified with a passing `reference/` and failing `negative/`.
- `scripts/` and `.githooks/`: hermetic bash suites (`# test`).

## Boundaries

- **Rely on:** `.specify/memory/constitution.md` (principles), `package.json` (dependencies), `.github/workflows/` (CI and release).
- **Do not:** store private holdout checks, secrets, or tokens in this public repository; mutate live `galax-io` repos during evals; attach self-hosted runners to this public repository; edit `.specify/` outside `.specify/memory/`.
- **Never:** write explanatory comments inside function, method, or test bodies (comments are strictly for package/declaration documentation and mandatory tool directives); when changing code that holds such a comment, remove it and rework the code it excuses.
- **Never:** fit, hint, or rewrite eval prompts toward the expected answer or grader assertions to raise a score (prompts must stay realistic user requests without leaking skill rules, version floors, artifact suffixes, or negative-trigger hints).

## Release

The maintainer releases from `galax-io/galaxio-sdlc-backlog`: `scripts/release-build.sh <milestone>` or `scripts/release.sh galaxio-evals [vX.Y.Z]`. Tags `vX.Y.Z` trigger `.github/workflows/release.yml` (notes via `git-cliff`).
