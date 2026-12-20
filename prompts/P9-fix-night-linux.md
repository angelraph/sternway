The Linux suite (Ubuntu 24.04, Node 22.24) has one failure, the test that runs only on Linux:

test/workflow/night.test.ts > signals > a real SIGTERM in the middle of a pass finishes the step's checkpoint and exits 0 (child process)

  fixture night-sigterm-child.ts exited (1) before "IN_STEP":
  file:///.../src/workflow/night.ts:224
    constructor(
      private readonly source: SignalSource,
  SyntaxError [ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX]: TypeScript parameter property is not supported in strip-only mode

Child-process fixtures load src through Node's type stripping, which supports only erasable TypeScript syntax. Fix it in src/workflow/night.ts by replacing the constructor parameter properties with plain fields assigned in the constructor. Then check every file a child-process fixture can load (src/** and test/fixtures/**) for other non-erasable syntax: parameter properties, enums, namespaces, `import x = require()`. Fix any you find the same way. If it fits the existing lint setup, add a rule so this cannot come back (for example @typescript-eslint/parameter-properties set to disallow and no-restricted-syntax for TSEnumDeclaration). Do not skip or weaken the test.

Run npm.cmd run lint, npm.cmd run typecheck and npm.cmd test on Windows (git tests outside the sandbox). I run the Linux suite. Do not commit. Keep SonarQube checks passing (S4036, S2871, S5852, no duplicated blocks).
