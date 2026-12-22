# Sternway: technical specification

> Sternway proves which supported release lines a merged fix actually needs, then carries the fix to those lines overnight. Tirion writes every change, Omega keeps the night going, and SonarQube decides what reaches a human.

This spec is the single source of truth for the Tirion build prompts (`TIRION_PROMPTS.md`). Feed it to Tirion as context: `tirion --prompt @SPEC.md ...`, or keep it in the repo as `docs/SPEC.md`.

## 1. Problem

Projects that support more than one release line (`main`, `5.x`, `4.x`…) must decide, for every merged fix:

1. **Is the bug present on each older line?** Today this is a guess. Security advisories list "affected versions" by reading code. Maintainers backport too little (users stay exposed) or too much (risk on stable lines).
2. **If yes, carry the fix there.** Backport bots do clean cherry-picks only. When the cherry-pick conflicts, the bot gives up and a senior maintainer does it by hand. Public evidence: `fastify/fastify` has 166 merged backport PRs, and the conflicted ones are hand-made by core maintainers.

3. **When did the bug start, and which released versions ship it?** Advisories and release notes need an exact range ("affected: >=4.21.0 <4.29.1"). Today a maintainer works it out by reading `git log`. Often it is wrong, or left out.

Sternway does all three overnight, with proof: **trace the bug's origin → prove exposure per line → backport with Tirion → publish a proven advisory.**

### The four outputs a maintainer wakes up to
| Output | Proven by |
|---|---|
| **Origin commit** of the bug (the PR that introduced it) | automated `git bisect run` with the fix's own test |
| **Affected-versions range** per release line, as an **OSV record** (`osv.json`, the format GitHub Advisories, OSV.dev and npm audit use) | release tags containing the origin commit, cross-checked by running the test on the newest tag of each line |
| **Draft backport PRs** for affected lines | red→green on the line + SonarQube gate for the PR against that line |
| **Morning report** with the matrix, what went wrong and line health | the facts in `night.jsonl` |

## 2. Glossary

| Term | Meaning |
|---|---|
| **Line** | A supported release branch listed in `.sternway.yml` (e.g. `5.x`). `main` is the source line. |
| **Fix** | A merged PR into the source line, chosen by label (`backport`, `backport N.x`) or by conventional title (`fix:`, `fix(scope):`). |
| **Cell** | One (fix × target line) pair. Stable id: `sw-<pr>-<line>` (e.g. `sw-7343-5.x`). The cell is the unit of work, of checkpointing and of reporting. |
| **Exposure** | Result of running the fix's test on the unfixed line: `affected` (red), `not_affected` (green), `unknown` (test cannot be ported or does not compile there). |
| **Evidence** | A file per cell under `runs/<night>/evidence/<cellId>/`: commands, exit codes, test output excerpts, SHAs, Sonar payloads. |

## 3. Architecture

```
            ┌────────────── Omega scheduler (recipe 41): pass every 20 min ──────────────┐
            │                                                                            │
Harbormaster ──► Tracer ──► Surveyor ──► Pilot ──┬─(clean)──────────► Assayer ──► Registrar ──► Herald ──► Purser
 (queue)       (bisect    (exposure   (cherry-  │                      ▲  │        (draft PR)   (OSV      (morning
               origin,    per line)   pick)     └─(conflict)─► Wright ─┘  │                     advisory)  report)
               per fix)                                       (Tirion CLI,│
                                                               52/53)  ◄──┘ one bounded retry with
                                                                            Sonar failures attached
```

Each fix first runs the fix-level workflow `trace-fix` (section 5a). Then each cell runs the Omega workflow `backport-cell` (section 5). The night is a loop of passes. Each pass takes the open cells in queue order and advances each by at most one workflow run. Every step is checkpointed (recipe 39) before the next step begins.

## 4. Agents

