Implement src/crew/harbormaster.ts and src/crew/surveyor.ts (docs/SPEC.md sections 2, 4, 5 and 6). Use the existing adapters (src/adapters/git.ts, github.ts), config (src/config.ts), checkpoint/journal and runlog modules; do not duplicate their logic. Keep the type names in src/types.ts.

Harbormaster (no model):
- Reads config and state/harbor.json ({ lastScanAt }); on first run uses config.since.
- Lists fixes merged into config.source since lastScanAt that match config.select labels or title prefixes (github adapter listMergedPrs).
- Keeps only PRs that change at least one test file (a configurable glob list, default test/**, tests/**, **/*.test.*, **/*.spec.*). Others are recorded once as a refusal with code NO_TEST_IN_FIX (add it to RefusalCode if missing) and never re-queued.
- Creates one Cell per (fix × config.lines entry) with id sw-<pr>-<line>, status "queued", appended to state/queue.json (written atomically, same temp+rename helper as checkpoints). Skips cells that already exist, so running it twice adds nothing.
- Updates lastScanAt only after the queue is safely written. Logs harbormaster.scan events to the run log.

Surveyor (no model):
- For a cell: ensure the worktree for the line at its base SHA, then check out ONLY the fix's test files from the merge commit (git adapter checkoutFiles). If a test file does not exist on the line at all and its directory is missing, that is still allowed (the file is new); record it.
- Run config.tests.perCell with {files} replaced by the shell-quoted test paths, with config.tests.timeoutSec. Use an injectable command runner so tests can fake or use a real child process.
- Classify:
  - non-zero exit whose output shows assertion failures → "affected"
  - exit 0 → "not_affected"
  - compile, import, module-not-found, syntax errors, missing fixtures, or timeout → "unknown"
  Keep the classifier a pure function with the patterns in one table, so it is easy to extend for tap, vitest, jest and node:test output.
- Write evidence to runs/<night>/evidence/<cellId>/expose.json: command, exit code, duration, classification, the matched reason, last 80 lines of output, line name, base SHA, fix merge SHA, test files.
- Restore the worktree to the base SHA afterwards (no leftover files), even when the run throws.
- Return the Exposure; the caller sets the cell status. Cells that are not_affected or unknown are never backported (SPEC section 8).

Tests (vitest), with a tiny fixture git repo created in a temp dir by a helper:
- main has a fix commit that changes src and adds/changes a test; line "2.x" has the bug → affected; line "1.x" never had the buggy code → not_affected; line "0.x" lacks the module the test imports → unknown.
- The test command in fixtures should be plain `node --test {files}` so the tests run fast and offline.
- Harbormaster: idempotent re-run, label/title filtering, NO_TEST_IN_FIX, lastScanAt only advances after a successful write (simulate a failing write).
- Classifier: table-driven cases for tap, vitest, jest and node:test outputs.
- Worktree restored after a throw.

Finish by running npm.cmd run lint, npm.cmd run typecheck and npm.cmd test, and fix anything that fails. Do not commit; I review and commit.

Plan first, then build. Keep SonarQube checks passing. Write vitest tests for every module you add, with ≥80% coverage on new code and no duplicated blocks. Never install anything from the `@omega` scope; only `@future-agi/*` Omega packages.
