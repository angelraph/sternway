Build this now. Under heavy machine load (under 1 GB RAM free) the full Windows run had 3 timeouts, and all of them pass when run on their own:

- test/crew/purser.test.ts > line health > is unknown without a Sonar client and 'not checked' before any check (TestTimeoutError 5000ms)
- test/crew/purser.test.ts > line health > is read at every end of night, and on a rerun only when the night has none (TestTimeoutError 5000ms)
- test/workflow/backport-cell.test.ts > THE PLUG TEST (its waitFor deadline, "timed out waiting")

Make the suites robust to a slow machine without hiding real failures:
1. Give every describe block in test/crew/purser.test.ts that touches disk, git or the night loop an explicit timeout the same way the other git-backed suites do (for example { timeout: 60_000 }).
2. In test/workflow/backport-cell.test.ts, make the plug test's waitFor deadline generous enough for a loaded machine (it waits for the child to reach resolve), and make sure the test's own timeout stays above that deadline. Do not weaken any assertion.
3. Check the other test files for git- or child-process-backed tests that still rely on vitest's 5 s default, and give them explicit timeouts too.

Change only test files. Run npm.cmd run lint, npm.cmd run typecheck and npm.cmd test on Windows (outside the sandbox). I run the Linux suite. Do not commit. Keep SonarQube checks passing (no duplicated blocks, no nested template literals).
