Create a new Node.js 22 TypeScript project called "sternway" for an Omega agent team, in this repository (it already holds docs/ and LICENSE; keep them).
Install @future-agi/omega-core, @future-agi/omega-sdk and @future-agi/omega-memory from npm (never install anything from the @omega scope).
Use github.com/future-agi/omega as the reference, especially examples/cookbook/39-crash-safe-workflow, 41-nightly-scheduled-agent, 52-supervise-cli-subagents and 53-delegated-worker-admission.
Read docs/SPEC.md: it is the specification. Create the folder layout from SPEC section 10 with empty, typed modules and a src/cli.ts that parses: night | once --pr N [--line L] | bench | report | admit.
Add: vitest with coverage (v8), eslint (flat config), tsconfig strict, zod, @octokit/rest, simple-git, yaml.
Add sonar-project.properties (sonar.organization=angelraph, sonar.projectKey=angelraph_sternway, sources=src, tests=test, javascript.lcov.reportPaths=coverage/lcov.info).
Add .github/workflows/ci.yml that runs on push and pull_request: npm ci, lint, typecheck, tests with coverage, then the SonarQube Cloud scan (SonarSource/sonarqube-scan-action). Guard the scan step so it only runs when the SONAR_TOKEN secret is set (automatic analysis is on until that secret exists).
Add README.md (short placeholder that links docs/SPEC.md), .env.example from SPEC section 11, .gitignore with node_modules/, coverage/, dist/, state/ and .env. Keep the existing LICENSE (Apache-2.0).
Write at least one real vitest test per module that has logic (cli argument parsing at minimum).
Finish by running npm run lint, npm run typecheck and npm test, and fix anything that fails. Do not commit; I review and commit.

Plan first, then build. Keep SonarQube checks passing. Write vitest tests for every module you add, with ≥80% coverage on new code and no duplicated blocks. Never install anything from the `@omega` scope; only `@future-agi/*` Omega packages.
