CI on GitHub (ubuntu-latest, Node 22) fails after the Tracer commit 63295ff, although all 210 tests pass on this Windows machine. Run 50477217782; read it with `gh run view 50477217782 --log-failed`.

Three tests fail, all in the bisect path:
- test/crew/tracer.test.ts > runBisect > "finds the first bad commit and, replayed from its log, does not probe again": got { kind: "unknown", reason: "MAX_PROBES", probes: 14, skips: 0, detail: "no origin after 14 probes (trace.maxProbes = 14)" } instead of { kind: "found", ... }.
- test/workflow/trace-fix.test.ts > runTraceFix > "bisects to the commit that introduced the bug and derives the per-line ranges": origin "unknown" after 14 probes, 0 skips (expected commit 17, introducedIn v1.1.0, 1.x range confirmed).
- test/workflow/trace-fix.test.ts > runTraceFix > "resumes a killed bisect from its log and never repeats a probe": origin "unknown".

So on Linux the bisect never recognises that it has finished: it keeps probing until maxProbes, with no skips. Find the real cause; do not loosen the tests or raise maxProbes. Likely suspects to check: how the code detects "<sha> is the first bad commit" (stdout vs stderr, exact wording, a newer or older git version on the runner, locale, line endings), how the next commit to probe is read after each mark (HEAD vs refs/bisect, detached HEAD), and anything that depends on Windows path or shell behaviour. Prefer a detection that does not parse human-readable output if git offers one (for example `git bisect visualize`/refs/bisect/bad with the remaining-candidate count, or `git rev-list --bisect-vars`), so it is robust across git versions.

This machine has WSL with Ubuntu 24.04 (`wsl.exe`). Reproduce the failure there if you can (install Node 22 in WSL only if needed, and only from the official NodeSource or nvm route), confirm the fix there, then confirm it still passes on Windows.

Finish by running npm.cmd run lint, npm.cmd run typecheck and npm.cmd test on Windows (git tests outside the sandbox if it blocks git's sh.exe), and the two tracer test files under Linux. Do not commit; I review and commit, and CI on GitHub is the final check.

Keep SonarQube checks passing: no duplicated blocks. While you are in these files, also simplify the three regular expressions SonarQube flags for super-linear backtracking (typescript:S5852): src/crew/surveyor.ts lines 45 and 46, src/adapters/sonarcloud.ts line 79, keeping their behaviour (the existing table-driven classifier tests must still pass).
