# Acceptance checklist

Tick these off as you go. Each section maps to a scoring row, so you can see what every box buys.

## Qualify (stage 1: miss any one of these and you are not judged)
- [ ] Repo `sternway` is public, created on or after 17 Dec 12:01 AM IST, with an Apache-2.0 LICENSE and README, and no secrets (run `git log -p | grep -iE "ghp_|sqp_|sk-"` → empty).
- [ ] SonarQube Cloud project created during the window; **event quality gate unchanged**; status **Passed on `main`**.
- [ ] Built with Tirion: commit history follows P1…P12, and Claude is listed in the README as a planning helper only.
- [ ] Agents run on Omega (`@future-agi/*` packages only; `grep -r "\"@omega/" package.json` → empty).
- [ ] `runs/<night>/night-shift.log`: first and last timestamps ≥ 6h apart, no manual entries, heartbeats in between.
- [ ] Plug test recorded: kill mid-step → restart → resumes from that step.
- [ ] Demo ≤ 3:00, showing Tirion + agents + plug test. Feedback form filled in.

## Sonar row (25)
- [ ] Vortex connected during the build (visible in the recording).
- [ ] At least 3 commits where SonarQube issues raised on Tirion's code are fixed by Tirion (link them in the README).
- [ ] New-code coverage ≥ 80%, duplication ≤ 3%, 0 new bugs or vulnerabilities.
- [ ] Real code size: ≥ 2 to 3k lines of TypeScript plus tests (not a nearly empty repo).

## Omega row (25)
- [ ] Nine agents with distinct roles and explicit handoffs, visible as `agent` fields in `night.jsonl`.
- [ ] `defineWorkflow` + `AgentWorkflowRunner` with a file checkpoint store (recipe 39).
- [ ] `SubagentSupervisor` + `FileSubagentSessionStore` for Tirion (recipe 52).
- [ ] `code-worker-admit` kit passed; `patch-release-gate --check` used before a PR is marked ready (recipe 53).
- [ ] Nightly scheduling pattern (recipe 41).
- [ ] Plug-test assertion: finished steps are not repeated and there is 1 PR per cell (automated test + recorded run).

## Working-together row (20, also the tie-break)
- [ ] Every code change in the patient repo is written by Tirion (commit trailer `Sternway-Cell`).
- [ ] Nothing leaves draft until the SonarQube gate for the **target line** passes.
- [ ] At least one recorded case where Sonar ERROR → feedback to Tirion → retry → OK.

## Trust row (20)
- [ ] Branch guard test: a push to `main` or `5.x` throws.
- [ ] Refusal codes appear in a real night (at least one `NOT_AFFECTED` and one refusal).
- [ ] Diff budget enforced (test).
- [ ] BackportBench results published, including failures.

## Demo (10)
- [ ] Follows `DEMO.md`; the plug test is the longest segment; the morning report is readable on screen for ≥ 10 s.

## The edge nobody else has
- [ ] Tracer finds the origin commit on the fixture repo (test) and on at least 3 real fastify fixes.
- [ ] Plug test during a bisect: the restart replays the bisect log and does not re-run recorded probes (test + recording).
- [ ] Every OSV record validates against the official schema; unknown or unconfirmed ranges are labelled, never guessed.
- [ ] TraceBench run against published fastify advisories; results in `bench/RESULTS.md`, including misses.

## Bonus
- [ ] Morning report posted as an issue comment, includes "What went wrong".
- [ ] Omega starred before 23 Dec 11:59 PM IST; social post published (Keychron prize).
