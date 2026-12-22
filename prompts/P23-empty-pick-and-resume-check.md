P23: an empty cherry-pick ends the cell, and the resume check looks only at cells in flight.

Two things the real night of 21 to 22 Dec showed, in `runs/2026-12-21/night.jsonl`.

1. Cell `sw-6965-5.x` reached the Pilot on every pass, from 02:22 to 05:42, and each time the pick threw: `git cherry-pick -x 4176096...` stopped with "The previous cherry-pick is now empty", because the fix's change is already on 5.x. The cell logged `cell.error` and was tried again next pass, eleven times.

   Change `src/adapters/git.ts` and `src/crew/pilot.ts`: when the cherry-pick stops because the result is empty, abort it (`git cherry-pick --abort`) so the worktree is clean, and return a pick result that says so. The Pilot then refuses the cell with a new refusal code `PICK_EMPTY` and the detail "the fix's change is already on <line>, but its test fails there; needs a person". The cell ends (status `needs_human`), so later passes do not retry it, and the morning report lists it under what needs a person. Add the code wherever refusal codes are listed (types, the report's wording, docs/SPEC.md).

   Tests: an empty pick on a fixture repo ends the cell with `PICK_EMPTY`, leaves no cherry-pick in progress and is not retried on the next pass; a normal conflict still goes to the Wright.

2. `sternway verify` check 3 ("Crash -> resume") failed on that log: "kill before 02:44:22: sw-6965-5.x started pick again without process.resumed". That cell was not in flight at the kill. Its last event before the kill was `cell.error`, from a pass that had already finished with it. The check must only demand `process.resumed` for a cell that was in flight when the process died: its last event before the kill is a `step.start` (or a step event inside a step) with no later `step.done`, `cell.error` or cell end. A cell whose last run ended (`step.done` with `next: "end"`, `cell.error`, or a refusal) and that starts again in a later pass is a new attempt, not a resume. Keep every other part of the check: same step, same cell, same Tirion session, nothing finished re-run.

   Change `src/verify/verify.ts`. Tests in `test/verify/verify.test.ts`: the case above passes; a cell killed in the middle of a step that starts again without `process.resumed` still fails; a cell killed mid-step that resumes from the same step passes; a finished step that runs again after a resume still fails.

In `console/src/pages.test.tsx`, the Changelog test expects P23 as the newest build prompt.

Run `npm run lint`, `npm run typecheck` and `GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 npx vitest run`. Do not git commit or push.
