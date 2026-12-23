> Early draft, kept for history: P12 wrote the real [README](../README.md) from it. Numbers shown as x and y were placeholders; the measured ones are in [bench/RESULTS.md](../bench/RESULTS.md).

# Sternway

**Every fix you merge today: where the bug came from, which released versions ship it, and the backports to fix them. Ready by morning, with proof.**

When a fix lands on `main`, a team that supports older lines (`5.x`, `4.x`) has three jobs nobody wants:
1. finding which commit introduced the bug and which **released versions** are affected, which advisories need and people usually guess;
2. working out whether each older line has the bug; and
3. backporting it, which bots can only do when the cherry-pick is clean. Conflicted ones wait for a senior maintainer.

Sternway is a night crew of nine [Omega](https://github.com/future-agi/omega) agents that does all three, with proof:

- **Bug origin by automated bisect.** It runs the fix's own test back through history to the exact commit and PR that introduced the bug. Each bisect step is checkpointed, so a crash resumes mid-bisect.
- **Proven advisory.** It turns the origin into affected-version ranges per line and writes a schema-valid **OSV** record, the format used by GitHub Advisories, OSV.dev and `npm audit`.
- **Exposure proof.** It runs the fix's own test on each unfixed line. Red: affected. Green: not affected, with evidence. Can't tell: it says so.
- **Backports written by Tirion.** Conflicts are resolved by [Tirion](https://www.tirioncode.com) running headless as a supervised Omega worker, within a diff budget.
- **Gated by SonarQube on the target branch.** A draft PR opens only when the test goes red→green on that line and the SonarQube Cloud gate for the PR against that line passes. Sternway never merges.
- **Crash-safe.** Each step is checkpointed. Side effects go through a journal. A killed night resumes at the same step, and in the same Tirion session.
- **Honest morning report.** An affected-versions matrix, what went wrong, release-line health, and one decision for you.

> **TraceBench**: on N published fastify security advisories, Sternway reproduced the affected range exactly in **A**, proved a tighter range in **B**, and found **C** where unlisted versions are affected.
> **BackportBench** (20 real fastify backports, replayed): exposure agreement **x/20**, behaviour match with maintainers' hand-made backports **y/15**. [Full results](../bench/RESULTS.md)

## How it works
<!-- architecture diagram from docs/SPEC.md §3 -->
| Agent | Role |
|---|---|
| Harbormaster | finds merged fixes, builds the fix × line queue |
| Tracer | bisects to the commit that introduced the bug, maps it to release ranges |
| Surveyor | proves exposure on each line |
| Pilot | cherry-picks, classifies conflicts |
| Wright | Tirion, the only code writer |
| Assayer | red→green, suite, SonarQube gate |
| Registrar | one draft PR per cell, Omega release gate |
| Herald | writes the proven OSV advisory (never publishes it) |
| Purser | the morning report |

## Run it
```bash
cp .env.example .env            # GitHub + SonarQube tokens, model settings
cp .sternway.example.yml <patient-repo>/.sternway.yml
npm ci
npx sternway admit              # admit Tirion as an Omega code worker (recipe 53)
npx sternway once --pr 7343     # one fix, now
npx sternway night              # the night shift
npx sternway report             # rebuild the morning report
npx sternway bench              # BackportBench
```

## Pull-the-plug
Kill `sternway night` at any moment and start it again. See `runs/<night>/night-shift.log` for the `process.resumed` line.

## Trust policy
Writes only to `sternway/*` branches · never merges · never changes the quality gate · diff ≤ 3× the original · unknown exposure is never acted on · refusal codes are listed in [docs/SPEC.md](SPEC.md#8-trust-policy-enforced-in-code-tested).

## Built with
- **Tirion** (Sonar) wrote this codebase, with Vortex/SonarQube checks during the build. See the commit history and [SonarQube Cloud project](https://sonarcloud.io/summary/overall?id=angelraph_sternway).
- **Omega** (Future AGI): workflows, checkpoints, supervised CLI workers, worker admission, nightly scheduling.
- Helpers (allowed by the rules, listed here): Claude was used for research, the spec and planning documents only, not for writing the code.

License: Apache-2.0
