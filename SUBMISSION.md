# Night Shift submission

Sternway, for the [Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift) by WeMakeDevs, Sonar and Future AGI.

| | |
|---|---|
| Repository | https://github.com/angelraph/sternway |
| SonarQube Cloud | https://sonarcloud.io/summary/overall?id=angelraph_sternway |
| Night Console | https://angelraph.github.io/sternway/ |
| The 6 hour run log | [runs/2026-12-21/](runs/2026-12-21/) |
| Morning report | [runs/2026-12-21/morning-report.md](runs/2026-12-21/morning-report.md) |
| Backport debt audit | [runs/audit-2026-12-21/audit.md](runs/audit-2026-12-21/audit.md) |
| Demo film | [video/README.md](video/README.md) |

## The chore

If you maintain a library with more than one release line, every merged fix leaves you with homework. Which older lines have this bug? Which published versions ship it? Who introduced it? Backport bots help when the cherry-pick is clean, and give up the moment it isn't, so the hard ones wait for whoever knows the code best.

Sternway does that homework overnight. For each fix it runs the fix's own test back through history to find where the bug came from, then on every supported line to prove which ones are affected. For the lines that need it, it cherry-picks the fix. When there is a conflict, Tirion resolves it inside a diff budget. Nothing gets out until the test goes red to green on that line and SonarQube's gate passes for that PR against that line. Then it opens a draft PR. It never merges. In the morning there is a report: the matrix of fixes against lines, the PRs waiting, OSV advisory drafts and a plain list of what went wrong.

## How the agents work

Nine agents on Omega, each with one job: Harbormaster queues fixes, Tracer bisects to the origin, Surveyor proves exposure per line, Pilot cherry-picks and sorts conflicts, Wright hands conflicts to Tirion, Assayer proves the backport and reads the SonarQube gate, Registrar opens one draft PR per cell, Herald writes the OSV draft, and Purser writes the morning report.

Each backport is an Omega workflow with file checkpoints, so a killed process picks up at the same step. Tirion runs under Omega's subagent supervisor with no inherited secrets, admitted as a code worker. The night loop uses Omega's durable scheduler.

## Tirion and SonarQube

Tirion wrote all of Sternway from the build prompts in [prompts/](prompts/). SonarQube Cloud checked every push, and when it flagged something, Tirion fixed it; the README lists each of those commits. Inside Sternway, Tirion is the only part allowed to write a backport, and SonarQube decides whether that backport ever reaches a person.

## What it found on fastify

The audit looked at 25 fastify fixes since June 2025 against 5.x and 4.x. **17 of them still ship broken** on at least one older line, proven by their own tests: 24 fix and line pairs. 10 pairs were already backported, 4 are not affected, and 12 could not be proven either way and are not counted. Two full runs gave the same result.

Then Sternway ran a 6 hour night on fastify on a small VPS: 22:51 to 04:51 UTC on 21 to 22 Dec ([runs/2026-12-21](runs/2026-12-21/)). It was not left fully alone. A person restarted it three times: at 23:35 UTC (a `kill -9` that also lowered `trace.maxTags`), at 02:04 UTC (a `kill -9` during the Assayer's verify step) and at 02:44 UTC (to deploy a fix). From 04:22 UTC a person also started the fork's SonarQube scans by hand. Each restart resumed from its checkpoint, and every intervention is listed in [AUDIT.md](AUDIT.md). It traced 17 fixes and worked 24 fix and line cells. A follow-up in the same log, and a 1 hour run after it ([runs/2026-12-22](runs/2026-12-22/)), let it finish the cells that were waiting for SonarQube.

The result: **10 draft PRs** on [angelraph/fastify](https://github.com/angelraph/fastify/pulls), each with a passing SonarQube Cloud gate, none merged. 8 of them carry a backport. The other 2, #1 and #9, are empty: Tirion found that the line already handles the bug and wrote why in the commit, for a maintainer to confirm. They still passed the Assayer, which is a bug we found in the morning and fixed: its check ran the line's own copy of the test instead of the fix's version, and an empty change is now refused as `NO_CHANGE` instead of opening a PR. For the other 14 cells it says why and stops: 4 found the change already on the line, 3 lines do not have the code the fix touches, 6 times Tirion did not produce a backport, and once the fix's tests still failed after a retry. Two more draft PRs, #2 and #3, come from cells that ended before their gate went green, so they are not counted ([AUDIT.md](AUDIT.md), finding 9).

Not everything was automatic, and [AUDIT.md](AUDIT.md) says where. The SonarQube scan workflow we first put on the fork was meant to run on a schedule, and GitHub never ran it, so from 04:22 to 07:52 UTC the PR scans were started by hand. Since 07:55 UTC a `pull_request` workflow on each line scans every new draft PR by itself.

## Pull the plug

We killed the night with `kill -9` twice on purpose. At 23:35 UTC the Tracer was mid-probe (that restart also lowered `trace.maxTags` from 40 to 8; [AUDIT.md](AUDIT.md) says why). At 02:04 UTC the Assayer was verifying `sw-6929-5.x`. Each time the night started again, picked up the same step of the same cell with the same Tirion session, and ran nothing twice. Three more `kill -9` restarts deployed fixes we built from what the night showed us (P20, P22 and P23), and they resumed the same way. `sternway verify runs/2026-12-21` checks all five offline and passes 6 of 6.

## Check it yourself

```sh
npx github:angelraph/sternway verify runs/2026-12-21
```

Six checks, from committed files only: duration, unattended, resume, idempotence, gates and integrity.

## Honest limits

The internal review, [AUDIT.md](AUDIT.md), lists what went wrong while building and running Sternway, and what we did about each. The short version: tracing is slow, because each probe installs the project's dependencies, and a fork's fixes come from commit subjects rather than the GitHub API.
