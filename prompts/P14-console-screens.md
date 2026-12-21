# P14: Night Console, screens and motion

Build this now. You are on Linux (Node 22), on the current branch, which already holds P13 (`console/`, `scripts/console-data.ts`). Do not push.

## Read first
- docs/DESIGN.md, completely, including sections 2 (tokens and "Hard bans"), 3 (screens) and 4 (motion).
- The P13 code in `console/` and `scripts/console-data.ts`: build on it and don't rewrite it.

## What to build
1. The five screens from DESIGN.md section 3:
   - **Morning**: the headline, the exposure matrix and the decision for the human.
   - **Night timeline**: agent lanes, the crash marker, the hatched gap, heartbeat ticks, and a replay scrubber with a live log panel.
   - **Fix**: the origin card, the bisect strip, per-line evidence, and the OSV panel with copy.
   - **Lines**: the release-health table with sparklines.
   - **Bench**: sortable tables, failures included.
2. The motion table from DESIGN.md section 4, with the `motion` npm package (exact pin).
   - Animate only transform and opacity.
   - Under prefers-reduced-motion, every sequence is disabled and shows its final state at once.
3. Accessibility:
   - AA contrast;
   - visible `--signal` focus rings;
   - every state shown as glyph + label, never colour alone;
   - tables use real `<table>` markup with headers.
4. Audit your output against DESIGN.md "Hard bans" and remove anything that breaks them. In your final message, list each ban and how you comply.
5. Add a Lighthouse CI job to `.github/workflows/pages.yml` (treosh/lighthouse-ci-action, pinned by full SHA), asserting all categories ≥ 0.95 on the built console.
6. Add a small realistic fixture night under `console/fixtures/` (crash + resume, one refusal, one unknown exposure, one backported cell). `npm run console:build -- --fixtures` renders from it, so the console can be shown before real nights exist. Real data under `runs/` always wins when present.

## Tests
- Tests for every component's states, including reduced motion.
- At least 80% coverage on new code.
- Run `npm run lint`, `npx tsc --noEmit` and `npx vitest run`; everything stays green.

## Rules
- Same rules as P13: erasable TypeScript only, SonarQube clean, no external CDNs, no telemetry.
- SonarQube: no S4036, S2871, S5852 or S3516; no duplicated blocks; no nested template literals; cognitive complexity under 15.
- Change only `console/`, `scripts/`, `.github/workflows/pages.yml`, and `package.json`/`package-lock.json` (devDependencies and scripts only).

Plan first, then build. When done, list every file you changed and the test totals.
