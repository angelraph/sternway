# Tirion build prompts for Sternway

Run these in order, inside the `sternway` repo, in the Tirion app or terminal, **with Vortex connected** (`/config vortex` → your SonarQube Cloud project). Commit after each prompt, with a message like `feat(pilot): …`. The SonarQube history then shows Tirion's issues being found and fixed in the open, which the Sonar judges score.

Before prompt 1: copy `SPEC.md` into the repo as `docs/SPEC.md`. Every prompt below points at it.

Rules repeated in every prompt (do not delete them; they protect the event gate):
> Plan first, then build. Keep SonarQube checks passing. Write vitest tests for every module you add, with ≥80% coverage on new code and no duplicated blocks. Never install anything from the `@omega` scope; only `@future-agi/*` Omega packages.

---

## P1: scaffold (the official starter prompt, adapted)

```
Create a new Node.js 22 TypeScript project called "sternway" for an Omega agent team.
Install @future-agi/omega-core, @future-agi/omega-sdk and @future-agi/omega-memory from npm (never install anything from the @omega scope).
Use github.com/future-agi/omega as the reference, especially examples/cookbook/39-crash-safe-workflow, 41-nightly-scheduled-agent, 52-supervise-cli-subagents and 53-delegated-worker-admission.
Read docs/SPEC.md: it is the specification. Create the folder layout from SPEC section 10 with empty, typed modules and a cli.ts that parses: night | once --pr N [--line L] | bench | report.
Add: vitest with coverage (v8), eslint, tsconfig strict, zod, @octokit/rest, simple-git, yaml.
Add sonar-project.properties (sources=src, tests=test, javascript.lcov.reportPaths=coverage/lcov.info) and .github/workflows/ci.yml that runs lint, tests with coverage and the SonarQube Cloud scan.
Add README.md (short placeholder), LICENSE (Apache-2.0), .env.example from SPEC section 11, .gitignore with state/ and .env.
Plan first, then build. Keep SonarQube checks passing.
```
Accept: `npm test` passes, CI green, the SonarQube Cloud gate passes on `main`.

## P2: config and durability core

```
Implement src/config.ts (zod schema for .sternway.yml, SPEC section 7) and src/durability/checkpoint.ts + journal.ts (SPEC section 5):
- checkpoint: per-cell JSON at state/cells/<cellId>.checkpoint.json, written by write-to-temp then fs.rename (atomic). load/save/list.
- journal: append-only state/journal.jsonl with {key, kind, phase: "intent"|"done", ts, data}. A function pendingIntents() returns intents without a done.
- runs logger: runs/<night>/night.jsonl and runs/<night>/night-shift.log as in SPEC section 6, with pass.heartbeat and process.resumed events.
Tests: a child process that is killed with SIGKILL between intent and done; on restart pendingIntents() returns exactly that key; a checkpoint file is never half-written.
Plan first, then build. Keep SonarQube checks passing. ≥80% coverage on new code.
```

## P3: adapters

```
Implement src/adapters (SPEC section 9):
- git.ts (simple-git): worktree add/reuse per cell at state/worktrees/<cellId>, cherry-pick -x with conflict detection returning conflicted files and hunks, branch exists, push with --force-with-lease only to branches matching the branch guard.
- github.ts (Octokit): list merged PRs since a date with labels and files; find PR by head branch; create/update draft PR; post issue comment; all creating calls go through the journal with an idempotency key.
- sonarcloud.ts: projectStatus for pullRequest or branch, issues for a pullRequest, wait for a CE analysis of a given SHA with timeout. An allowlist blocks any endpoint that is not read-only.
- src/policy/branch-guard.ts: throws on any push target not matching ^sternway/sw-\d+-[\w.]+$.
Use nock/msw fixtures for tests; no live network in tests.
Plan first, then build. Keep SonarQube checks passing. ≥80% coverage on new code.
```

## P4: Harbormaster and Surveyor (exposure proof)

