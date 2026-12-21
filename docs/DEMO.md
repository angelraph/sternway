# Demo script (≤ 3:00)

Record at 1080p, with large terminal font. Rehearse once with a stopwatch.

| Time | On screen | Say (roughly) |
|---|---|---|
| 0:00 to 0:15 | The morning report's exposure matrix | "When a fix lands, nobody really knows which older release lines have the bug, and backport bots give up on conflicts. Sternway works that out overnight, with proof." |
| 0:15 to 0:45 | Tirion building a module (e.g. P7 Assayer) with the Vortex/SonarQube findings appearing and getting fixed; then the SonarQube Cloud page: gate **Passed** on `main` | "Tirion wrote all of Sternway. SonarQube checked it as it went." |
| 0:45 to 1:20 | `sternway night` running: Tracer bisecting ("probe 6/~11 → bad") → origin found ("introduced by #6911 in v5.1.0") → Surveyor ("5.x: RED, affected · 4.x: GREEN, not affected") → Pilot ("conflict: semantic") → Wright (Tirion running headless) | "Nine Omega agents. It finds where the bug was born, proves who's affected, and only Tirion writes code." |
| **1:20 to 2:20** | **Pull the plug, twice:** (1) kill during the **bisect**, restart, and the log shows `bisect replayed 6 probes, continuing at 7`. (2) kill during `resolve`, restart: `process.resumed fromStep=resolve`, "Tirion session resumed", earlier steps not re-run. Then the GitHub PR list: **one** draft PR for that cell. | "Killed mid-job, twice. It picks up the same bisect probe, the same step and the same Tirion session, and never opens a second PR." |
| 2:20 to 2:40 | Assayer: red→green, SonarQube gate for the PR **against 5.x**: OK. The draft PR body with the evidence. | "Nothing leaves draft until SonarQube passes it on the branch it targets." |
| 2:40 to 3:00 | `head -3` and `tail -3` of the 6-hour `night-shift.log`; the TraceBench line vs published advisories; BackportBench table; the morning report, held for ~10 s | "Six hours unattended. Here's what it got right, what went wrong, and the one thing it needs from me." |

Don't: add music over the narration, speed through the plug test, or show anything staged. The rules disqualify staged demos.
