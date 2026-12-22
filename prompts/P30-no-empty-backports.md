P30: an unchanged line can never pass as a backport.

The real night registered 10 draft PRs on `angelraph/fastify`. Two of them, #1 (`sw-6929-5.x`) and #9 (`sw-7250-5.x`), change nothing: Tirion made an empty commit and explained in its message that the line already handles the bug. Both still passed the Assayer as `red_to_green` (`runs/2026-12-21/evidence/sw-7250-5.x/verify.json`). The red side came from expose, which ran the fix's version of `test/router-options.test.js`. The green side ran the line's own copy of that file at the head, because the empty commit did not bring the fix's test. So "red to green" passed on a line with no change. AUDIT.md finding 8 lists this as still open.

Fix it in `src/`:
1. The Assayer's verify runs the same test files expose ran, at the fix's version (from `fixMergeSha`), on top of the cell's head, the way expose puts them on the base. Green means the fix's own test passes with the backport. Record in `verify.json` which version of each test file ran.
2. Before the push, compare the head's tree with the base's tree. When they are equal, the cell ends `NO_CHANGE` (needs a person) with no push and no PR, and the evidence keeps Tirion's commit message as its explanation. The morning report and the console give `NO_CHANGE` the sentence "Tirion found the line already handles this and made no change; a person should confirm." Add `NO_CHANGE` to the refusal codes everywhere they are listed (the docs, the morning page's map from P28, the verify tool if it lists codes).
3. Add a row to `docs/TRUST.md` under "No proof of exposure, no backport": an empty change is never pushed. Add a test that proves it.

Fix the console in `console/`:
4. The fix page (`#/fix/<pr>`) shows "No line evidence recorded" for #6929, though the committed runs have its evidence. It reads only the newest run that has the fix. Use each cell's current state from P27 (newest run that has the cell, falling back to older ones) and list every evidence file of the fix across the committed runs and the audit, with links.
5. Nothing on the console is merged, so call a registered draft PR what it is. In the matrix, the legend and the proof line, "Backported" becomes "Draft PR" and "backports drafted" becomes "draft PRs opened". Keep the glyph.

Do not change anything under `runs/`. The committed night is what it is; AUDIT.md explains #1 and #9.

Tests: verify of an empty head ends `NO_CHANGE` and pushes nothing; verify runs the fix's version of the test file; the fix page lists evidence from an older run; the new labels. In `console/src/pages.test.tsx`, the Changelog test expects P30 as the newest build prompt.

Run `npm run lint`, `npm run typecheck`, `npm run console:build` (against the real `runs/`, under the landing budget) and `GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 npx vitest run`. Do not git commit or push.
