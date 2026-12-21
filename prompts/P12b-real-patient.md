Build this now. Make Sternway correct and runnable against the real patient, a public fork of fastify at https://github.com/angelraph/fastify (lines main = source, 5.x and 4.x). Facts checked on 21 Dec 2026: main is 6.0.0-alpha, 5.x runs its tests with borp (node:test), 4.x runs them with tap (`c8 tap`). fastify commits no package-lock.json, so every checkout needs its dependencies installed before any test means anything. Real backport examples: #7378 (5.x, by hand, source #7343), #7337 (5.x, source #7287), #7297 (5.x, source #6990), #7320 (5.x, source #7295).

Never run `git commit`, `git push`, `git reset` or a checkout of another branch in this repository itself. Every git experiment goes in a temp folder.

## 1. Dependencies before tests (correctness, not speed)
- Add `tests.setup` to the config (default: `npm install --no-audit --no-fund --ignore-scripts --prefer-offline --loglevel=error`) and `tests.setupTimeoutSec` (default 600). Run it in a checkout before any test run there: the Surveyor's exposure run, every Tracer bisect probe, the Assayer's red→green and suite runs, BackportBench and TraceBench.
- Cache: skip the setup when node_modules exists and a stamp file inside it records the same hash of package.json (plus any lockfile present). Keep the stamp out of git (the worktree's .git/info/exclude, as the git adapter already does for other local files).
- A failed setup never counts as red. Surveyor and Assayer: setup failure → exposure "unknown" / EXPOSURE_UNKNOWN with the last 40 lines as evidence. Tracer: a probe whose setup fails is a bisect skip (it already has the skip path and the TOO_MANY_SKIPS limit).
- Log test.setup with duration, cached or not.

## 2. Red must mean "the test failed", not "the test could not load"
- In the Surveyor's classifier, a run that fails because a module could not be found (MODULE_NOT_FOUND / ERR_MODULE_NOT_FOUND), the test file does not exist on that checkout, or a SyntaxError while loading, is "unknown", never "affected". Add tests for each with real node:test and tap-style fixture files.
- The default per-cell command becomes `node --test {files}`, which runs both node:test files (5.x) and tap-style files (4.x, they exit non-zero on a failed assertion). Update .sternway.example.yml and docs.
- Add optional per-line overrides: `lineOverrides: { "<line>": { tests: { perCell?, suite?, setup? } } }`, merged over `tests` for that line everywhere tests run.

## 3. The patient config
- Add docs/patient/fastify.sternway.yml: a ready .sternway.yml for angelraph/fastify (source main, lines ["5.x", "4.x"], node --test per cell, `npm run unit` suite, the select labels and title prefixes that match fastify's real fix PRs (look at the real PR titles through the public GitHub API if you need to), trace.tagPattern matching v5/v4 tags (exclude prereleases), package fastify, sonar organization angelraph and projectKey angelraph_fastify, schedule passEveryMin 20 and nightHours 7, report.issueNumber left commented). I will copy it into the fork.

## 4. A dry run against the real fork
- `sternway once --pr N [--line L] --dry-run`: runs trace, expose, pick and resolve for real in a scratch clone, but makes no push, no PR, no comment, no Omega receipt, and does not wait for Sonar (verify reports "skipped in dry run"). GITHUB_TOKEN is optional in dry-run mode (public reads only; handle the 60/h unauthenticated limit by reading as little as possible and saying so when it is hit). It prints a short summary per cell and writes the usual logs under a state dir given by --state (default a temp dir), never the repo's state/.
- Then run it for real, from a temp folder, with --allow-network: `once --pr 7343 --line 5.x --dry-run` against angelraph/fastify, using docs/patient/fastify.sternway.yml through STERNWAY_CONFIG. Tirion is not needed for a clean pick; if the pick conflicts and Tirion is not admitted, the cell refuses WORKER_NOT_ADMITTED, which is a valid dry-run result. Report what happened at each step (trace origin or why unknown, exposure per line, pick result) and fix any real-repo bug you find, with a test for it. If network or time limits stop the run, say exactly where and why.

## Tests (vitest, no network in the suite)
Setup caching and failure paths, the classifier's unknown cases, lineOverrides merging, the dry-run guard (a fake GitHub client records zero write calls), the patient config validating against the config schema.

Finish by running npm.cmd run lint, npm.cmd run typecheck and npm.cmd test on Windows (git tests outside the sandbox). If your sandbox refuses WSL, say so; I run the Linux suite. Do not commit; I review and commit.

Plan first, then build. Keep SonarQube checks passing: no binaries resolved through PATH by bare name (S4036; npm and node are started by absolute path the way other commands already are, and the configured test commands go through the existing runner), no .sort() without a compare function (S2871), no regexes with ambiguous repetition (S5852), no duplicated blocks, no nested template literals, no functions that always return the same value (S3516), cognitive complexity under 15. Only erasable TypeScript. Explicit timeouts on git- or child-process-backed suites. ≥80% coverage on new code. Do not install anything into this repo.
