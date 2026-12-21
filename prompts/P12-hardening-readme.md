Build this now. Harden the repo against the trust policy, clean up, and write the real README. Read docs/SPEC.md (all of it, section 8 closely), docs/ACCEPTANCE.md, docs/README_DRAFT.md, docs/DEMO.md and docs/BENCH.md first. Do not change the SonarQube quality gate or any Sonar setting, and do not exclude files from analysis.

Never run `git commit`, `git push`, `git reset` or `git checkout` of another branch in this repository itself. Every git experiment goes in a temp folder.

## 1. Clean-up
- Delete a.txt at the repo root. It came from an ad-hoc git experiment that committed into this repository, not from the product. Search the repo for any other file that does not belong to Sternway (stray outputs, scratch files, .tmp folders) and list them in your final message; delete only ones that are clearly not product, test or docs.
- Add a test (test/repo-hygiene.test.ts) that fails if the repo root holds files outside an allowlist of the expected top-level entries, so this cannot happen silently again.

## 2. Trust-policy review (SPEC section 8)
For each rule, find the code that enforces it and the test that proves it; add the test where one is missing. Rules: writes only to sternway/sw-* (and the bench's local branches); a push to main, a release line or any non-sternway branch throws; never merges (no merge call anywhere in src: add a test that scans src for merge endpoints and `draft: false`); never marks a PR ready; Sonar adapter is read-only (allowlist test: qualitygates create/update/select and any POST are refused); diff budget; unknown exposure never acted on; NO_TEST_IN_FIX; Tirion child gets inheritEnv false and only the named provider key; Omega packages only from @future-agi (test that package.json and package-lock.json contain no "@omega/" package). Write docs/TRUST.md: one table, rule → where enforced (file:function) → test (file:test name). Plain wording.

## 3. Command surface
- `sternway --help` and `sternway <command> --help` print real usage for night, once, report, bench (pick, pick-advisories, trace), admit. Exit codes documented in the help. Unknown command → usage and exit 2.
- `npm run build` then `node dist/cli.js --help` works on Windows and Linux (add a test that builds nothing but checks the bin entry and shebang are right, and one that runs the CLI's help through the compiled-free entry point the tests already use).

## 4. README.md (replace the current one)
Write it from docs/README_DRAFT.md, but every command must be real and every number must come from the repo. Structure:
- What Sternway does in three sentences (the problem: which older release lines really have a bug; the answer: proof by execution, Tirion backports, SonarQube decides what reaches a human, nothing is ever merged by Sternway).
- How a night works: the nine crew members in one table (role, model or none, what it hands on), and a small text diagram from SPEC section 3.
- What it produces: exposure matrix, draft PRs with evidence, OSV advisory drafts, morning report. Link docs/MORNING_REPORT_TEMPLATE.md.
- Trust: link docs/TRUST.md and summarise the five most important rules.
- Built with Tirion, checked by SonarQube: a short list of the commits where SonarQube or CI caught a problem in Tirion's code and Tirion fixed it. Use `git log` to find them (the fix(...) commits and their causes: S4036, S5852, S2871, S3516, the Linux bisect and type-stripping failures). Link each commit by short SHA as a GitHub URL (https://github.com/angelraph/sternway/commit/<sha>).
- Omega usage: which Omega APIs are used and where (defineWorkflow + AgentWorkflowRunner in backport-cell, SubagentSupervisor + FileSubagentSessionStore in the Wright, code-worker-admit, delegated-work review/merge/rest + patch-release-gate in the Registrar, the scheduler due-state in the night loop, tool-less agents in Pilot and Purser). File links.
- BackportBench and TraceBench: what they measure and how to run them. If bench/RESULTS.md does not exist yet, say exactly that results are published after the first real run and link docs/BENCH.md; do NOT write any number that is not in the repo.
- Running it: prerequisites (Node 22, git, Tirion, an Omega-supported provider key, a GitHub token with repo scope on the patient fork, the patient repo's .sternway.yml), env vars from .env.example, then the real commands. Link docs/VPS_RUNBOOK.md for the 6-hour run.
- Durability: checkpoints, the journal, the plug test (and the test file that proves it).
- Development: lint, typecheck, test, coverage.
- Credits: built with Tirion (the main builder; every commit in this repo was written by Tirion from the prompts in prompts/ and docs/TIRION_PROMPTS.md); Claude helped plan the spec and prompts, review and run checks, and did not write product code. Apache-2.0.
Plain, direct wording. No emoji, no hype words ("revolutionary", "seamless", "powerful", "cutting-edge"), no badges wall (at most: CI status and SonarQube quality gate badges).

## 5. Open issues
Check SonarQube for open issues on main (public API, no token: https://sonarcloud.io/api/issues/search?componentKeys=angelraph_sternway&branch=main&resolved=false). Fix any you find.

Finish by running npm.cmd run lint, npm.cmd run typecheck and npm.cmd test on Windows (git tests outside the sandbox). If your sandbox refuses WSL, say so; I run the Linux suite. Run long commands in the foreground with enough timeout. Do not commit; I review and commit.

Plan first, then build. Keep SonarQube checks passing, including in tests: no binaries resolved through PATH by bare name (S4036), no .sort() without a compare function (S2871), no regexes with ambiguous repetition (S5852), no duplicated blocks, no nested template literals, no functions that always return the same value (S3516), cognitive complexity under 15. Only erasable TypeScript. Explicit timeouts on git- or child-process-backed suites. Do not install anything.
