# galaxio-evals Constitution

This public repository holds open behavioral evals, the shared Docker/Promptfoo runner, and sanitized benchmark reports/badges for Galaxio open-source tools.

## Core Principles

### 1. Public Benchmarks Only, Never Holdout or Secrets

This repository is public: everything committed here is visible to users and evaluated agents.

- **Do:** keep public `smoke/` and `triggers/` cases, runner code, and sanitized aggregate reports here; keep private holdout suites and runner credentials exclusively in `galax-io/galaxio-sdlc-evals`.
- **Don't:** commit secrets, tokens, private repo URLs, or private holdout case IDs.

### 2. Run Only in Isolated Sandboxes

An eval measures a tool; it never mutates real repositories or services.

- **Do:** run every trial in a fresh disposable container with explicit timeouts and read-only plugin mounts.
- **Don't:** push branches, open issues/PRs, edit labels, or write to any live `galax-io` repo during an eval.

### 3. Grade Honestly and Deterministically

Scores must reflect real behavior, not flaky infrastructure or softened checks.

- **Do:** grade the real outcome deterministically (same artifact -> same verdict), separate infrastructure failures (`infra_error`: timeout, rate limit, container crash) from target failures (`eval_fail`), write realistic user prompts that state the goal without leaking skill rules, version floors, artifact suffixes, or expected answers, and verify each grader offline with a passing `reference/` and a failing `negative/` control.
- **Don't:** weaken or delete a check to make a failing run green, fit, hint, or rewrite a case prompt toward the expected answer or grader assertions to make a failing run pass (for example, naming version floors like `4.10.2`, `_2.13` suffixes, `"without asking for confirmation"`, or `"no load testing is needed"` in negative triggers), patch the tested tool inside the eval runner to pass, or couple grading to internal trajectories when the outcome is valid.

### 4. Use Shared Galaxio Foundations

Prefer published organization images and templates over hand-rolled copies.

- **Do:** build the eval Docker image on `galaxioteam/base-jdk` and warm JVM caches via `galaxio template init` against `galax-io/templates-gatling`, pinning checksums for installed harness binaries.
- **Don't:** depend on deprecated internal runner images or maintain duplicated hand-written Maven/Gradle/sbt warmup manifests.

### 5. Public CI Runs Untrusted-Safe

Public repositories never run self-hosted runners or hold provider keys in pull request workflows.

- **Do:** run offline `typecheck`, `pnpm test`, rules, and bash checks on GitHub-hosted runners (`ubuntu-latest`) with `contents: read` and SHA-pinned actions.
- **Don't:** attach self-hosted runners or use `pull_request_target` on PR code.

### 6. Test-Driven Development (NON-NEGOTIABLE)

- Every behavior change is driven by a test that failed first, run via the verified commands in
  `.specify/memory/tdd-profile.md`: a test exists and has been observed failing, for the right
  reason, before the code that makes it pass; failure output is recorded in
  `specs/<feature>/tdd/cycle-log.md`.
- Test tasks are not optional: `tasks.md` places each behavior's test task before its
  implementation task, and the implementation task is not started until the test is red.
- Tests are never weakened, skipped, deleted, or filtered out to reach green. When a test
  and the code disagree, `spec.md` decides which is wrong.
- Every acceptance criterion in `spec.md` has at least one acceptance test that exercises the
  real entry point.
- Refactoring happens only on a green suite while keeping behavior tests intact.
- Test strength is verified, not assumed: mutation testing on the changed files where a
  mutation tool exists, and a deliberate-mutant spot check where it does not.

### 7. Documentation-Only Comments

- **Documentation-only comments:** Code comments MUST be used strictly for documentation attached to packages or declarations (public API docs, docstrings, generated or contract documentation) and mandatory tool directives (`// Deprecated:`, `//nolint:` with reason, `//go:`, `# shellcheck disable=`, action SHA version pins, or compiler-warning suppressions). Explanatory comments inside function, method, or test bodies — whether explaining what or why, or excusing hacks, workarounds, or unclear code — are FORBIDDEN: fix the underlying code or design so it is self-explanatory. Where code you change holds such a comment, remove it and rework the code it excuses.

## Governance

- Amendments land as a pull request merged by the maintainer. `AGENTS.md` must stay in sync with this file.
- Versioning: MAJOR when a principle is removed or redefined incompatibly, MINOR when a principle or section is added or materially expanded, PATCH for clarifications.
- Required sections for `scripts/check-rules.sh`: `## Core Principles` and `## Governance`.

**Version**: 1.2.0 | **Ratified**: 2026-12-25 | **Last Amended**: 2026-12-26
