P28: the morning page reads like the morning report.

The live morning page (`#/morning`, `console/src/Morning.tsx`) for the real night `runs/2026-12-21` has four problems. Fix them without changing the night page, the landing page or `src/report/`.

1. The header says "● Resumed 8". It counts every `process.resumed` event, but the night was restarted 5 times (process-level resumes, with no cell) and 3 steps were resumed in flight (resumes with a cell). Write "5 restarts, 3 steps resumed" (each part only when it is above zero, with correct singulars). These are the same counts `sternway verify` check 3 reports.

2. The figure "Lines affected 2" counts release lines, which reads like a cell count. Rename it "Cells affected" and count the fix x line cells that were proven affected. Keep "Fixes checked", "Draft PRs" and "Needs you".

3. "What went wrong" lists about 80 raw rows like "step done / no good tag" and "cell error / sw-6965-5.x", with an event name as the text. Replace it with a short grouped list, one row per kind, in plain sentences, each with the times or cells it covers, newest first inside a kind:
   - restarts: "Restarted 5 times (kill -9 or deploy); each resumed from its checkpoint." with the times;
   - the trace: "16 fixes had no release tag where the test passes (NO_GOOD_TAG), so their origin is unknown." with the count from the log, and the TEST_NOT_RED_AT_PARENT ones the same way;
   - refusals by code: one row per code (FEATURE_ABSENT, PICK_EMPTY, TIRION_FAILED, GATE_FAILED_TWICE and any other), "Refused 3 cells: FEATURE_ABSENT, the line does not have the code the fix changes." with the cells as links to their fix pages;
   - cell errors: one row per cell, "sw-6965-5.x failed 10 times before it was refused" (counts from the log);
   - late passes: one row, "7 passes started late, the latest by 134 min.".
   For the real night: 16 NO_GOOD_TAG, 1 TEST_NOT_RED_AT_PARENT, sw-6965-5.x failed 10 times, 7 late passes, the latest 134 min.
   A short sentence for each refusal code lives in one map, so the morning page and the night page say the same thing. No row may show a raw event name.

4. "One decision for you" says "Review the unresolved change for #6929 on 4.x", but that cell was refused FEATURE_ABSENT: there is no change to review. Pick the decision this way: the oldest registered draft PR waiting for review ("Review draft PR #1: #6929 on 5.x." with links to the PR and the evidence); if there is none, the first refused cell, with its code's sentence ("#6929 on 4.x was refused: the line does not have the code the fix changes. Inspect the evidence."). Never say "unresolved change".

Tests in `console/src/Morning.test.tsx`: the header counts for a log with process and cell resumes; "Cells affected"; the grouped rows with no raw event names, using a log built from real event shapes; the decision for a run with a draft PR and for a run with only refusals. Build against the real `runs/` folder (change nothing in it) and stay under the landing budget. In `console/src/pages.test.tsx`, the Changelog test expects P28 as the newest build prompt.

Run `npm run lint`, `npm run typecheck`, `npm run console:build` and `GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 npx vitest run`. Do not git commit or push.
