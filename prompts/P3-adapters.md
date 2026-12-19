Implement the adapters in src/adapters (docs/SPEC.md sections 4 and 9). Keep the type names the P1 stubs declare. Reuse src/durability/journal.ts and src/policy/branch-guard.ts; do not duplicate them.

1. src/adapters/git.ts (simple-git), all functions take the repo path:
   - ensureWorktree(cellId, line, baseRef): add or reuse a worktree at state/worktrees/<cellId> on a new local branch sternway/<cellId>; returns WorktreeRef with the resolved base SHA.
   - cherryPick(worktree, sha): `git cherry-pick -x`; on conflict returns clean:false, conflictedFiles, and per file the conflict hunks (ours/theirs text between the markers). Never leaves the worktree in a half-picked state without the caller knowing (expose abortCherryPick).
   - branchExists(remote, branch), remoteSha(remote, branch).
   - push(worktree, branch): calls the branch guard first; uses --force-with-lease; skips the push when the remote SHA already equals local HEAD (returns "skipped").
   - checkoutFiles(worktree, sha, paths): bring only the given paths from a commit (used later to port a fix's test files to an unfixed line).

2. src/adapters/github.ts (Octokit, injected so tests can fake it):
   - listMergedPrs(repo, base, since, select): merged PRs into base since a date, filtered by labels or title prefixes from config, with merge SHA, labels and changed files (paginate).
   - findPrByHead(repo, headBranch), createOrUpdateDraftPr(repo, req, idempotencyKey), postComment(repo, issueNumber, body, idempotencyKey).
   - Every creating call goes through the journal: recordIntent before, recordDone after; on a pending intent it first checks reality (findPrByHead / existing comment with a hidden marker `<!-- sternway:<key> -->`) and never creates a duplicate.
   - Never merges, never closes, never touches branch protection: there is no function for it.

3. src/adapters/sonarcloud.ts (fetch, base URL injectable):
   - projectStatus(projectKey, target) for {pullRequest} or {branch}; issues(projectKey, target) paginated, resolved=false; waitForAnalysis(projectKey, sha, timeoutSec, pollSec) using api/ce/activity, resolving on SUCCESS and rejecting on FAILED or timeout.
   - Token from env SONAR_TOKEN, sent as Bearer; never logged.
   - An allowlist of read-only GET endpoints (api/qualitygates/project_status, api/issues/search, api/ce/activity, api/ce/task). Any other path or any non-GET method throws before a request is made.

4. src/adapters/tirion.ts: runTirion(options) spawns the Tirion CLI headless (check the exact flags with `tirion --help` first: --cd, --mode build, --prompt @file, --format, --result-file, --prompt-permission-mode fail-on-ask, --timeout, --resume <session_id>). Parse the result file for session id, exit classification and cost. Map exit codes per the stub: 0 ok, 75 safe retry, 130/143 interrupted or timed out, 1 failed, 2/3 usage errors. The child gets a minimal env (inheritEnv false; pass PATH, SystemRoot/HOME, TIRION_HOME if set). The spawn function is injectable so tests never run the real binary.

Tests: no live network and no real Tirion. Fake Octokit and fetch (or use msw/nock), and use real temporary git repos (git init in a temp dir) for git.ts, including a real conflicting cherry-pick. Cover: duplicate-safe PR creation after a simulated crash between intent and done; push skipped when SHAs match; branch guard refusal; Sonar allowlist refusal; waitForAnalysis success, failure and timeout; Tirion exit code mapping and resume flag.

Finish by running npm run lint, npm run typecheck and npm test (use npm.cmd if PowerShell blocks npm.ps1), and fix anything that fails. Do not commit; I review and commit.

Plan first, then build. Keep SonarQube checks passing. Write vitest tests for every module you add, with ≥80% coverage on new code and no duplicated blocks. Never install anything from the `@omega` scope; only `@future-agi/*` Omega packages.
