# Sternway

[![CI](https://github.com/angelraph/sternway/actions/workflows/ci.yml/badge.svg)](https://github.com/angelraph/sternway/actions/workflows/ci.yml)
[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=angelraph_sternway&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=angelraph_sternway)

When a fix lands on `main`, projects that support older release lines (`5.x`, `4.x`) rarely know which of those lines really have the bug, which released versions ship it, or which commit introduced it. Sternway answers by execution: it runs the fix's own test on each line and back through history, and [Tirion](https://www.tirioncode.com) writes the backports where a cherry-pick conflicts. SonarQube decides what reaches a human, and Sternway never merges anything: every result is a draft PR, an advisory draft or a line in the morning report.

The design is in [docs/SPEC.md](docs/SPEC.md).

## Verify it yourself

One command, from a fresh clone, reading only committed files (plus GitHub when it can):

```sh
npx github:angelraph/sternway verify runs/<night>
```

It prints a pass/fail table of six required checks and exits `0` only when all of them pass: the night ran 6 h or more with no gap over three pass intervals; nothing was started by hand; every kill resumed at the same step, cell and Tirion session without re-running a finished step; exactly one PR per cell; no PR marked ready before its SonarQube gate was OK, and no merge; and the log parses fully and is in time order. Add `--json` for the raw report, or set `PATIENT_REPO` to compare the PRs with GitHub. The checks are in [src/verify/verify.ts](src/verify/verify.ts).

**Qualifies: six checks, six links**

| Requirement | Where to check it |
|---|---|
| Public repository with an open-source license | [LICENSE](LICENSE) (Apache-2.0) |
| SonarQube quality gate on `main` | [sonar-project.properties](sonar-project.properties), gate badge above, [CI workflow](.github/workflows/ci.yml) |
| The 6-hour unattended log | [runs/](runs/): `runs/<night>/night.jsonl`, checked by `sternway verify` |
| The plug test, in the log | `process.started` with no `night.end` before it, then `process.resumed` with `fromStep` in `runs/<night>/night.jsonl` ([runs/](runs/)); the test: [test/workflow/backport-cell.test.ts](test/workflow/backport-cell.test.ts) |
| Omega usage | [Omega usage](#omega-usage), [src/workflow/backport-cell.ts](src/workflow/backport-cell.ts) |
| Tirion as the builder | [Built with Tirion, checked by SonarQube](#built-with-tirion-checked-by-sonarqube), the prompts it built from: [prompts/](prompts/) |

## How a night works

A night is a loop of passes (one every 20 minutes by default). Each fix is first traced to its origin; then each cell (one fix x one release line) is advanced by at most one workflow run per pass. Every step is checkpointed before the next one starts.

```
Harbormaster ──► Tracer ──► Surveyor ──► Pilot ──┬─(clean)──────────► Assayer ──► Registrar ──► Herald ──► Purser
 (queue)       (bisect    (exposure   (cherry-  │                      ▲  │        (draft PR)   (OSV      (morning
               origin,    per line)   pick)     └─(conflict)─► Wright ─┘  │                     advisory)  report)
               per fix)                                       (Tirion)   ◄┘ one bounded retry with
                                                                            Sonar failures attached
```

| Crew member | Role | Model | Hands on |
|---|---|---|---|
| Harbormaster | finds merged fixes, builds the fix x line queue | none | new cells in `state/queue.json`; `NO_TEST_IN_FIX` refusals |
| Tracer | bisects with the fix's own test to the commit that introduced the bug | none | origin commit, its PR and first release, per-line ranges |
| Surveyor | runs the fix's test on each unfixed line | none | exposure: `affected`, `not_affected` or `unknown`, with evidence |
| Pilot | cherry-picks onto the line, classifies conflicts (rules first) | small model, no tools (rule 4 only) | `clean`, or `conflict` with `mechanical` / `semantic` / `refuse` |
| Wright | resolves conflicts within the diff budget | Tirion (the only code writer) | a commit with the `Sternway-Cell` trailer, the Tirion session id and cost |
| Assayer | proves red to green, runs the suite, pushes, reads the SonarQube gate against the target line | none | verify record; on a gate failure, one retry back to the Wright with the Sonar issues |
| Registrar | opens or updates exactly one draft PR per cell, records Omega receipts and the release gate | none | draft PR URL, Omega receipts |
| Herald | writes the OSV 1.6 advisory draft per fix (never publishes it) | none | `runs/<night>/advisories/<pr>.osv.json` and a summary |
| Purser | writes the morning report from the night's facts | small model, no tools | `runs/<night>/morning-report.md` and one issue comment per night |

## What it produces

- An **exposure matrix**: each fix against each supported line, proven by running the test.
- **Draft PRs with evidence**: red before, green after, the suite, the SonarQube gate for the PR against that line, and the commands and SHAs behind them.
- **OSV advisory drafts** (`osv.json`, schema 1.6) with the origin commit and affected ranges; unknown or unconfirmed ranges are labelled, never guessed.
- A **morning report** with the matrix, what went wrong and line health. Template: [docs/MORNING_REPORT_TEMPLATE.md](docs/MORNING_REPORT_TEMPLATE.md).

## Trust

Every rule is enforced in code and proven by a test; [docs/TRUST.md](docs/TRUST.md) maps each rule to the function that enforces it and the test that proves it. The five that matter most:

1. Sternway writes only to `sternway/sw-<pr>-<line>` branches. A push to `main`, a release line or any other branch throws before git runs.
2. It never merges and never marks a PR ready. A test scans all of `src` for merge endpoints, ready-for-review calls and `draft: false`.
3. The SonarQube adapter is read-only: GET on four allowlisted endpoints. Quality gate changes and any POST are refused before a request is sent.
4. No exposure proof, no backport. `unknown` exposure is reported, never acted on, and a fix without a test is `NO_TEST_IN_FIX`.
5. Backports stay within a diff budget (at most `maxDiffRatio` times the fix's churn, only the fix's files and allowed paths), and Tirion runs with no inherited environment: only its settings and the named provider key, never the GitHub or SonarQube token.

## Built with Tirion, checked by SonarQube

Tirion wrote this codebase. SonarQube Cloud and CI checked every push, and when they caught a problem in Tirion's code, Tirion fixed it:

- [`eaeda14`](https://github.com/angelraph/sternway/commit/eaeda14): two vulnerabilities in the CI workflow; actions are now pinned to commit SHAs and installs run with `--ignore-scripts`.
- [`44e4a23`](https://github.com/angelraph/sternway/commit/44e4a23): S4036, the Surveyor launched `taskkill` through PATH; it now uses the absolute system path.
- [`d0304f1`](https://github.com/angelraph/sternway/commit/d0304f1): Linux CI (git 2.43) never saw git's "first bad commit" text, so the bisect ran to its probe cap; the end of a bisect is now read from `refs/bisect/*`. Also three S5852 regexes that could backtrack.
- [`de2658c`](https://github.com/angelraph/sternway/commit/de2658c): the bisect log now records the origin explicitly on every platform; the Surveyor's multiline regexes are gone (S5852).
- [`6b2f8a7`](https://github.com/angelraph/sternway/commit/6b2f8a7): S2871 (a sort without a compare function) and S4036 (git through PATH, twice) in the fake Tirion test fixture.
- [`c178e44`](https://github.com/angelraph/sternway/commit/c178e44): Linux CI caught a TypeScript parameter property that Node's type stripping cannot load in child-process fixtures; Tirion replaced it and added lint rules so non-erasable syntax cannot come back.
- [`96dbec7`](https://github.com/angelraph/sternway/commit/96dbec7): S3516, `runNight` returned the same value on every path; it now resolves `void` and the CLI owns the exit code.

## Omega usage

Sternway's agents run on [Omega](https://github.com/future-agi/omega) (`@future-agi/*` packages only):

| Omega API | Where |
|---|---|
| `defineWorkflow` + `AgentWorkflowRunner`, file checkpoint store | the `backport-cell` workflow: [src/workflow/backport-cell.ts](src/workflow/backport-cell.ts), [src/durability/checkpoint.ts](src/durability/checkpoint.ts) |
| `SubagentSupervisor` + `FileSubagentSessionStore` (`state/subagents.json`), `LocalSandbox({ inheritEnv: false })` | the Wright running Tirion: [src/crew/wright.ts](src/crew/wright.ts), [src/adapters/tirion.ts](src/adapters/tirion.ts) |
| `omega delegated-work code-worker-admit` | admitting Tirion as a code worker (`sternway admit`): [src/crew/admission.ts](src/crew/admission.ts), [worker.manifest.json](worker.manifest.json) |
| `omega delegated-work` patch-capture, run, review, merge (Omega's integration receipt, not a GitHub merge), rest, and `patch-release-gate --check` | the Registrar: [src/crew/registrar.ts](src/crew/registrar.ts) |
| `omegaDurableTaskScheduleDueState` (the durable-task scheduler's due state) | the night loop's pass timing: [src/workflow/night.ts](src/workflow/night.ts) |
| `agent({ tools: [] })`, no memory | the Pilot's classifier and the Purser's writer: [src/crew/pilot.ts](src/crew/pilot.ts), [src/crew/purser.ts](src/crew/purser.ts) |

## BackportBench and TraceBench

- **BackportBench** replays real backports of the patient repo: the line as it was before the maintainer's backport, then Sternway on it. It measures whether Sternway's exposure agrees with what the maintainers did, whether the fix's tests pass on Sternway's branch, whether the maintainers' own backport tests also pass there (behaviour match), the SonarQube gate, the size ratio, file overlap, cost and time.
- **TraceBench** traces fixes from published security advisories and compares Sternway's proven affected ranges with the advisory's: exact, tighter (proven), wider (proven) or unknown.

```sh
npx sternway bench pick --repo fastify/fastify --line 5.x   # writes bench/cases.json
npx sternway bench                                          # BackportBench, the report split
npx sternway bench pick-advisories --repo fastify/fastify   # writes tracebench/cases.json
npx sternway bench trace                                    # TraceBench
```

Both write every case, failures included, to `bench/RESULTS.md`. Results are published after the first real run; the method is in [docs/BENCH.md](docs/BENCH.md).

## Running it

Prerequisites:

- Node 22 (22.18 or later) and git.
- Tirion, installed at its standard location or named by `TIRION_PATH`, with a provider profile.
- The Omega CLI (`OMEGA_PATH` when not at its standard location) and an Omega-supported provider key, for example `ANTHROPIC_API_KEY`.
- A GitHub token with repo scope on the patient fork (contents, pull requests, issues).
- A `.sternway.yml` on the patient repo's default branch; start from [.sternway.example.yml](.sternway.example.yml).

Environment, from [.env.example](.env.example): `GITHUB_TOKEN`, `SONAR_TOKEN`, `PATIENT_REPO`, `OMEGA_LIVE_MODEL`, `ANTHROPIC_API_KEY`, `TIRION_SETTINGS_PATH`, `TIRION_PATH`. Optional: `STERNWAY_CONFIG` (a local `.sternway.yml`), `STERNWAY_SOURCE_REPO`, `OMEGA_PATH`, `STERNWAY_GIT_NAME` / `STERNWAY_GIT_EMAIL`.

No global git identity is needed: every git command that creates a commit gets one in its own environment (`GIT_AUTHOR_*` / `GIT_COMMITTER_*`), from `STERNWAY_GIT_NAME` / `STERNWAY_GIT_EMAIL`, else `.sternway.yml`'s `git.identity`, else `Sternway <sternway@users.noreply.github.com>`. A cherry-pick keeps the fix's author and only sets the committer. Sternway writes no git config file.

```sh
npm ci
npm run build
npx sternway --help                  # usage and exit codes; sternway <command> --help for one command
npx sternway admit                   # admit Tirion as an Omega code worker, once
npx sternway once --pr 7343          # one fix now (add --line 5.x for one line)
npx sternway night                   # the night shift (--hours H --every M override the schedule)
npx sternway report                  # rebuild the last night's morning report (--night YYYY-MM-DD)
npx sternway audit                   # backport debt: which merged fixes still ship broken on each line
npx sternway verify runs/<night>     # the six checks of "Verify it yourself"
```

`sternway audit [--since REF|DATE] [--lines 5.x,4.x] [--limit N] [--only PR] [--queue]` decides, per merged fix and supported line, `backported` (a cherry-pick, a `(#N)` subject or a merged PR into the line), `affected-not-backported` (the fix's own tests are red there), `not-affected` (green) or `unknown`. It makes no model call and never pushes, comments or opens a PR; it resumes after a kill without re-running a finished pair, and writes `runs/audit-<date>/audit.json`, `audit.md` and `audit.jsonl`. `--queue` hands the affected pairs to the next night as normal cells.

Exit codes: `0` success, `1` the command failed (reason on stderr), `2` a usage error; `once` also returns `2` while a cell is still waiting, for example on the SonarQube analysis. For the 6-hour unattended run on a server, follow [docs/VPS_RUNBOOK.md](docs/VPS_RUNBOOK.md).

## Durability

- **Checkpoints**: one file per cell, `state/cells/<cellId>.checkpoint.json`, written to a temp file and renamed, so a kill never leaves half a checkpoint.
- **Journal**: every side effect (push, PR create, issue comment, Tirion run) writes an `intent` line to `state/journal.jsonl` before and a `done` line after. On restart, an intent without done is checked against reality before it is retried.
- **Bisect log**: each probe is appended to `state/fixes/<pr>.bisect.log` and replayed on restart, so a finished probe is never run again.
- **The plug test**: kill the process during `resolve`, restart, and it resumes at that step in the same Tirion session and opens exactly one PR. It is proven by "THE PLUG TEST" in [test/workflow/backport-cell.test.ts](test/workflow/backport-cell.test.ts) (a real SIGKILL of a child process), with the bisect case in [test/workflow/trace-fix.test.ts](test/workflow/trace-fix.test.ts) and the kill-mid-write cases in [test/durability/checkpoint.test.ts](test/durability/checkpoint.test.ts) and [test/durability/journal.test.ts](test/durability/journal.test.ts).

## Development

```sh
npm run lint        # eslint
npm run typecheck   # tsc --noEmit
npm test            # vitest with coverage (coverage/)
npm run build       # tsc -p tsconfig.build.json into dist/
```

Child-process tests run `src` through Node's type stripping, so only erasable TypeScript is allowed (lint enforces it).

## Credits

Built with Tirion, the main builder: all product code and tests in `src/` and `test/` were written by Tirion from the prompts in [prompts/](prompts/) and [docs/TIRION_PROMPTS.md](docs/TIRION_PROMPTS.md). Claude (a helper agent) planned the spec and wrote the prompts and docs, reviewed Tirion's work, ran the Windows and Linux checks and wrote the commit messages; it did not write product code.

Licensed under Apache-2.0 (see [LICENSE](LICENSE)).
