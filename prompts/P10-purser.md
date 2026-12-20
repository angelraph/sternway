Build this now. Implement the Purser and the morning report: src/report/matrix.ts, src/report/morning-report.ts and src/crew/purser.ts (all stubs today), and run the Purser at the end of every night. Read docs/SPEC.md sections 4 (Purser row), 6 (log events, Cell) and 9 (morning comment), and docs/MORNING_REPORT_TEMPLATE.md (render to exactly that structure). Reuse what exists; do not duplicate it: run log reader/writer, checkpoint, config, the github adapter's idempotent postComment, the sonarcloud adapter (read-only), the git adapter, the Herald's advisory paths, and the Pilot's Omega agent with tools: [] and its missing-key detection (describeModelRoute).

## Facts (src/report/matrix.ts + a facts builder)
- Build every fact ONLY from runs/<night>/night.jsonl, the cell checkpoints in state/cells, the Herald's runs/<night>/advisories, and the line-health records described below. No other source, no model.
- Facts: counts (fixes checked, lines, cells affected / backported / refused / not affected / unknown / waiting), the exposure matrix (fix rows in PR order × line columns in config order; symbols ✅ not affected, 🔴→🟢 backported, ⛔ refused, ❓ unknown, ⏳ still waiting; each cell links to its draft PR, or to its evidence file when there is no PR), bug origins with ranges and the OSV path, incidents (process.resumed with the step and the cell, retries with the Sonar reason, refusals with their code and detail, cell.error, pass.late, night.end reason), the Sonar gate per line, how many fixes each line is behind main (fixes in the night's queue that are affected on that line and not yet backported), open draft PRs per line, total Tirion cost (sum of the Wright costs recorded), and the BackportBench score if runs/<night>/bench.json or bench/results.json exists (else "not run tonight").
- Line health: at the end of the night, before the report, read the gate of each line branch with the sonarcloud adapter and log a line.health event per line into night.jsonl (status, or "unknown" with the reason when Sonar is unreachable). The report reads these events like every other fact.
- Times in the report are shown in Asia/Kolkata (HH:MM).

## Report (src/report/morning-report.ts)
- A pure renderer from facts + two model strings to Markdown in the template's structure. Every number, symbol, link and time is put in by code.
- Empty sections say so plainly ("Nothing went wrong tonight.", "No fixes merged since the last night." and a heartbeat count).

## Purser (src/crew/purser.ts)
- An Omega agent with tools: [] writes only the two-sentence opening and the one-line "One decision for you", given the facts as JSON. Instructions: plain, factual, no hype, no emoji, at most 2 sentences / 1 sentence.
- Guard: every number in the model's text must appear in the facts, and the text must stay within the length limits; otherwise throw that text away and use a deterministic sentence built from the facts. Same fallback when no provider key is set, when the model call fails, or after config.pilot.classifierTimeoutSec. Log purser.model with "used" / "fallback" and the reason. The report states nothing different either way.
- Write runs/<night>/morning-report.md (atomic). Then, when config has report.issueNumber (add it, optional), post the report as one comment on that issue with postComment keyed by the night id, so a rerun of the Purser for the same night never posts a second comment. Without issueNumber, only write the file and log purser.comment skipped.
- Wire it in: the night loop runs line health then the Purser once after night.end (also for a night that ended as expired on resume). Add `sternway report [--night YYYY-MM-DD]` to rebuild the report for a night on demand (same idempotency).

## Tests (vitest, no network)
- A fixture night.jsonl plus cell checkpoints containing a crash and resume during resolve, a Sonar retry, a refusal (FEATURE_ABSENT), a not_affected cell, an unknown one and one still waiting: snapshot of the rendered report with the fallback sentences, and with a fake model.
- Model guard: a sentence with an invented number falls back; an over-long one falls back; missing key falls back; a good one is used.
- Comment idempotency: running the Purser twice for one night posts once. No issueNumber → no post.
- Line health: Sonar OK / ERROR / unreachable shown correctly.
- Empty night: heartbeats only.
- Night integration: the Purser runs once after night.end, using the existing night fakes.

Finish by running npm.cmd run lint, npm.cmd run typecheck and npm.cmd test on Windows (git tests outside the sandbox). If your sandbox refuses WSL, say so; I run the Linux suite. Run long commands in the foreground with enough timeout. Create no helper files in the repo outside what you ship. Do not commit; I review and commit.

Plan first, then build. Keep SonarQube checks passing, including in test fixtures: no binaries resolved through PATH by bare name (S4036), no .sort() without a compare function (S2871), no regexes with ambiguous repetition (S5852; be careful with the number-extraction regex in the guard), no duplicated blocks, no nested template literals, no functions that always return the same value (S3516), cognitive complexity under 15 per function. Only erasable TypeScript (no parameter properties or enums). ≥80% coverage on new code. Do not install anything.
