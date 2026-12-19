SonarQube Cloud fails the quality gate on main after commit 7f50e0e. All three issues are in the test fixture test/fixtures/fake-tirion.mjs:

- line 32, BUG CRITICAL (javascript:S2871): "Provide a compare function that depends on String.localeCompare, to reliably sort elements alphabetically." Give the .sort() an explicit compare function.
- lines 56 and 57, VULNERABILITY MINOR (S4036): "Make sure the PATH variable only contains fixed, unwriteable directories." The fixture spawns git (or another binary) by bare name. Resolve it to an absolute path instead, the same way the production code avoids PATH lookups (check how src/ resolves binaries, and reuse that helper rather than duplicating it if it can be imported from a .mjs fixture; otherwise pass the absolute git path into the fixture from the test through an environment variable or argument).

Do not exclude the file from analysis and do not change sonar-project.properties: fix the code. Keep the fixture's behaviour the same, so all Wright tests still pass.

Run npm.cmd run lint, npm.cmd run typecheck and npm.cmd test (git tests outside the sandbox), focusing on test/crew/wright.test.ts first. Do not commit; I review and commit.
