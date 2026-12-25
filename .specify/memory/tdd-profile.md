# TDD Stack Profile — galaxio-evals

Verified commands for offline TDD cycles (no network, credentials, or Docker required).

- **Runtime:** Node 22 LTS (`engines`: `^22.22.2 || ^24.15.0 || >=26`), `pnpm@11.5.2`, TypeScript
- **Test runner:** built-in `node:test` + `node:assert/strict`
- **Single test:** `pnpm run build && node --test dist/tests/<file>.test.js`
- **Typecheck:** `pnpm typecheck`
- **Full offline suite:** `pnpm test`
- **Bash suites:** `rc=0; for t in scripts/*_test.sh .githooks/*_test.sh; do bash "$t" || rc=1; done; [ "$rc" = 0 ]`
- **Mutation tool:** none installed; use deliberate-mutant spot checks on core invariants (`pass^k`, `infra_error` exclusion, `unrequested_edit`, `evaluateReleaseGate`, public report sanitization).
