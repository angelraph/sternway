P20: find the SonarQube analysis of a head without api/ce/activity.

What happened in the real night on 22 Dec: the Assayer pushed `sternway/sw-6929-5.x` and then waited on SonarQube, and every wait ended with "api/ce/activity returned HTTP 401". The SonarQube Cloud user token in `.env` is valid (`api/authentication/validate` says so) and reads `api/qualitygates/project_status`, `api/issues/search` and `api/project_analyses/search` fine, but every `api/ce/*` endpoint answers 401 "Authentication is required", on the fork's project and on `angelraph_sternway` too. So the Assayer can never see an analysis finish.

Change `src/adapters/sonarcloud.ts`:

1. `SONAR_ALLOWED_PATHS` becomes exactly three read-only endpoints: `api/qualitygates/project_status`, `api/issues/search`, `api/project_analyses/search`. Remove `api/ce/activity` and `api/ce/task`. GET only, as now.
2. `waitForAnalysis(projectKey, sha, target, timeoutSec, pollSec)` takes the `SonarTarget` (branch or pullRequest). It polls `api/project_analyses/search` with `project`, the target's `branch` or `pullRequest`, and `ps=10`, and resolves when one of the returned analyses has `revision === sha`. A 404 (the branch or PR has no analysis yet) means "not yet", not an error: keep polling until the timeout, then reject with `SonarAnalysisError` as today. Any other HTTP error still rejects. Return a small record with the analysis key, date and revision instead of `CeTask`, and remove the `CeTask` type and `FINISHED_FAILED` if nothing else uses them.
3. Update the one caller, `readSonarGate` in `src/crew/assayer.ts`, to pass the target, and the dry-run stub in `src/workflow/dry-run.ts` if its type needs it.

Tests in `test/adapters/sonarcloud.test.ts` and anywhere else that fakes `waitForAnalysis`:
- the allowlist test lists the three endpoints, and `api/ce/activity` and `api/ce/task` are now refused before any request;
- an analysis whose revision matches resolves; one with another revision keeps polling; a 404 keeps polling; the timeout rejects; another HTTP error rejects;
- the branch target sends `branch=`, the PR target sends `pullRequest=`.

Docs: in `docs/TRUST.md`, `docs/SPEC.md` (the "Analysis of a commit" row), `README.md` and `AGENTS.md`, "four allowlisted endpoints" becomes "three allowlisted endpoints", and the SPEC row names `GET /api/project_analyses/search?project=&branch=|pullRequest=`, waiting until an analysis with the head's revision appears.

Run `npm run lint`, `npm run typecheck` and `GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 npx vitest run`. Do not git commit or push.
