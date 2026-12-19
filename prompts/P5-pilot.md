Implement the Pilot: src/crew/pilot.ts (docs/SPEC.md section 4, "Pilot conflict classification", and the Cell/Refusal types in src/types.ts). Reuse the git adapter (ensureWorktree, cherryPick with hunks, abortCherryPick, branch guard), config, run log and journal; do not duplicate them.

Behaviour for one cell whose exposure is "affected":
- Create sternway/<cellId> from the line's base SHA in the cell's worktree (git adapter; never any branch outside sternway/*).
- Cherry-pick the fix's merge commit with -x (-m 1 for merge commits, as the adapter already does).
- Clean → record pick = { result: "clean", sha } on the cell, log pilot.pick.
- Conflict → write .sternway/conflict.json in the worktree (conflicted files, hunks with ours/theirs text, and the target-line version of each file the fix touches, or "absent"), abort the cherry-pick so the worktree is clean, then classify by the rules IN ORDER:
  1. every conflicted file exists on the target and the hunks differ only by context lines → "mechanical"
  2. a file the fix touches (non-test source) does not exist on the target → refuse FEATURE_ABSENT
  3. the PR has a `security` label, or touches SECURITY.md or any glob in config.sensitivePaths → refuse SECURITY_SENSITIVE
  4. otherwise ask a small model for "mechanical" or "semantic" plus a one-line reason.
  Note: apply rule 3 BEFORE rule 1 if that is needed so a sensitive file is never auto-classified as mechanical; state your choice in a comment.
- Rule 4 goes through Omega (@future-agi/omega-core / omega-sdk are already installed; read their type definitions in node_modules first and use the real API, never guess). Define the classifier as an Omega agent with tools: [] so it can call nothing, and a structured output that only allows "mechanical" | "semantic" plus reason. Anything else from the model (refuse, malformed, timeout, missing provider config) → "semantic" (the safer path, which goes to Tirion), recorded with the reason. The model can never refuse; only rules refuse.
- Inject the classifier so tests use a fake; no network or model calls in tests. Put the model name in config (pilot.classifierModel) with a sensible small default, and read the provider key only from the environment.
- Refusals set cell.refusal = { code, reason } and log pilot.refuse. The cell result carries the classification for the next crew member (Wright for semantic/mechanical conflicts, Assayer for clean picks).
- Idempotent: running the Pilot again on a cell whose branch already has the pick (cherry-picked-from line present) records the existing pick and does not pick twice.

Tests (vitest) with a fixture repo built in a temp dir (reuse test/helpers/git-repo.ts): a clean pick; a context-only conflict → mechanical; a deleted-file conflict → FEATURE_ABSENT; a sensitive path → SECURITY_SENSITIVE; a real semantic conflict that reaches the fake classifier; the classifier returning junk → semantic; idempotent re-run. Assert the worktree is clean after every conflict.

Finish by running npm.cmd run lint, npm.cmd run typecheck and npm.cmd test on Windows (git tests outside the sandbox), then sync the working tree into ~/sternway-linux in WSL (rsync, excluding node_modules, .git, coverage, runs) and run the FULL suite there with Node 22 (nvm). CI is Linux, so both must pass. Fix anything that fails. Run long commands in the foreground with enough timeout. Create no helper files in the repo. Do not commit; I review and commit.

Plan first, then build. Keep SonarQube checks passing: no binaries resolved through PATH by bare name, no regexes with ambiguous repetition (S5852), no duplicated blocks. ≥80% coverage on new code. Never install anything from the `@omega` scope; only `@future-agi/*` Omega packages.
