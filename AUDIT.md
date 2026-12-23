# Internal review

This is the review we did of Sternway before submitting it. It covers what we found while building and running it, and what we did about each finding. It is an internal review, not a third party audit.

Each finding says where it came from: SonarQube, CI, Lighthouse, a test, or running Sternway for real on fastify.

## Trust rules

| Rule | How it was checked | Result |
|---|---|---|
| Writes only to `sternway/sw-<pr>-<line>` | unit tests on the git adapter's push guard; the real night pushed only to those branches | holds |
| Never merges, never marks a PR ready | a test scans all of `src` for merge endpoints, ready-for-review calls and `draft: false` | holds |
| SonarQube adapter only reads | GET on four allowlisted endpoints (changed in finding 9); POST and gate changes refused before a request | holds |
| No proof of exposure, no backport | `unknown` exposure never reaches the Pilot; `NO_TEST_IN_FIX` refuses fixes without a test | holds |
| Diff budget | backports over `maxDiffRatio` or outside allowed paths are refused | holds |
| Tirion gets no secrets | `LocalSandbox({ inheritEnv: false })`; only the named provider key is passed | holds, see finding 4 |

## Findings

### 1. The audit found no fixes on a fork when a GitHub token was set

**Source:** running `sternway audit` on angelraph/fastify.
**What happened:** with `GITHUB_TOKEN` set, the audit asks the GitHub API for PRs merged into the repository. A fork carries none of its upstream's PRs, so it found 0 fixes in 11 seconds and reported "no fix still ships broken". That report was true for what it saw, and wrong for the project.
**What we did:** ran the audit without the token, so fixes come from the clone's `(#N)` commit subjects. It then found 25 fixes and proved 17 still broken. The README and `sternway audit --help` say how fixes are found.
**Still open:** an `upstream` setting in `.sternway.yml`, so the API is asked about the upstream repository.

### 2. Tracing could use the whole night

**Source:** the first hour of the real night.
**What happened:** before bisecting, the Tracer walks back through release tags to find one where the fix's test passes. That walk is not split into night pass batches, and each tag installs fastify's dependencies, about a minute each. With `trace.maxTags` at 40, one fix took about 40 minutes, so 17 fixes would have used the whole night before any backport.
**What we did:** lowered `trace.maxTags` to 8 for the night and restarted it with a `kill -9`, which became the night's first plug test. A fix with no passing tag in 8 tries is reported as `NO_GOOD_TAG`, origin unknown.
**Still open:** batch the tag walk the way the bisect is batched, and cache installs by lockfile.

### 3. The first night attempt was restarted twice in its first three minutes

**Source:** running the night.
**What happened:** the first start warned that Tirion was not admitted as an Omega code worker in that copy of the state. While stopping it, we cleared its run folder before the process had exited, so it went on writing a log with no start line.
**What we did:** admitted Tirion (`sternway admit`, passed), stopped everything, moved both partial attempts out of `runs/` and started the night from a clean night state. The queue and the admission were kept. The committed log starts at the clean start.

### 4. A provider key could have reached Tirion

**Source:** reviewing the server's environment before the night.
**What happened:** the server's `.env` held an `ANTHROPIC_API_KEY`, and the fastify config passed it to Tirion through `wright.passEnv`. With that key present, Tirion's Claude Code provider would bill the API instead of the Claude plan it was set up for.
**What we did:** the night runs with that key unset and `passEnv` empty. Tirion used the Claude plan only.

### 5. The console was too slow for its own Lighthouse gate

**Source:** the Lighthouse job in CI, which blocks the deploy.
**What happened:** the console first shipped as one 342 kB script, and performance scored 0.81. After pages were split it scored 0.85. The live landing page then made it worse: count-up animations re-rendered the whole screen every frame, and the matrix reveal ran on a timer, so total blocking time reached 1.6 s.
**What we did:** three rounds with Tirion (prompts/P17-partb-speed.md): numbers written through refs, the reveal moved to CSS, Morning rendered in two phases, the hero text put in the static HTML, and one font preloaded instead of two. CI now takes the median of three Lighthouse runs, and every category scores 0.95 or more. The deploy passed.

### 6. Two SonarQube issues after the console screens

**Source:** SonarQube Cloud on `96ffe5d`.
**What happened:** S6845, `tabIndex` on two non-interactive elements in `Fix.tsx` and `Timeline.tsx`.
**What we did:** fixed in `6272aa2`. The gate on `main` is back to 0 open issues.

### 7. A missing favicon cost best practices points

**Source:** Lighthouse, run locally with gzip like the CI server.
**What happened:** the browser asked for `/favicon.ico`, got a 404, and logged a console error.
**What we did:** an inline SVG favicon in `console/index.html`.

### 8. A failing test is not always a bug