| Agent | Model | Inputs | Outputs | Side effects |
|---|---|---|---|---|
| **Harbormaster** | none | GitHub API (merged PRs since `state.lastScanAt`), `.sternway.yml` | New cells appended to `state/queue.json` | none |
| **Tracer** | none | fix, a clean clone of the source line | `origin: { sha, pr, introducedIn: tag }` or `origin: unknown` + bisect log | local clone only |
| **Surveyor** | none | cell, worktree of the target line at `base_sha` | `exposure` + evidence | local worktree only |
| **Pilot** | small model (classification only) | cell, cherry-pick result | `pick: clean` or `pick: conflict` with `conflict_class ∈ {mechanical, semantic, refuse}` and a reason | local branch `sternway/<cellId>` |
| **Wright** | **Tirion** (the only code writer) | task file built from the original PR title, body, diff, conflict hunks, target file versions, diff budget, and failing Sonar conditions on a retry | resolved commit on `sternway/<cellId>`, `tirion_session_id`, `tirion_cost` | local commit |
| **Assayer** | none | branch head | `tests: red_to_green / still_red / broke_suite`, Sonar gate result for the PR against the target line | push of `sternway/<cellId>` (idempotent) |
| **Registrar** | none | cell with all evidence | draft PR URL (exactly one per cell), Omega delegated-work receipts | GitHub draft PR create/update (idempotent) |
| **Herald** | none | fix + origin + all its cells | `runs/<night>/advisories/<pr>.osv.json` (OSV 1.6) + a human summary; attached to the morning report and to each draft PR body | none (never publishes an advisory; a human does) |
| **Purser** | small model, **no tools** | `night.jsonl` facts only | `morning-report.md` + one GitHub issue comment | one comment per night (idempotent by night id) |

### Wright: how Tirion is called
```
tirion --prompt @<worktree>/.sternway/task.md \
       --cd <worktree> \
       --format result-json \
       --prompt-permission-mode fail-on-ask \
       --timeout 900 \
       [--resume <tirion_session_id>]          # only when resuming after a crash
```
- Run it through Omega `SubagentSupervisor` with `FileSubagentSessionStore` at `state/subagents.json`, a fixed `supervisorId: "sternway"`, and `LocalSandbox({ inheritEnv: false })`. Only the provider key is passed through (`--pass-env`, or the profile `env`). (Recipe 52.)
- Tirion is admitted once as a code worker: `omega delegated-work code-worker-admit worker.manifest.json --task "<trial>"`. Sternway refuses to run Wright while the kit status is not `passed`. (Recipe 53.)
- Exit codes: `0` → continue · `75` → safe retry (max 2), then `TIRION_FAILED` · `143`/`130` → `TIRION_TIMEOUT` · `1` → one retry, then `TIRION_FAILED` · `2`/`3` → `TIRION_FAILED` (usage error, logged loudly). Not admitted → `WORKER_NOT_ADMITTED`.
- Vortex is configured in Tirion (`/config vortex`), so Tirion runs SonarQube checks on its own edits before it finishes.

### Pilot conflict classification (rules first, model second)
1. Every conflicted file exists on the target, and the hunks differ only by context lines → `mechanical`.
2. A file touched by the fix does not exist on the target → `refuse` / `FEATURE_ABSENT`.
3. The PR has a `security` label or touches `SECURITY.md`/auth paths in `.sternway.yml#sensitivePaths` → `refuse` / `SECURITY_SENSITIVE`.
4. Otherwise ask the small model to pick `mechanical` or `semantic` with a one-line reason. The model can never return `refuse`; only rules refuse.

