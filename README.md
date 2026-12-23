# Sternway

**Every fix reaches every release line that needs it. By morning, with proof.**

[![CI](https://github.com/angelraph/sternway/actions/workflows/ci.yml/badge.svg)](https://github.com/angelraph/sternway/actions/workflows/ci.yml)
[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=angelraph_sternway&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=angelraph_sternway)

[**Night Console: angelraph.github.io/sternway**](https://angelraph.github.io/sternway/) · [**Demo film**](video/README.md) · [SonarQube Cloud](https://sonarcloud.io/summary/overall?id=angelraph_sternway) · [The night's run log](runs/) · [Submission](SUBMISSION.md) · [Trust rules](docs/TRUST.md) · [Design](docs/SPEC.md) · [Internal review](AUDIT.md)

[![The Night Console landing page](media/landing.png)](https://angelraph.github.io/sternway/)

When a fix lands on `main`, a project that still supports older release lines has homework. Which of those lines have the bug? Which published versions ship it? Which commit brought it in? Who writes the backport when the cherry-pick conflicts? Sternway does that homework overnight. It answers each question by running the fix's own test, has [Tirion](https://www.tirioncode.com) write the backports, lets SonarQube decide what reaches a person, and never merges anything.

## At a glance

| | |
|---|---|
| **What it does** | For each merged fix: finds where the bug came from, proves which release lines are affected, backports the fix to those lines, and drafts an OSV advisory |
| **Proof, not guesses** | A line is "affected" only when the fix's own test fails there. "Unknown" is reported as unknown |
| **The crew** | Nine agents on [Omega](https://github.com/future-agi/omega): Harbormaster, Tracer, Surveyor, Pilot, Wright, Assayer, Registrar, Herald, Purser |
| **Who writes code** | Tirion, and only Tirion, as a supervised Omega code worker inside a diff budget |
| **Who decides** | SonarQube's gate on the draft PR against its release line, then a person. Sternway opens draft PRs and never merges |
| **Real audit on fastify** | 25 recent fixes x 2 lines: **17 fixes still ship broken** on 5.x or 4.x, proven by their own tests (24 pairs). 10 pairs were already backported, 4 are not affected, 12 could not be proven either way. [runs/audit-2026-12-21](runs/audit-2026-12-21/audit.md) |
| **The night** | 6 hours on fastify, unattended, 22:51 to 04:51 UTC on 21 to 22 Dec, then a follow-up in the same log ([runs/2026-12-21](runs/2026-12-21/)) and a 1 hour run that read the last SonarQube gates ([runs/2026-12-22](runs/2026-12-22/)). 17 fixes traced, 24 fix x line cells: **10 draft PRs** on the fork, each with a passing SonarQube gate, none merged. 8 carry a backport. 2 (#1 and #9) are empty: Tirion found the line already handles the bug and wrote why, for a person to confirm ([AUDIT.md](AUDIT.md), finding 8). Of the other 14 cells, 4 found the change already on the line, 3 lines lack the code, and 7 needed a person after Tirion or the gate said no. Killed with `kill -9` twice on purpose; it resumed at the same step each time |
| **Built by** | Tirion, from the build prompts in [prompts/](prompts/). SonarQube Cloud checked every push; the gate on `main` passes with 0 open issues |
| **Night Console** | A static site built from `runs/`, 17 pages, every number linked to its evidence. Lighthouse 0.95 or more in every category, checked in CI |

## Contents

- [The idea in one minute](#the-idea-in-one-minute)
- [Check it yourself](#check-it-yourself)
- [Product tour](#product-tour)
- [How a night works](#how-a-night-works)
- [What it produces](#what-it-produces)
- [Trust](#trust)
- [Built with Tirion, checked by SonarQube](#built-with-tirion-checked-by-sonarqube)
- [Omega usage](#omega-usage)
- [The audit, BackportBench and TraceBench](#the-audit-backportbench-and-tracebench)
- [Verification](#verification)
- [Build log](#build-log)
- [Quickstart](#quickstart)
- [Durability](#durability)
- [Repository layout](#repository-layout)
- [Documentation](#documentation)
- [Risks and limits](#risks-and-limits)

## The idea in one minute

A fix on `main` comes with a test that fails before the fix and passes after it. That test is the cheapest proof there is, and Sternway uses it for everything:

| Question | How Sternway answers it |
|---|---|
| Which lines have the bug? | Run the fix's test on the head of each release line. Red means affected, green means not affected |
| Where did the bug come from? | Run the same test back through release tags, then `git bisect` between the last good and first bad commit |
| Which published versions ship it? | The tags between the origin and the fix, per line |
| Who writes the backport? | A clean cherry-pick goes straight through. A conflict goes to Tirion, inside a diff budget |
| Is the backport right? | The test goes red to green on that line, the line's suite passes, and SonarQube's gate passes for that PR against that line |

Backport bots stop at the first conflict, and nobody proves who is affected. Sternway does both, and shows its working.

## Check it yourself

One command, from a fresh clone, reading only committed files:

```sh
npx github:angelraph/sternway verify runs/2026-12-21
```

It prints six checks and exits `0` only when all of them pass:

| Check | What it proves |
|---|---|
| Duration | the night ran 6 hours or more, with no gap longer than three pass intervals |
| Unattended | every process start in the log is the `night` command, with no manual or interactive command. The restarts a person made are listed in [AUDIT.md](AUDIT.md) |
| Resume | every kill was followed by a resume at the same step, cell and Tirion session, with no finished step run again |
| Idempotence | exactly one PR per cell |
| Gates | no PR was marked ready before its SonarQube gate passed, and nothing was merged |
| Integrity | the log parses fully and is in time order |

Add `--json` for the raw report. The checks are in [src/verify/verify.ts](src/verify/verify.ts).

## Product tour

The [Night Console](https://angelraph.github.io/sternway/) is built from `runs/` at deploy time. It has no server and no database.

| | |
|---|---|
| ![Landing page](media/landing.png) | **Landing.** Where each fix stands on each line right now, from every committed run, with the numbers counted once. |
| ![Morning report](media/morning.png) | **Morning.** The report for one night: what was checked, what needs a person, and what went wrong, grouped by kind. |
| ![Night timeline](media/night.png) | **Night.** The run log as a timeline, one row per agent, with every restart and the step each one resumed from. Replay it with Space. |
| ![One fix](media/fix.png) | **Fix.** One fix across lines: the test that proved exposure, Tirion's session, red to green, the SonarQube gate and the draft PR, with every evidence file. |
| ![Backport debt](media/debt.png) | **Backport debt.** From `sternway audit`: merged fixes that still ship broken on an older line, proven by their own tests, with no model calls. |
| ![Verify](media/verify.png) | **Verify.** The six checks `sternway verify` runs on the committed night, and their result. |

On a phone the matrix turns into cards ([landing](media/landing-mobile.png), [morning](media/morning-mobile.png)).

## How a night works

A night is a loop of passes, one every 20 minutes. Each fix is traced first. Then each cell (one fix x one release line) moves forward by at most one workflow run per pass. Every step is checkpointed before the next one starts.

```
Harbormaster ──► Tracer ──► Surveyor ──► Pilot ──┬─(clean)──────────► Assayer ──► Registrar ──► Herald ──► Purser
 (queue)       (bisect    (exposure   (cherry-  │                      ▲  │        (draft PR)   (OSV      (morning
               origin,    per line)   pick)     └─(conflict)─► Wright ─┘  │                     advisory)  report)
               per fix)                                       (Tirion)   ◄┘ one bounded retry with
                                                                            Sonar failures attached
```

| Crew member | Role | Model | Output |
|---|---|---|---|
| Harbormaster | finds merged fixes, builds the fix x line queue | none | new cells in `state/queue.json`; `NO_TEST_IN_FIX` refusals |
| Tracer | bisects with the fix's own test to the commit that introduced the bug | none | origin commit, its PR and first release, per line ranges |
| Surveyor | runs the fix's test on each unfixed line | none | `affected`, `not_affected` or `unknown`, with evidence |
| Pilot | cherry-picks onto the line and classifies conflicts, rules first | small local model, no tools | `clean`, or `conflict` as `mechanical`, `semantic` or `refuse` |
| Wright | resolves conflicts within the diff budget | Tirion, the only code writer | a commit with the `Sternway-Cell` trailer, the Tirion session id and cost |
| Assayer | proves red to green, runs the suite, pushes, opens the draft PR, reads its SonarQube gate | none | the verify record; on a gate failure, one retry to the Wright with the Sonar issues |
| Registrar | opens or updates exactly one draft PR per cell, records Omega receipts | none | the draft PR, Omega receipts |
| Herald | writes the OSV 1.6 advisory draft per fix, never publishes it | none | `runs/<night>/advisories/<pr>.osv.json` |
| Purser | writes the morning report from the night's facts | small local model, no tools | `runs/<night>/morning-report.md` |

The Pilot and the Purser run on Omega's `agent()` with a local Ollama model (qwen2.5:3b) on the same server: no API key and no per-token cost. Both fall back to rules when the model is slow or unsure.

## What it produces

- An **exposure matrix**: each fix against each supported line, proven by running the test.
- **Draft PRs with evidence**: red before, green after, the suite, the SonarQube gate for that PR against that line, and the commands and SHAs behind them.
- **OSV advisory drafts** (schema 1.6) with the origin commit and affected ranges. Unknown ranges are labelled, never guessed.
- A **morning report** with the matrix, what went wrong overnight and one decision for a person. Template: [docs/MORNING_REPORT_TEMPLATE.md](docs/MORNING_REPORT_TEMPLATE.md).
- A **backport debt audit** (`sternway audit`) of fixes that reached `main` and never reached an older line.

## Trust

Each rule is enforced in code and proven by a test. [docs/TRUST.md](docs/TRUST.md) maps every rule to the function that enforces it and the test that proves it.

1. Sternway writes only to `sternway/sw-<pr>-<line>` branches. A push to `main`, a release line or any other branch throws before git runs.
2. It never merges and never marks a PR ready. A test scans all of `src` for merge endpoints, ready-for-review calls and `draft: false`.
3. The SonarQube adapter only reads: GET on four allowlisted endpoints. Gate changes and any POST are refused before a request is sent.
4. No proof of exposure, no backport. `unknown` is reported and never acted on. A fix without a test is refused as `NO_TEST_IN_FIX`.
5. Backports stay inside a diff budget: at most `maxDiffRatio` times the fix's churn, only the fix's files and allowed paths. Tirion runs with no inherited environment, never with the GitHub or SonarQube token.

## Built with Tirion, checked by SonarQube

Tirion wrote this codebase: every file in `src/`, `test/`, `console/` and `scripts/`, from the prompts in [prompts/](prompts/). SonarQube Cloud and CI checked every push. When they caught a problem in Tirion's code, Tirion fixed it:

| Commit | What SonarQube or CI caught |
|---|---|
| [`eaeda14`](https://github.com/angelraph/sternway/commit/eaeda14) | two vulnerabilities in the CI workflow; actions are now pinned to commit SHAs and installs run with `--ignore-scripts` |
| [`44e4a23`](https://github.com/angelraph/sternway/commit/44e4a23) | S4036: the Surveyor started `taskkill` through PATH; it now uses the absolute path |
| [`d0304f1`](https://github.com/angelraph/sternway/commit/d0304f1) | Linux CI never saw git's "first bad commit" text; the end of a bisect is now read from `refs/bisect/*`. Also three S5852 regexes that could backtrack |
| [`de2658c`](https://github.com/angelraph/sternway/commit/de2658c) | the bisect log records the origin on every platform; the Surveyor's multiline regexes are gone (S5852) |
| [`6b2f8a7`](https://github.com/angelraph/sternway/commit/6b2f8a7) | S2871, a sort without a compare function, and S4036, git through PATH twice, in a test fixture |
| [`c178e44`](https://github.com/angelraph/sternway/commit/c178e44) | a TypeScript parameter property that Node's type stripping cannot load; lint rules now block non-erasable syntax |
| [`96dbec7`](https://github.com/angelraph/sternway/commit/96dbec7) | S3516: `runNight` returned the same value on every path |
| [`6272aa2`](https://github.com/angelraph/sternway/commit/6272aa2) | S6845: `tabIndex` on two non-interactive elements in the console |
| [`7bd2aaf`](https://github.com/angelraph/sternway/commit/7bd2aaf) | the real night: SonarQube Cloud refuses `api/ce/*` for a user token and keeps no results for non-main branches on the free plan; the gate is now read on the draft PR |
| [`848a30b`](https://github.com/angelraph/sternway/commit/848a30b) | the real night: an empty cherry-pick was retried on every pass; it now ends the cell as `PICK_EMPTY` for a person |
| [`31310eb`](https://github.com/angelraph/sternway/commit/31310eb) | the real night: two empty commits passed the Assayer as red to green; it now runs the fix's version of the test, and an empty change ends as `NO_CHANGE` |

Inside Sternway, Tirion is the only part allowed to write a backport, and SonarQube decides whether that backport ever reaches a person.

## Omega usage

Sternway's agents run on [Omega](https://github.com/future-agi/omega), `@future-agi/*` packages only:

| Omega API | Where |
|---|---|
| `defineWorkflow` and `AgentWorkflowRunner`, with a file checkpoint store | the backport cell workflow: [src/workflow/backport-cell.ts](src/workflow/backport-cell.ts), [src/durability/checkpoint.ts](src/durability/checkpoint.ts) |
| `SubagentSupervisor`, `FileSubagentSessionStore` and `LocalSandbox({ inheritEnv: false })` | the Wright running Tirion: [src/crew/wright.ts](src/crew/wright.ts), [src/adapters/tirion.ts](src/adapters/tirion.ts) |
| `omega delegated-work code-worker-admit` | admitting Tirion as a code worker (`sternway admit`): [src/crew/admission.ts](src/crew/admission.ts), [worker.manifest.json](worker.manifest.json) |
| `omega delegated-work` patch capture, run, review, integration receipt and `patch-release-gate --check` | the Registrar: [src/crew/registrar.ts](src/crew/registrar.ts) |
| `omegaDurableTaskScheduleDueState` | the night loop's pass timing: [src/workflow/night.ts](src/workflow/night.ts) |
| `agent({ tools: [] })`, no memory | the Pilot's classifier and the Purser's writer: [src/crew/pilot.ts](src/crew/pilot.ts), [src/crew/purser.ts](src/crew/purser.ts) |

## The audit, BackportBench and TraceBench

**The audit** looks back over a project's history. For every fix merged since a date, and every supported line, it decides one status: `backported`, `affected-not-backported` (the fix's tests fail on the line head), `not-affected` or `unknown`. It makes no model call, never pushes and never opens a PR. On fastify (25 fixes since June 2025, lines 5.x and 4.x) it found:

| Status | Pairs |
|---|---|
| affected, not backported | 24 |
| backported | 10 |
| not affected | 4 |
| unknown | 12 |

Two full runs gave the same result. Every cell links to its evidence: [runs/audit-2026-12-21/audit.md](runs/audit-2026-12-21/audit.md).

**TraceBench** traces fixes from fastify's published security advisories and compares Sternway's proven affected ranges with the advisory's: exact, tighter, wider or unknown. On 4 advisories and 5 control fixes it found no origin at all: every case is `unknown`. In 7 of the 9 the fix's test fails on every release tag the Tracer tried (`NO_GOOD_TAG`), so bisect has no good starting point, and in the other 2 the test does not fail at the fix's parent commit (`TEST_NOT_RED_AT_PARENT`). That is a real limit of tracing with the fix's own test, and we report it as such: [bench/RESULTS.md](bench/RESULTS.md).

**BackportBench** replays real backports the maintainers made by hand and compares Sternway's result with theirs. The harness is in [src/bench/](src/bench/) and the method in [docs/BENCH.md](docs/BENCH.md). We have not run it on fastify yet, so there is no score to show.

## Verification

| Check | Result |
|---|---|
| Tests | 872 tests in 55 files, passing on Linux with no global git identity, as CI runs them |
| Lint and types | ESLint and `tsc --noEmit`, both clean |
| SonarQube Cloud | gate passing on `main`, 0 open issues |
| Night Console | Lighthouse 0.95 or more in performance, accessibility, best practices and SEO, median of 3 runs, in CI before every deploy |
| The plug test | a real `SIGKILL` of a child process during `resolve` in [test/workflow/backport-cell.test.ts](test/workflow/backport-cell.test.ts), and two `kill -9` during the real night: at 23:35 UTC while the Tracer was working, and at 02:04 UTC while the Assayer was verifying `sw-6929-5.x`, which resumed from `verify` with nothing re-run. Three more restarts deployed fixes. `sternway verify` checks all five |
| The night | `sternway verify runs/2026-12-21` passes all six checks |

Internal review rounds are in [AUDIT.md](AUDIT.md). It is an internal review, not a third party audit.

## Build log

| Date | Milestone |
|---|---|
| 2026-12-17 | Spec, trust rules and the first build prompts; Tirion scaffolds the project; SonarQube Cloud and CI on every push |
| 2026-12-19 | Durability (checkpoints, journal), the adapters, Harbormaster, Surveyor and Tracer, each with its Sonar findings fixed |
| 2026-12-20 | Pilot, Wright (Tirion as an Omega code worker), Assayer, Registrar, the backport cell workflow, the plug test, the night loop, Herald and OSV |
| 2026-12-21 | Purser and the morning report, BackportBench and TraceBench, hardening, `sternway audit` and `sternway verify`, the Night Console with 17 pages and a Lighthouse gate. The real fastify audit: 17 fixes still broken |
| 2026-12-22 | The 6 hour night on fastify, with the plug test, committed to `runs/`. What the real services taught us went back to Tirion the same morning (P20 to P30): the SonarQube gate is read on the draft PR, an empty pick or an empty change goes to a person, the Assayer runs the fix's version of the test, fix links point at the upstream repository, and the console counts each cell once. 10 draft PRs on the fork, each with a passing gate, 8 of them with a backport |
| 2026-12-23 | A check of every link a judge can click. The 21 Dec report's links fixed by hand (only links changed), and P31: one helper builds every fix link, and a test fails CI on any broken link in the docs or the committed runs |

## Quickstart

Requirements: Node 22.18 or later, git, Tirion with a provider profile, and the Omega CLI.

```sh
git clone https://github.com/angelraph/sternway.git
cd sternway
npm ci
npm run build
npx sternway --help
```

The audit needs no model and no token:

```sh
cp docs/patient/fastify.sternway.yml .sternway.yml
STERNWAY_CONFIG=.sternway.yml PATIENT_REPO=angelraph/fastify npx sternway audit --since 2025-06-01 --limit 25
```

A night on your own fork:

```sh
npx sternway admit                   # admit Tirion as an Omega code worker, once
npx sternway once --pr 7343          # one fix now (add --line 5.x for one line)
npx sternway audit --queue           # queue the proven gaps for the next night
npx sternway night                   # the night shift (--hours H --every M)
npx sternway report                  # rebuild a morning report
npx sternway verify runs/<night>     # the six checks
```

Environment, from [.env.example](.env.example): `GITHUB_TOKEN`, `SONAR_TOKEN`, `PATIENT_REPO`, `OMEGA_LIVE_MODEL`, `TIRION_SETTINGS_PATH`, `TIRION_PATH`. For the 6 hour run on a server, follow [docs/VPS_RUNBOOK.md](docs/VPS_RUNBOOK.md). Exit codes: `0` success, `1` the command failed, `2` a usage error.

## Durability

- **Checkpoints**: one file per cell, written to a temp file and renamed, so a kill never leaves half a checkpoint.
- **Journal**: every side effect (push, PR, comment, Tirion run) writes an `intent` line before and a `done` line after. On restart, an intent without done is checked against reality before it is retried.
- **Bisect log**: each probe is appended and replayed on restart, so a finished probe never runs again.
- **The plug test**: kill the process during `resolve`, start it again, and it resumes at that step in the same Tirion session and opens exactly one PR.

## Repository layout

```
src/crew/          the nine agents, one file each
src/workflow/      the Omega workflows: tracing a fix, the backport cell, the night loop
src/durability/    checkpoints, the intent and done journal, the run log
src/adapters/      git, GitHub, SonarQube Cloud and Tirion
src/policy/        the trust rules
src/advisory/      OSV advisories
src/report/        the morning report
src/audit/         sternway audit
src/verify/        sternway verify
src/bench/         BackportBench and TraceBench
console/           the Night Console (Vite, React), built from runs/
scripts/           the console data builder
test/              unit, workflow and child process tests
prompts/           every build prompt Tirion was given, in order
runs/              committed nights and audits: run logs, morning reports, evidence, advisories
docs/              spec, trust rules, design, bench method, runbook
media/             screenshots used in this README
video/             the demo film: script, transcript and the source of every shot
```

## Documentation

| Document | Contents |
|---|---|
| [docs/SPEC.md](docs/SPEC.md) | The design: the crew, the cell workflow, the config, the failure codes |
| [docs/TRUST.md](docs/TRUST.md) | Every trust rule, the code that enforces it and the test that proves it |
| [docs/DESIGN.md](docs/DESIGN.md) | The Night Console's design system |
| [docs/BENCH.md](docs/BENCH.md) | How BackportBench and TraceBench pick and score cases |
| [docs/VPS_RUNBOOK.md](docs/VPS_RUNBOOK.md) | Running the 6 hour night on a server |
| [AGENTS.md](AGENTS.md) | Working on this repository as a coding agent |
| [SUBMISSION.md](SUBMISSION.md) | The Night Shift submission |
| [AUDIT.md](AUDIT.md) | The internal review and its findings |
| [video/README.md](video/README.md) | The demo film, its script and transcript |

## Risks and limits

- **Tracing is slow.** Every probe installs the project's dependencies at that tag, about a minute each on fastify. When the test fails on every recent tag, the origin is reported as unknown rather than guessed.
- **Tests decide everything.** A fix without a test is refused, and a flaky test can mark a line wrongly. A failing test can also mean a deliberate difference: fix #6929's test fails on 5.x because 5.x keeps an error export on purpose until v6, and Tirion said so instead of forcing a change ([AUDIT.md](AUDIT.md), finding 8). Every verdict links to the test output so a person can check it.
- **A fork has no upstream PRs.** On a fork, fixes come from the clone's `(#N)` commit subjects, so labels are not visible.
- **It needs a person.** Sternway opens draft PRs only. Merging stays with the maintainers.

## Credits

Built with Tirion, the main builder: all product code and tests were written by Tirion from the prompts in [prompts/](prompts/). Claude, a helper agent, planned the spec, wrote the prompts and docs, checked each build on Windows and Linux, ran the night and made the demo film. It did not write product code. The film's voice is Microsoft Edge text to speech, and it is rendered with Remotion. No other AI tools were used.

Licensed under Apache-2.0 (see [LICENSE](LICENSE)).