```
Implement src/crew/harbormaster.ts and src/crew/surveyor.ts (SPEC sections 4 and 5).
Harbormaster: reads config, lists fixes merged since state.lastScanAt that match labels or title prefixes, keeps only PRs that change at least one test file (else records NO_TEST_IN_FIX), creates cells sw-<pr>-<line> for every configured line, skips cells that already exist.
Surveyor: in the cell's worktree at the line's base SHA, checks out ONLY the fix's test files from the merge commit, runs tests.perCell for those files with the timeout, and classifies: non-zero exit with assertion failures → affected; zero → not_affected; compile/import error or missing fixture → unknown. Writes evidence (command, exit code, last 80 lines of output, SHAs) to runs/<night>/evidence/<cellId>/expose.json. Restores the worktree afterwards.
Tests with a tiny fixture git repo created in a temp dir: one line with the bug (affected), one without (not_affected), one where the test imports a missing module (unknown).
Plan first, then build. Keep SonarQube checks passing.
```

## P4b: Tracer (bug origin by automated bisect)

```
Implement src/crew/tracer.ts and src/workflow/trace-fix.ts (docs/SPEC.md section 5a).
- bounds: bad = first parent of the fix merge (assert the fix's test FAILS there, else origin unknown "TEST_NOT_RED_AT_PARENT"); good = walk release tags matching trace.tagPattern on the source line, newest→oldest, up to trace.maxTags, and pick the first where the test PASSES.
- probe script (generated into state/fixes/<pr>/probe.sh): checks out only the fix's test files from the merge commit, runs tests.perCell for them, maps exit codes to 0 good / 1 bad / 125 skip (compile or import error → 125).
- bisect: git bisect start <bad> <good>; git bisect run probe.sh, in a dedicated clone at state/clones/source. After EVERY probe, append `git bisect log` to state/fixes/<pr>.bisect.log (atomic write). On resume: git bisect reset, then git bisect replay that log, then continue. Never re-run a recorded probe.
- attribute: origin sha → PR via GET /repos/{o}/{r}/commits/{sha}/pulls; introducedIn = oldest semver tag from git tag --contains <sha>.
- ranges: for each line, introduced = first tag on that line containing the origin; confirm by running the probe on the newest tag of that line (must be bad), otherwise confirmed=false.
- Stop at trace.maxProbes or >3 consecutive skips → origin "unknown" with a reason. Never guess.
Tests: build a fixture repo in a temp dir with 40 commits and 5 tags where commit 17 introduces a bug and commit 35 fixes it; assert the origin is commit 17, the ranges are right, and a SIGKILL after probe 3 + restart finishes with no repeated probes (count probe invocations in a file).
Plan first, then build. Keep SonarQube checks passing. ≥80% coverage on new code.
```

## P5: Pilot

```
Implement src/crew/pilot.ts (SPEC section 4, "Pilot conflict classification").
Cherry-pick the merge commit with -x onto sternway/<cellId> created from the line's base SHA. Clean → record pick.result=clean.
Conflict → save conflicted files, hunks and the target-line versions to .sternway/conflict.json in the worktree, abort the cherry-pick, then classify by the rules in order; only rule 4 may call the model through Omega (use an agent with tools: [] so it can call nothing), and the model can only answer mechanical|semantic.
Refusals set cell.refusal with FEATURE_ABSENT or SECURITY_SENSITIVE.
Tests: fixture repo with a clean pick, a context-only conflict, a deleted-file conflict, and a sensitive path.
Plan first, then build. Keep SonarQube checks passing.
```

## P6: Wright (Tirion as a supervised Omega worker)

```
Implement src/adapters/tirion.ts and src/crew/wright.ts following cookbook 52 and 53.
- worker.manifest.json built with createOmegaCodeWorkerAdapterManifest pointing at the tirion CLI. A `sternway admit` command runs `omega delegated-work code-worker-admit` once and stores the kit; Wright refuses to run unless the kit status is passed.
- Build .sternway/task.md from: original PR title/body/diff, conflict.json, the diff budget, the allowed paths, and (on retry) the SonarQube failing conditions and issues. The task asks for the smallest change that keeps the original fix's intent on this line, to keep the fix's test, and to add the trailer "Sternway-Cell: <cellId>" to the commit.
- Run through SubagentSupervisor with FileSubagentSessionStore(state/subagents.json), supervisorId "sternway", LocalSandbox inheritEnv:false, passing only the provider env vars. Command: tirion --prompt @.sternway/task.md --cd <worktree> --format result-json --prompt-permission-mode fail-on-ask --timeout 900 [--resume <sessionId>].
- Parse result-json; store session_id and cost in the cell checkpoint BEFORE anything else; map exit codes per SPEC (0 ok, 75 retry up to 2, 143 TIRION_TIMEOUT, 1 retry once then refuse).
- After the run, enforce the diff budget (src/policy/budget.ts) and refuse with DIFF_OVER_BUDGET if exceeded.
Tests: replace the tirion command with a fake script (like cookbook 52's reviewer-cli) that edits a file, prints result-json, and can be told to hang or exit 75.
Plan first, then build. Keep SonarQube checks passing.
```

