SonarQube Cloud fails the quality gate on main (security rating on new code) because of one vulnerability:

src/crew/surveyor.ts line 82, rule typescript:S4036: Make sure the "PATH" variable only contains fixed, unwriteable directories.

It is the spawn("taskkill", ...) call in killTree: the binary is resolved through PATH. Fix it by spawning taskkill from an absolute path built from the Windows system directory (e.g. path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe")), and check the rest of src/ for any other spawn/execFile of a bare command name that Sonar would flag the same way. Leave intentional user-configured commands (config.tests.perCell, which runs through the shell by design) as they are, but add a short comment there explaining why.

Keep the existing tests passing and add a test for the resolved taskkill path. Run npm.cmd run lint, npm.cmd run typecheck and npm.cmd test. Do not commit; I review and commit.
Keep SonarQube checks passing.