**Source:** the first backport of the real night, cell `sw-6929-5.x`.
**What happened:** the audit marked fix #6929 as affected on 5.x, because the fix's own test fails there. When the cell reached Tirion, it made an empty commit and explained why: the change had already reached 5.x through #7060, and 5.x keeps one error export on purpose until v6 to avoid a breaking change. The test asserts that the export is gone, so it fails on 5.x for a deliberate reason, not a missing fix.
**What we did:** nothing was merged; the cell's draft PR carries Tirion's explanation for a maintainer to confirm. We count this as a false positive of the audit and say so in the README.
The same happened later on `sw-7250-5.x` (draft PR #9): Tirion found 5.x already validates the boolean router options and carries a superset of the fix's test, and made an empty commit saying so. Both empty PRs passed the Assayer as red to green. The red side was the fix's version of the test on the base; the green side was the line's own copy of the test on the unchanged head.
**Fixed after the night (P30):** the Assayer now runs the fix's version of the test files on the head, and a head with no change ends the cell as `NO_CHANGE` with no push and no PR. The committed night is left as it ran, so #1 and #9 stay open as drafts for a maintainer to close.

### 9. The real night could not reach SonarQube

**Source:** the real night, after the first backport was verified.
**What happened:** two setup gaps showed up only against the real services. First, the push of `sternway/sw-6929-5.x` waited for a git username, because the run clone had no credentials for the fork; we added a credential helper to that clone that reads the token from its `.env`. Second, the Assayer waited on SonarQube and every check ended with HTTP 401 from `api/ce/activity`. The token is valid and reads the gate, issues and analyses, but SonarQube Cloud refuses every `api/ce/*` endpoint for it. On top of that, the fork never got the scan workflow that SPEC section 9 calls for, so no `sternway/*` branch was ever analysed.
**What we did:** Tirion P20 now finds the analysis of a head through `api/project_analyses/search`, matching the branch or PR and the revision. The allowlist went from four endpoints to three, all GET, and `api/ce/*` is now refused. Lint, typecheck and all 786 tests pass on Linux. The cells of that night stopped at "waiting for SonarQube", and the run log says so for each one: no gate was guessed and no PR was opened without one.
**Then:** at 04:22 UTC we added `.github/workflows/sternway-sonar.yml` to the fork (commit 326f1ce) to scan `sternway/*` heads. Its first run checked out all five waiting branches, and SonarQube Cloud refused every scan with HTTP 403: the token reads results but has no permission to run an analysis. We paused the workflow rather than leave it failing every 10 minutes.
**Then, with the maintainer:** a SonarQube Cloud token that can run analyses replaced the old one on the fork, and automatic analysis was turned off for the project. The scans then worked, but SonarQube Cloud refused to serve the results: "Organization is not allowed to access data from non main branches". Branch results need a paid plan; pull request results do not.
**What we did:** Tirion P21 opens the draft PR as soon as a backport is proven red to green and pushed, then reads the gate on that PR (`sonar.gateOn: pull_request`, the default). The PR stays a draft and Sternway still never merges. The fork's workflow now scans open `sternway/*` draft PRs as pull request analyses. Draft PR #1 got a passing gate this way. Then `api/project_analyses/search` turned out to ignore its `pullRequest` parameter, so Tirion P22 reads the analysed commit from `api/project_pull_requests/list` and `api/project_branches/list` instead. The allowlist is four read-only endpoints again: the gate, issues, and those two lists.
**One more gap, and what it cost:** the first PR scans had no test coverage, so the gate failed PRs #2 and #3 on "coverage on new code" (0%). Sternway did what it is built to do: it sent each back to Tirion once with the SonarQube feedback, Tirion could not fix a missing coverage report, and both cells ended as `TIRION_FAILED`. We then added the line's unit tests under c8 to the fork's scan, and the same two PRs pass the gate. We left those two cells ended instead of resetting their state: they are draft PRs with a passing gate, waiting for a person.
**A scan that needed a person:** the workflow on the fork's main was meant to scan new draft PRs every 5 minutes, but GitHub never ran its schedule on the fork. Every PR scan from 04:22 to 07:52 UTC was started by hand with `gh workflow run`, so in that window the gate waited for a person, not for a schedule. Sternway itself did nothing different: it opened each PR and waited for SonarQube. At about 07:55 UTC we added `sternway-sonar-pr.yml` to the fork's 5.x and 4.x lines. It runs on `pull_request`, so a draft PR from a `sternway/*` branch is scanned as soon as it opens, with nobody involved.
**Still open:** nothing for the gate itself. The follow-up run after the night (05:02 to 07:02 UTC, in the same run log) is where the backports of the night got their PRs and gates.

### 10. Links to the fixes pointed at the fork

**Source:** reading the committed morning report the day after the night.
**What happened:** the night runs on the fork `angelraph/fastify`, but the fixes were merged upstream in `fastify/fastify`. Sternway built every fix link from the fork, so links like `angelraph/fastify/pull/6929` were 404s. The morning report also linked its advisories and evidence from the repository root, which GitHub resolves inside the report's own folder.
**What we did:** P29 adds an `upstream` setting, used only to build links (Sternway never calls it or writes to it), and makes report links relative to the report. `sternway report --night` now rebuilds a report and its advisories from the committed log and the saved state, without touching `night.jsonl`. We rebuilt `runs/2026-12-22`, the last run, whose saved state is unchanged since it ended; only links changed. We did not rebuild `runs/2026-12-21`, because rebuilding it from today's state would show results that night did not produce. On 23 Dec we fixed its links by hand instead, and nothing else: fix links now point at `fastify/fastify`, and the morning report's advisory and evidence links resolve from the report's folder. Every changed line in its morning report and advisories is a link, and the night's log, `night.jsonl`, is untouched. The files exactly as the night wrote them are in commit 55adb6d. One upstream PR, #7068, now returns 404 on GitHub, though fastify's own backport #7087 names it, so its links point at the fix's commit, 5c081d4, instead. P31 keeps it that way: `runs/upstream-links.json` names the replacement link, every fix link on the console goes through one helper that reads it, and `test/docs-links.test.ts` fails CI on a broken relative link in the docs or the committed runs, on a Trust page entry that is not a file, and on a fix link that points at the fork.

## Earlier SonarQube and CI findings

The README's table "Built with Tirion, checked by SonarQube" lists every commit where SonarQube or CI caught a problem in Tirion's code, and what changed.

## What a person should still check

- The draft PRs on the fork: Sternway proves red to green and the gate, but a maintainer should still read each diff.
- Verdicts marked `unknown`: they are reported, not acted on, and each links to the output that made it unknown.
- The OSV drafts: they are never published by Sternway.
