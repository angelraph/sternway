Implement the night loop: src/workflow/night.ts (a stub today) and the CLI commands `sternway night` and `sternway once`. Read docs/SPEC.md sections 2 to 6 (the scheduler box, the log events, the `<night>` id rule in Asia/Kolkata), section 7 (schedule config) and the Omega scheduler pattern (cookbook / recipe 41: look in node_modules/@future-agi/omega-core for its scheduler or schedule helpers and their .d.ts; use the real Omega API if one fits, otherwise a thin loop with one comment saying why). Reuse what exists; do not duplicate it: Harbormaster scan, the trace-fix workflow (src/workflow/trace-fix.ts), the backport-cell workflow (src/workflow/backport-cell.ts), checkpoint, journal, run log, config, admission check.

## A night
- A night has an id (the Asia/Kolkata date the night began; before 12:00 IST belongs to the previous evening). It runs a pass every config.schedule.passEveryMin minutes until nightHours have passed since night.start, then logs night.end and exits 0.
- Night state lives in state/night.json (atomic write): night id, startedAt, pass number, last pass result. On start, if state shows an unfinished night (not past its end), log process.resumed with the night id and pass, and continue that night instead of starting a new one. A finished night → start a new one.
- Each pass, in order, logging pass.started and pass.finished with counts:
  1. Harbormaster scan (new fixes → new cells and trace jobs; existing ids are not duplicated).
  2. Advance unfinished trace-fix workflows: one bisect batch per fix per pass.
  3. Herald for finished traces: call a herald hook that is a no-op returning "skipped" today (P9b fills it). Do not build the Herald now.
  4. Advance open cells in a stable order (fix PR number, then line order from config): one backport-cell run per cell per pass, at most config.schedule.maxCellsPerPass cells (add it, default 6). Cells in a terminal status are not touched. A cell that returns waiting stays open.
  5. A pass that advanced nothing logs pass.heartbeat.
- One cell's error is caught, logged as cell.error with the message, and does not stop the pass or the night. A failed pass logs pass.error and the night continues at the next pass.
- A single-instance lock (state/night.lock with the pid; a stale lock from a dead pid is taken over and logged) so two `sternway night` processes never run at once.
- SIGTERM / SIGINT: stop scheduling, let the current step finish writing its checkpoint, log process.stopping with the signal, release the lock, exit 0. A second signal exits at once.
- Never waits for human input. Child processes get no stdin; anything that asks for input fails that step.
- The pass timer must not drift with pass duration: the next pass starts at start + k × interval; a pass that overruns its slot makes the next one start immediately and logs pass.late.

## CLI
- `sternway night [--hours H] [--every M]` (flags override config for the run, useful on the VPS and in the demo).
- `sternway once --pr N [--line L]`: runs one fix now: trace (to completion), then each of its cells (or only line L) through backport-cell until each is registered, ended or waiting. Same logs, same state, so a later night does not redo it. Exit code 0 when every cell reached registered / not_affected / refused-with-reason, 2 when any is still waiting.
- Both refuse to start when the worker is not admitted, with the same WORKER_NOT_ADMITTED message as Wright, unless every cell would be a clean pick (that is decided per cell later; do not block the night for it, just log it once).

## Tests (vitest, fake timers, no network)
Mock the crew/workflow entry points with fakes. Cover: passes at the right times over a simulated night, and night.end after nightHours; heartbeat on an empty pass; maxCellsPerPass and stable order; terminal cells untouched; a cell error does not stop the pass; resume of an unfinished night logs process.resumed and keeps the pass number; a finished night starts a new one; the IST night id across midnight and noon; no drift and pass.late; the lock (live pid refused, stale pid taken over); SIGTERM in the middle of a pass finishes the step's checkpoint and exits 0 (a child process test, as in the existing crash tests). `once` exit codes. CLI parsing of the new flags.

Finish by running npm.cmd run lint, npm.cmd run typecheck and npm.cmd test on Windows (git tests outside the sandbox). If your sandbox refuses WSL, say so; I run the Linux suite. Run long commands in the foreground with enough timeout. Create no helper files in the repo outside what you ship. Do not commit; I review and commit.

Plan first, then build. Keep SonarQube checks passing, including in test fixtures: no binaries resolved through PATH by bare name (S4036), no .sort() without a compare function (S2871), no regexes with ambiguous repetition (S5852), no duplicated blocks, no nested template literals. ≥80% coverage on new code. Never install anything from the `@omega` scope; only `@future-agi/*` Omega packages.
