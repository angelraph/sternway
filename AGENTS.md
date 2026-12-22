# Working on Sternway as a coding agent

This file is for any AI coding agent that opens this repository: Tirion, Claude Code or another one. People are welcome to read it too.

## Who writes what

Tirion writes all product code and tests in `src/`, `test/`, `console/` and `scripts/`. Every build prompt it was given is in [prompts/](prompts/), in order. Claude planned the work, wrote the prompts and the docs, checked each build on Windows and Linux, and made the demo film. If you add a feature, add its prompt to `prompts/` as well, so the history stays readable.

## Before you change anything

1. Read [docs/SPEC.md](docs/SPEC.md) for the design, and [docs/TRUST.md](docs/TRUST.md) for the rules that keep Sternway safe to leave running.
2. Never weaken a trust rule to make a test pass. Each rule has a test that proves it:
   - Sternway writes only to `sternway/sw-<pr>-<line>` branches.
   - It never merges, and never marks a PR ready for review.
   - The SonarQube adapter only reads, from four allowlisted endpoints.
   - No proof of exposure, no backport.
   - Backports stay inside the diff budget.
3. Do not `git commit` or `git push` from a build session. A person reviews the diff first.

## Checks that must pass

```sh
npm ci --ignore-scripts
npm run lint
npm run typecheck
GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 npm test
```

CI runs on Linux with no global git identity, so run the suite that way before you call a change done. The SonarQube Cloud gate on `main` has to stay green with no open issues.

## Rules SonarQube has caught here before

- S4036: never start a binary by its bare name through PATH. Use the absolute path, as the adapters do.
- S2871: always pass a compare function to `sort`.
- S5852: no regular expressions with ambiguous repetition that could backtrack.
- No duplicated blocks, and no nested template literals.

## TypeScript

Tests start child processes that run `src` through Node's type stripping, so only erasable syntax works: no `enum`, no parameter properties, no namespaces. Lint enforces this.

## Writing style

Sternway's reports, PR bodies, docs and screens are read by maintainers at the start of their day. Write plain, short sentences. No em dashes, no `---` separators, no marketing words. Say what happened, what was proven, and what still needs a person.

## Where things live

| Path | What it is |
|---|---|
| `src/crew/` | the nine agents, one file each |
| `src/workflow/` | the Omega workflows: tracing a fix, the backport cell, the night loop |
| `src/durability/` | checkpoints, the intent and done journal, the run log |
| `src/adapters/` | git, GitHub, SonarQube Cloud and Tirion |
| `src/policy/` | the trust rules |
| `src/advisory/`, `src/report/` | OSV advisories and the morning report |
| `src/bench/` | BackportBench and TraceBench |
| `src/audit/` | `sternway audit`: which merged fixes still ship broken on each line, with no model calls |
| `src/verify/` | `sternway verify`: checks offline that a committed night happened as claimed |
| `console/` | the Night Console, a static site built from `runs/` |
| `runs/` | committed nights: the run log, the morning report, evidence, advisories |
