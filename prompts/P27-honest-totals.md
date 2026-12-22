P27: every number on the console is counted once, and every event reads as a sentence.

The live landing page, built from `runs/2026-12-21` (the 6 hour night) and `runs/2026-12-22` (a 1 hour run that finished cells the night left waiting), shows numbers that disagree:
- the banner says "17 fixes traced, 20 lines proven" and the proof line says "29 lines proven";
- the proof line says "10 backports drafted", but the matrix under it shows 3 backported cells and 4 still "Affected";
- "10 hours unattended" adds the two runs; the night itself ran 9 h 2 m, which is what `sternway verify` measures.

`totals` in `console/src/LandingMore.tsx` adds up every run's cells, so a cell that appears in both runs is counted twice. The matrix shows only the featured night, so the 7 draft PRs the short run registered do not appear.

Change it:
1. One function gives each cell's current state: its state in the newest committed run that has the cell (fix and line), falling back to older runs. Use it for the landing matrix, the banner, the proof line and the Lines page. The night page and the morning page still show their own night only, as now.
2. Under the landing matrix, one quiet line names the runs it comes from, for example "As of 2026-12-22 08:58 UTC: the night of 2026-12-21 and a 1 h run on 2026-12-22.", with links to both night pages.
3. The proof line counts each cell once from those current states: lines proven, backports drafted (cells with a draft PR that is registered), SonarQube gates passed (cells whose gate is OK). "Hours unattended" is the featured full night's own length, first to last event, as `sternway verify` measures it (9 h for this night), not a sum. The banner's "lines proven" is the same number as the proof line's.
4. `line.health` reads "passed" only for status OK, "failed" only for ERROR, and otherwise "SonarQube had no result for 5.x" (with the line). The Lines page shows the same three cases. The real log has status "unknown" for both lines because the free plan has no branch data; it must not say failed.
5. Every event on a timeline reads as a plain sentence. Today `purser.model`, `purser.written` and `purser.comment` show as "Purser model.", "Purser written." and "Purser comment.". Write: "Wrote the morning report." for purser.written; for purser.model, "Summarized the night with the model." when result is ok, and "Used the plain summary: the model did not answer in time." for a fallback; for purser.comment, "Posted the morning report on the issue." when posted, and "Did not post the report: no issue is set." when skipped. Check every event name the real logs contain, and give each one that the timeline shows a sentence. No timeline line may be an event name turned into words.

Tests: with two runs that share cells, each cell is counted once and takes the newest run's state; hours are the featured night's own length; the banner and proof line agree; `line.health` with status unknown never says failed; every event in `runs/2026-12-21/night.jsonl` and `runs/2026-12-22/night.jsonl` renders as a sentence that is not its name. Run `npm run console:build` against the real `runs/` folder (change nothing in it) and stay under the landing budget. In `console/src/pages.test.tsx`, the Changelog test expects P27 as the newest build prompt.

Run `npm run lint`, `npm run typecheck`, `npm run console:build` and `GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 npx vitest run`. Do not git commit or push.