## P7: Assayer

```
Implement src/crew/assayer.ts.
1) Red→green: on the line base SHA with only the test files → must fail (reuse Surveyor evidence if present); on the branch head → must pass. 2) Run tests.suite. 3) Push sternway/<cellId> through the journal (skip if remote SHA equals local). 4) Wait for the SonarQube Cloud analysis of the PR/branch head SHA, read the quality gate for the PR against the line; store conditions and issues.
If the gate is ERROR and wright.attempts < 2, return {retry: true, sonarFeedback} so the workflow goes back to resolve; else refuse GATE_FAILED_TWICE. If the suite breaks, refuse SUITE_BROKEN.
Tests with fake test commands and mocked Sonar responses (OK, ERROR then OK, ERROR twice).
Plan first, then build. Keep SonarQube checks passing.
```

## P8: Registrar and the workflow

```
Implement src/crew/registrar.ts and src/workflow/backport-cell.ts.
Registrar: find an open PR by head sternway/<cellId>; create a draft PR into the line if none, else update its body. The body contains: source PR link, exposure evidence, conflict class, red→green proof, Sonar gate status with analysed SHA, Tirion session id and cost, and the refusal policy note "Sternway never merges". Then record omega delegated-work review/merge/rest receipts and run patch-release-gate --check; store the result. Never call a merge endpoint.
Workflow: defineWorkflow with steps prepare, expose, pick, resolve, verify, register (SPEC section 5), run by AgentWorkflowRunner with a file checkpoint store and the journal as durable tool journal. not_affected and refusals end the cell early with that status.
Test: the PLUG TEST. Start a cell in a child process, SIGKILL it during resolve (fake Tirion hangs), restart: assert expose and pick are not re-run, Tirion is resumed with the stored session id, exactly one PR create call happens across both runs, and night.jsonl has a process.resumed event naming the step.
Plan first, then build. Keep SonarQube checks passing.
```

## P9: the night loop

```
Implement src/workflow/night.ts and `sternway night` following cookbook 41.
A night has an id (date), runs passes every config.schedule.passEveryMin minutes for nightHours hours. Each pass: Harbormaster scan, then advance unfinished trace-fix workflows (one bisect batch per fix per pass), then Herald for finished traces, then advance open cells in order (one workflow run per cell per pass, max N cells per pass). Empty pass → pass.heartbeat log line. On start, if state shows an unfinished night, log process.resumed and continue it. Handle SIGTERM/SIGINT by finishing the current step's checkpoint, then exit. Never wait for human input; any prompt → fail.
Also add `sternway once --pr N [--line L]` that runs one fix through the workflow immediately.
Tests with fake timers.
Plan first, then build. Keep SonarQube checks passing.
```

## P9b: Herald (proven OSV advisory)

```
Implement src/advisory/osv.ts and src/crew/herald.ts (docs/SPEC.md sections 4 and 6).
For each fix with a finished trace: build an OSV 1.6 record (id STERNWAY-<repo>-<pr>, summary from the fix PR title, details listing origin PR + evidence, affected[].ranges SEMVER events introduced/fixed per line, fixed="unreleased" lines kept in database_specific, references to fix PR, origin PR and backport draft PRs). Validate it against the official OSV JSON schema (vendor the schema file under src/advisory/schema/ and validate with ajv). Write runs/<night>/advisories/<pr>.osv.json and a 5-line markdown summary. Add the summary to the Registrar PR body. Herald never publishes an advisory anywhere.
If origin is unknown or a range is unconfirmed, the record says so in details and database_specific; it never invents a version.
Tests: schema-valid output for the P4b fixture, plus an unknown-origin case.
Plan first, then build. Keep SonarQube checks passing.
```

## P10: Purser and the morning report