Before any rule runs, a cherry-pick that stops because its result is empty (the fix's change is already on the line) is aborted, so the worktree is clean. The cell ends as `needs_human` with `PICK_EMPTY` and the detail "the fix's change is already on <line>, but its test fails there; needs a person". Later passes do not retry it, and the morning report lists it as refused for a person to decide.

## 5a. Workflow `trace-fix` (one per fix, before its cells)

Purpose: find the commit that **introduced** the bug, then turn it into released-version ranges.

| # | Step | Done when | Resume guard |
|---|---|---|---|
| 1 | `bounds` | `good` and `bad` found: `bad` = parent of the fix merge (the test must fail there). `good` = the oldest release tag on the source line where the fix's test **passes**, found by stepping back through tags newest→oldest (max `trace.maxTags`) | stored in `state/fixes/<pr>.trace.json` |
| 2 | `bisect` | `git bisect run <probe>` finishes. The probe script checks out only the fix's test files at each commit and exits `0` (good), `1` (bad) or `125` (skip: build or import error) | **each bisect step is appended to `state/fixes/<pr>.bisect.log`**; on resume, replay it with `git bisect replay`, so finished probes are never re-run |
| 3 | `attribute` | origin SHA → its PR (GitHub `commits/{sha}/pulls`) → first release tag containing it (`git tag --contains`, semver-sorted) | stored |
| 4 | `ranges` | per supported line: `introduced` = first tag on that line containing the origin (or the line's base, if the origin predates the branch point), `fixed` = the release that will carry the backport (marked `unreleased`). Cross-check: the line's newest tag must be **red** for the test; a mismatch makes that range `unconfirmed` | stored |

Limits and honesty: bisect probes are capped (`trace.maxProbes`, default 14 ≈ 16k commits). More than 3 skips in a row, or a non-monotonic result, → `origin: unknown` with the reason. A range is never guessed.

This is the longest-running part of the night. It is why the work belongs overnight, and why the plug test has a meaningful moment: *"resumed bisect of #7343 at probe 6 of ~11"*.

## 5. Workflow `backport-cell` (Omega `defineWorkflow`, one step per superstep)

| # | Step id | Kind | Done when | Idempotency guard |
|---|---|---|---|---|
| 1 | `prepare` | tool | worktree at `base_sha` for the line exists | worktree path is derived from the cell id; reused if present |
| 2 | `expose` | tool | exposure recorded | evidence file exists → skip |
| 3 | `pick` | tool | branch `sternway/<cellId>` has the cherry-pick (clean) or conflict data saved | branch exists with `-x` trailer for the source SHA → skip |
| 4 | `resolve` | tool (Wright) | conflict resolved commit exists, or `skipped` for clean picks | `tirion_session_id` stored → `--resume`; commit trailer `Sternway-Cell: <cellId>` exists → skip |
| 5 | `verify` | tool (Assayer) | red→green proven + suite passes + branch pushed + Sonar gate result stored | remote branch SHA == local SHA → no push; Sonar result for that SHA stored → no wait |
| 6 | `register` | tool (Registrar) | draft PR exists and carries the evidence body | search open PRs by head `sternway/<cellId>` first; update instead of create |

- Checkpoint store: a file per cell `state/cells/<cellId>.checkpoint.json`, written by temp-file + `rename` (atomic).
- **Durable tool journal**: every side-effecting call (`git push`, `gh pr create`, `issue comment`, Tirion run) writes `state/journal.jsonl` *before* (`intent`) and *after* (`done`) with the idempotency key. On resume, an `intent` without `done` is first **checked against reality** (does the branch or PR exist?) and only then retried.
- A failed `verify` sends one retry back to `resolve` with the Sonar failure attached (conditions + issue keys + messages). The second failure ends the cell as refused, `GATE_FAILED_TWICE`.

## 6. Data model (TypeScript)

```ts
interface Trace {
  pr: number; good?: string; bad?: string; probes: number; skips: number;
  origin: { sha: string; pr?: number; title?: string; introducedIn?: string } | "unknown";
  reason?: string;
  ranges: { line: LineName; introduced: string; fixed: string | "unreleased"; confirmed: boolean }[];
}

// Herald output follows OSV schema 1.6 (https://ossf.github.io/osv-schema/):
// { schema_version, id: "STERNWAY-<repo>-<pr>", summary, details, affected: [{ package: { ecosystem: "npm", name },
//   ranges: [{ type: "SEMVER", events: [{ introduced }, { fixed }] }] }], references: [fix PR, origin PR, backport PRs],
//   database_specific: { sternway: { evidence, bisectLog, confirmed } } }
type LineName = string;                         // "5.x"
type CellId = `sw-${number}-${string}`;

interface Fix { pr: number; mergeSha: string; title: string; body: string;
  labels: string[]; files: string[]; testFiles: string[]; additions: number; deletions: number; mergedAt: string; }

type Exposure = "affected" | "not_affected" | "unknown";
type CellStatus = "queued" | "running" | "backported" | "not_affected" | "refused" | "needs_human";

type RefusalCode =
  | "NOT_AFFECTED" | "EXPOSURE_UNKNOWN" | "FEATURE_ABSENT" | "SECURITY_SENSITIVE"
  | "GATE_FAILED_TWICE" | "DIFF_OVER_BUDGET" | "TIRION_TIMEOUT" | "SUITE_BROKEN" | "NO_TEST_IN_FIX"
  | "PICK_EMPTY" | "NO_CHANGE" | "WORKER_NOT_ADMITTED" | "TIRION_FAILED";

interface Cell {
  id: CellId; fix: Fix; line: LineName; baseSha: string;
  status: CellStatus; exposure?: Exposure;
  pick?: { result: "clean" | "conflict"; sha?: string; conflictClass?: "mechanical" | "semantic" | "refuse"; reason?: string; files?: string[] };
  wright?: { sessionId?: string; attempts: number; costUsd?: number; exitCode?: number; commitSha?: string };
  verify?: { redBefore: boolean; greenAfter: boolean; suitePassed: boolean; headSha: string;
             sonar?: { status: "OK" | "ERROR"; conditions: unknown[]; analysedSha: string } };
  pr?: { number: number; url: string; draft: true };
  refusal?: { code: RefusalCode; detail: string };
  evidenceDir: string; updatedAt: string;
}
```

Log line (`runs/<night>/night.jsonl`), one per event:
```json
{"ts":"2026-12-21T21:42:07.118Z","night":"2026-12-21","pass":7,"cell":"sw-7343-5.x","agent":"Wright","step":"resolve","event":"step.done","data":{"exit":0,"sessionId":"ses_…","costUsd":0.14}}
```
System events: `night.start`, `process.started`, `process.resumed` (with `fromStep`, `cell`), `pass.started`, `pass.heartbeat` (empty queue), `pass.finished`, `night.end`. `<night>` is the Asia/Kolkata date on which the night began (timestamps before 12:00 IST belong to the previous evening's night). A human-readable mirror goes to `runs/<night>/night-shift.log` (`<ISO timestamp with +05:30>  agent  message`).

## 7. Config `.sternway.yml` (lives in the patient repo, read via the API)

```yaml
source: main
lines: ["5.x", "4.x"]                 # supported lines, newest first
upstream: "fastify/fastify"            # optional, owner/name: where fixes are merged when the patient repo is a fork
select:
  labels: ["backport", "backport 5.x", "backport 4.x"]
  titlePrefixes: ["fix:", "fix("]
since: "2026-12-01"                    # first-night lower bound
tests:
  perCell: "node --test {files}"       # the fix's test files only; node:test and tap-style files alike (default)
  suite: "npm run unit"                # once per line per night
  timeoutSec: 600
  setup: "npm install --no-audit --no-fund --ignore-scripts --prefer-offline --loglevel=error"  # default; "" for none
  setupTimeoutSec: 600
lineOverrides:                         # optional: perCell / suite / setup per line, merged over tests on that line
  "4.x": { tests: { suite: "npm run unit" } }
budget:
  maxDiffRatio: 3                      # backport diff ≤ 3× original diff
  allowedExtraPaths: ["test/**"]
sensitivePaths: ["lib/security/**"]
trace:
  maxTags: 40                          # how far back to look for a "good" release
  maxProbes: 14
  tagPattern: "^v\\d+\\.\\d+\\.\\d+$"
package: { ecosystem: npm, name: fastify }
sonar:
  organization: "<org>"
  projectKey: "<patient-project-key>"
  gateOn: pull_request                 # default; "branch" reads the gate of the pushed branch (a paid SonarQube Cloud feature)
schedule: { passEveryMin: 20, nightHours: 7, maxCellsPerPass: 6 }
pilot:
  classifierModel: "anthropic:claude-haiku-4-5"   # Pilot rule 4 only; provider key from the environment
  classifierTimeoutSec: 60
```

`tests.setup` runs in a checkout before any test there (Surveyor, every Tracer probe, the Assayer's red, green and suite runs, both benches). It is skipped when `node_modules/.sternway-setup.json` records the same hash of the setup command, `package.json` and any lockfile; a mismatched install first removes `node_modules`, which is kept out of git through `info/exclude`. A failed setup is never red: Surveyor and Assayer report exposure unknown / `EXPOSURE_UNKNOWN` with its last 40 lines, and a Tracer probe counts as a bisect skip. Each setup logs `test.setup` (duration, cached or not). A test run that fails because a module is missing (`MODULE_NOT_FOUND`, `ERR_MODULE_NOT_FOUND`), the test file is not on the checkout, or a `SyntaxError` while loading is exposure unknown, never affected. `docs/patient/fastify.sternway.yml` is the ready config for the patient fork. `sternway once --pr N [--line L] --dry-run [--state DIR]` runs trace, expose, pick and resolve in a scratch clone and publishes nothing.

`upstream` (optional, `owner/name`) names the repository where the fixes were merged, for a patient that is a fork: a fork carries none of its upstream's PRs. It is used only to build the links to fix and origin PRs (the morning report, the OSV records, the Herald's text, the PR body, the audit and the console). Sternway never calls its API and never writes to it. Links to Sternway's own draft PRs stay on the patient repo. Without `upstream`, every link uses the patient repo.

Every file link in the morning report is relative to the report's own folder `runs/<night>/` (`advisories/6929.osv.json`, `../audit-2026-12-21/evidence/sw-6929-4.x`), so GitHub resolves it. Paths inside the OSV JSON stay relative to the repository root, because they are data. `sternway report --night D` rebuilds the report and that night's advisories from the committed log and the saved state with no model call, no GitHub write and no comment, and leaves `night.jsonl` as it is.

`sonar.gateOn` says where the Assayer reads the gate. `pull_request` (the default) is for plans without branch results: after red to green, a passing suite and the push, the Assayer opens the draft PR of `sternway/<cellId>` (idempotency key `registrar:<cellId>`, journal intent and done, `pr.opened` in the run log), checkpoints `cell.pr`, and reads the gate of that PR. The Registrar later updates the same PR with the final gate. `branch` reads the gate of the pushed branch and opens no PR in `verify`. A replay and a dry run never open a PR.

## 8. Trust policy (enforced in code, tested)

- Writes only to branches matching `^sternway/sw-\d+-[\w.]+$`. Any other push target is a crash, not a warning.
- Never merges. Never marks a PR ready unless `omega delegated-work patch-release-gate --check` exits 0.
- Never calls Sonar endpoints that change settings (`qualitygates/*` create/update/select are blocked by an adapter allowlist).
- Diff budget: `(backport additions+deletions) ≤ maxDiffRatio × (original additions+deletions)`, and changed files ⊆ (fix.files ∪ allowedExtraPaths).
- No exposure proof means no backport: `unknown` exposure is reported, never acted on.
- A fix without a test is reported as `NO_TEST_IN_FIX` (needs human). Sternway does not invent tests to prove exposure.
- An empty change is never pushed. Before the push the Assayer compares the head's tree with the base's tree. When they are equal the cell ends `NO_CHANGE` (needs human) with no push and no PR, and Tirion's commit message is kept in `no-change.json` as the explanation: "Tirion found the line already handles this and made no change; a person should confirm."
- Green means the fix's own test passes with the backport. The Assayer's green run puts the fix's version of each test file (from `fixMergeSha`) on top of the head, as expose puts it on the base, and `verify.json` records the version of each file in `testVersions`.

## 9. External APIs used

| Need | Endpoint / tool |
|---|---|
| Merged PRs, labels, files | `GET /repos/{o}/{r}/pulls?state=closed`, `GET /pulls/{n}/files` (Octokit) |
| Draft PR create/update | `POST /pulls` with `draft: true`, `PATCH /pulls/{n}`; search by `head=<owner>:sternway/<cellId>` |
| Morning comment | `POST /issues/{n}/comments` on a pinned "Sternway nightly" issue |
| Gate of a PR | SonarQube Cloud `GET /api/qualitygates/project_status?projectKey=&pullRequest=` |
| Gate of a line | `GET /api/qualitygates/project_status?projectKey=&branch=5.x` |
| Issues on a PR | `GET /api/issues/search?componentKeys=&pullRequest=&resolved=false` |
| Analysis of a commit | `GET /api/project_pull_requests/list?project=` (entry with `key` equal to the PR number) or `GET /api/project_branches/list?project=` (entry with `name` equal to the branch) → wait until that entry's `commit.sha` equals `headSha` |

Sonar analysis of the patient fork runs from a GitHub Actions workflow (`sonarqube-scan-action`) on `pull_request` and `push` to `main` and lines. Sternway only **reads** results.

## 10. Repository layout

```
sternway/
  src/
    cli.ts                     # sternway night | once --pr N [--line L] | bench | report
    config.ts                  # .sternway.yml schema (zod)
    crew/harbormaster.ts tracer.ts surveyor.ts pilot.ts wright.ts assayer.ts registrar.ts herald.ts purser.ts
    workflow/trace-fix.ts      # defineWorkflow: bounds→bisect→attribute→ranges
    workflow/backport-cell.ts  # defineWorkflow: prepare→expose→pick→resolve→verify→register
    advisory/osv.ts            # OSV 1.6 builder + schema validation
    workflow/night.ts          # scheduler loop (recipe 41 pattern)
    durability/checkpoint.ts journal.ts
    adapters/git.ts github.ts sonarcloud.ts tirion.ts
    policy/refusals.ts budget.ts branch-guard.ts
    report/morning-report.ts matrix.ts
    bench/replay.ts score.ts
  test/                        # vitest; mirrors src/
  runs/                        # committed logs and reports
  state/                       # git-ignored runtime state
  worker.manifest.json
  .sternway.example.yml  .env.example  README.md  LICENSE (Apache-2.0)
  sonar-project.properties  .github/workflows/ci.yml
```

## 11. Environment (`.env.example`)
```
GITHUB_TOKEN=            # fine-grained: patient fork only; contents, pull requests, issues: read/write
SONAR_TOKEN=             # SonarQube Cloud user token, read-only usage
PATIENT_REPO=owner/fastify
OMEGA_LIVE_MODEL=        # e.g. anthropic:claude-haiku-5-5 for Pilot/Purser
TIRION_SETTINGS_PATH=    # absolute path to user-settings.toml with the provider profile
```
