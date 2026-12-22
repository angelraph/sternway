P22: find the analysed commit of a PR or branch from SonarQube Cloud's list endpoints.

What happened on 22 Dec, right after P21: draft PR #1 on the fork was analysed and its gate is OK (`api/qualitygates/project_status?pullRequest=1` says so), but the Assayer kept waiting. `api/project_analyses/search` ignores the `pullRequest` and `branch` parameters on SonarQube Cloud and always returns the main branch's analyses, so the revision never matches the PR's head.

The endpoints that do carry the analysed commit:
- `GET api/project_pull_requests/list?project=<key>` returns `pullRequests[]`, each with `key` (the PR number as a string), `analysisDate` and `commit.sha`.
- `GET api/project_branches/list?project=<key>` returns `branches[]`, each with `name`, `analysisDate` and `commit.sha`.

Change `src/adapters/sonarcloud.ts`:
1. `SONAR_ALLOWED_PATHS` becomes exactly four read-only endpoints: `api/qualitygates/project_status`, `api/issues/search`, `api/project_pull_requests/list`, `api/project_branches/list`. Remove `api/project_analyses/search`. GET only, as now.
2. `waitForAnalysis(projectKey, sha, target, timeoutSec, pollSec)` polls the PR list for a `pullRequest` target (the entry whose `key` equals it) and the branch list for a `branch` target (the entry whose `name` equals it). It resolves when that entry's `commit.sha` equals `sha`, with the analysis date and revision. No entry yet, or an entry with another commit, keeps polling until the timeout; the timeout rejects with `SonarAnalysisError`; another HTTP error rejects.

Tests in `test/adapters/sonarcloud.test.ts`: the allowlist lists the four endpoints and refuses `api/project_analyses/search`, `api/ce/activity` and `api/ce/task` before any request; a matching PR entry resolves; a matching branch entry resolves; a missing entry and an entry with another commit keep polling; the timeout and another HTTP error reject. Update any other fake that needs it.

Docs: "three allowlisted endpoints" becomes "four allowlisted endpoints" in `docs/TRUST.md`, `README.md`, `AGENTS.md` and `AUDIT.md`, and the SPEC row "Analysis of a commit" names the two list endpoints and the `commit.sha` match. In `console/src/pages.test.tsx`, the Changelog test expects P22 as the newest build prompt.

Run `npm run lint`, `npm run typecheck` and `GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 npx vitest run`. Do not git commit or push.