```
Implement src/report/matrix.ts, src/report/morning-report.ts and src/crew/purser.ts.
Build facts ONLY from runs/<night>/night.jsonl and the cell checkpoints: counts, the exposure matrix (fix rows × line columns with symbols ✅ not affected, 🔴→🟢 backported, ⛔ refused, ❓ unknown, linking to evidence or PR), crash/resume lines, retries, refusals with codes, the Sonar gate per line (branch status), how many fixes each line is behind, total Tirion cost, and the BackportBench score if present.
Render with the template in docs/MORNING_REPORT_TEMPLATE.md. The model (an Omega agent with tools: []) only writes the two-sentence opening and the "one decision for you" line from those facts; every number is inserted by code, not by the model. Post the report as one comment per night on the pinned issue (idempotent by night id), and write runs/<night>/morning-report.md.
Tests: snapshot test of a report built from a fixture night.jsonl that contains a crash, a retry and a refusal.
Plan first, then build. Keep SonarQube checks passing.
```

## P11: BackportBench

```
Implement src/bench (see docs/BENCH.md).
bench/cases.json lists cases {sourcePr, humanBackportPr, line, preBackportSha}. `sternway bench` for each case: creates line branch replay/<line>-<case> at preBackportSha in the patient fork, runs the backport-cell workflow in replay mode (no PR creation; the result branch is kept), then scores against the human backport: tests pass on Sternway's branch, gate OK, human backport's own tests pass on Sternway's branch (behavioural match), files-touched Jaccard, and diff size ratio. Refusals count as agreement if the human did not backport either.
Write bench/results/<date>.json and a markdown table bench/RESULTS.md. Resumable: finished cases are skipped.
Plan first, then build. Keep SonarQube checks passing.
```

## P12: hardening and README

```
Review the whole repo against docs/SPEC.md section 8 (trust policy) and add any missing tests. Fix all open SonarQube issues on new code. Write the README from docs/README_DRAFT.md, filling in real commands and the BackportBench numbers from bench/RESULTS.md. Do not change the quality gate.
```

## P13: Night Console (data layer and frame)

```
Read docs/DESIGN.md completely: it is the design specification, including its hard bans.
Create console/ as a Vite + React + TypeScript app inside this repo (no UI kit, no Tailwind). Self-host Geist Sans and Geist Mono. Implement the colour, type and spacing tokens from DESIGN.md section 2 as CSS variables, dark and light themes.
Add scripts/console-data.ts and `npm run console:build`, which read runs/** and bench/results/** and write console/public/data/{nights,night-<date>,fixes,lines,bench}.json. Use zod to validate the input; fail loudly on malformed logs.
Build the frame: the 232px sidebar (nights, lines, bench), hash routing for /, /night/:date, /fix/:pr, /lines, /bench, a ⌘K command menu that jumps to any fix, line or night, and keyboard navigation (j/k, enter, [ ]).
Add .github/workflows/pages.yml to build and deploy console/ to GitHub Pages on pushes to main that touch runs/, bench/ or console/.
Tests: vitest for the data transforms with fixture logs that include a crash, a refusal and an unknown exposure; Testing Library for routing and the command menu.
Plan first, then build. Keep SonarQube checks passing. ≥80% coverage on new code.
```

## P14: Night Console (screens and motion)

```
Implement the five screens from docs/DESIGN.md section 3: Morning, Night timeline (agent lanes, crash marker, hatched gap, heartbeat ticks, replay scrubber with live log panel), Fix (origin card, bisect strip, per-line evidence, OSV panel with copy), Lines (release-health table with sparklines), Bench (sortable tables, failures included).
Implement the motion table in docs/DESIGN.md section 4 with the `motion` library: animate only transform and opacity; every sequence is disabled under prefers-reduced-motion and shows the final state at once.
Accessibility: AA contrast, visible --signal focus rings, every state shown as glyph + label, not colour alone.
Then audit your own output against DESIGN.md section 2 "Hard bans" and remove anything that breaks them. Run Lighthouse in CI (treosh/lighthouse-ci-action) with all categories ≥ 0.95.
Tests for every component's states, including reduced motion.
Plan first, then build. Keep SonarQube checks passing.
```

---

### Tips
- Use one Tirion session per prompt. If a prompt is too large, Tirion can split it: "do part 1 only, then stop".
- Keep the Vortex panel or SonarQube results on screen while you record the build. That footage is the first 30 seconds of the demo.
- If a Tirion answer drifts from the spec, reply: "Re-read docs/SPEC.md section N and align."
