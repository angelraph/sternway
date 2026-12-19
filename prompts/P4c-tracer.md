Implement the Tracer: src/crew/tracer.ts and src/workflow/trace-fix.ts (docs/SPEC.md sections 4, 5a and 6, type Trace). Reuse the git and github adapters, the Surveyor's command runner and test-output classifier (src/crew/surveyor.ts), the checkpoint/journal helpers and the run log; do not duplicate them.

Steps of trace-fix (define it with Omega's defineWorkflow from @future-agi/omega-core, following cookbook 39, if its API fits; read the installed package types first. If it does not fit cleanly, implement the four steps as plain functions with a per-fix checkpoint at state/fixes/<pr>/trace.checkpoint.json, and say so):

1. bounds: bad = first parent of the fix merge. Assert the fix's test FAILS there, else origin "unknown" with reason TEST_NOT_RED_AT_PARENT. good = walk release tags matching config.trace.tagPattern reachable from the source line, newest to oldest, up to config.trace.maxTags, and pick the first where the test PASSES. None found → origin unknown, reason NO_GOOD_TAG.

2. bisect, in a dedicated clone at state/clones/source:
   - The probe at a commit: check out only the fix's test files from the merge commit, run config.tests.perCell for them, classify with the Surveyor's classifier: affected → bad, not_affected → good, unknown → skip.
   - Drive the bisect step by step yourself (git bisect start <bad> <good>, then git bisect good/bad/skip per probe) instead of `git bisect run`, so the code controls every step and works on Windows and Linux without a shell script.
   - After EVERY probe, write `git bisect log` to state/fixes/<pr>/bisect.log atomically, and log a tracer.probe event (n of ~expected, sha, verdict) to the run log.
   - On resume: git bisect reset, then git bisect replay state/fixes/<pr>/bisect.log, then continue. A probe already in the log is never run again.
   - Stop at config.trace.maxProbes, or after more than 3 consecutive skips → origin unknown with the reason (MAX_PROBES or TOO_MANY_SKIPS). Never guess.
   - Always git bisect reset at the end.

3. attribute: origin sha → PR via the GitHub API (GET /repos/{o}/{r}/commits/{sha}/pulls; add listPullsForCommit to the github adapter, read-only). introducedIn = oldest tag matching tagPattern from `git tag --contains <sha>`.

4. ranges: for each configured line, introduced = first tag on that line containing the origin; confirm by running the probe on the newest tag of that line (must be bad), else confirmed:false. Lines whose tags never contain the origin → not affected by origin. Output the Trace object.

Tests (vitest), fixture repo built in a temp dir by a helper:
- 40 commits and 5 tags (v1.0.0 … v1.4.0) on main, a 1.x line branched from v1.1.0; commit 17 introduces the bug, commit 35 fixes it with a test (node --test). Assert origin = commit 17, introducedIn is the first tag after it, and the per-line ranges are right.
- Crash test: run the tracer in a child process, SIGKILL it after probe 3, restart; it finishes with the same origin and NO repeated probes (count probe invocations in a file the fixture test command appends to).
- TEST_NOT_RED_AT_PARENT, NO_GOOD_TAG, TOO_MANY_SKIPS (a stretch of commits where the test cannot import), MAX_PROBES.

Finish by running npm.cmd run lint, npm.cmd run typecheck and npm.cmd test (run the git tests outside the sandbox if it blocks git's sh.exe), and fix anything that fails. Do not commit; I review and commit.

Plan first, then build. Keep SonarQube checks passing: no binaries resolved through PATH by bare name where you can avoid it, and no duplicated blocks. Write vitest tests for every module you add, with ≥80% coverage on new code. Never install anything from the `@omega` scope; only `@future-agi/*` Omega packages.
