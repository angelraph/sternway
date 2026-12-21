# P15: `sternway audit` (backport debt) and `sternway verify` (proof for judges)

Build this now. Read docs/SPEC.md and the existing crew code first: this prompt adds two commands and reuses the code that is already there. Don't fork that logic.

## 1. `sternway audit`: which fixes still ship broken on older lines

`sternway audit [--since <ref|ISO date>] [--lines 5.x,4.x] [--limit N] [--only PR]`

The defaults come from `.sternway.yml`: `since` and the supported lines.

For every fix merged into the source branch since `--since` and selected by `config.select`, decide one status per supported line:

1. **`backported`**: the fix is already on the line.
   - Look for a cherry-pick (`findCherryPick`), a commit whose subject carries `(#N)` (`findCommitWithMessage` / `commitsWithText` in src/adapters/git.ts), or a merged PR into the line that names the source PR.
   - Record the commit or PR as `backportRef`.
2. Otherwise run the **exposure proof** exactly as the Surveyor does: `runFixTestsWithSetup`, `classifyTestRun` and `testRunEvidence` in src/crew/surveyor.ts, reusing the tests.setup install cache.
   - red → **`affected-not-backported`**: the line still ships the bug.
   - green → **`not-affected`**.
   - It can't port, can't load, or setup failed → **`unknown`**.

   Never guess. Unknown is a valid answer.

**Durability:**
- Resumable through the existing journal and checkpoints (src/durability/): a killed audit restarts at the next undone (fix × line) pair and never re-runs finished pairs.
- One run log at `runs/audit-<date>/audit.jsonl`, in the same event format as nights.

**Output** in `runs/audit-<date>/`:
- `audit.json`:
  ```
  { generatedAt, repo, since, lines[], fixes: [{ pr, title, mergedAt, line, status, evidence, backportRef? }] }
  ```
  `evidence` is a relative path to the evidence file. This is the format the console's Backport-debt screen reads.
- `audit.md`: a human report.
  - Headline first: "N fixes still ship broken on 4.x/5.x (proved by their own tests)".
  - Then a fix × line table with links to evidence, and the counts per status.
  - Numbers only from the data.

**Options and costs:**
- `--queue`: affected-not-backported pairs go into the night queue as normal cells (via Harbormaster's queue functions), so the next night backports them as draft PRs. Off by default.
- No model calls in audit. It is execution only, so it costs nothing to run.

## 2. `sternway verify`: offline proof that a night happened as claimed

`sternway verify [runs/<dir>] [--json]`

It reads only committed files (`night.jsonl`, the night's state snapshots and the bench results), plus GitHub reads when GITHUB_TOKEN or public access allows. It prints a pass/fail table and exits 0 only when every required check passes:

1. **Duration:** the first and last event timestamps are ≥ 6 h apart, and heartbeats show no gap over the scheduled pass interval × 3.
2. **Unattended:** no event comes from a manual or interactive source.
3. **Crash → resume:** every `process.crashed` or kill marker is followed by `process.resumed`:
   - at the same step and the same cell id;
   - with the same Tirion session id when the step was Wright's;
   - with no step that had already finished being re-run (check the journal keys).
4. **Idempotence:** exactly one PR per cell id. Use the PR numbers in the log; check GitHub when reachable, otherwise say "not checked online".
5. **Gates:** every PR marked ready had a SonarQube gate OK recorded before it, and no merge ever happened.
6. **Integrity:** the log parses fully, and the events are in time order.

Also:
- Add an `npx`-friendly entry so `npx github:angelraph/sternway verify runs/<night>` works from a fresh clone: `bin` already points to `dist/cli.js`. Make sure `prepare` builds when installed from git, and check it.
- Add **"Verify it yourself"** to the README: the one command, plus a table "Qualifies: six checks, six links". It covers the public repo + license, the SonarQube gate on main, the 6-hour log, the plug test (log lines), the Omega usage and Tirion as the builder, each with a link into the repo.

## Help, tests, rules
- `--help` text for both commands, in src/cli-help.ts, with exit codes.
- **Tests:**
  - audit status decisions (backported by cherry-pick / by subject / by PR; red; green; unknown on setup failure; unknown on MODULE_NOT_FOUND);
  - resume after a kill mid-audit, with no re-runs;
  - verify: a good night fixture passes; each check fails on a targeted broken fixture (5 h 50 m; a resume at the wrong step; two PRs for one id; a ready-before-gate; a torn log line).
  - Explicit timeouts on git- and child-process-backed suites.
- At least 80% coverage on new code. `npm run lint`, `npx tsc --noEmit` and `npx vitest run` stay green.
- **Rules:**
  - Erasable TypeScript only.
  - SonarQube clean: no S4036, S2871, S5852 or S3516; no duplicated blocks; no nested template literals; cognitive complexity under 15.
  - Trust policy unchanged: audit never pushes, never comments and never opens PRs. Only `--queue` hands work to the normal night.

Plan first, then build. When done, list every file you changed and the test totals.
