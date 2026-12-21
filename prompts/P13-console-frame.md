# P13: Night Console, data layer and frame

Build this now. You are working in the Sternway repository on Linux (Node 22). Work on the current branch; do not push.

## Read first
- docs/DESIGN.md, completely. It is the design specification. Its "Hard bans" are hard requirements.
- docs/SPEC.md sections on the run log (runs/<date>/night.jsonl), the morning report and the bench, so the data layer reads the real formats. Read the real writers too: src/runlog*, src/crew/purser.ts, src/bench/*.

## What to build
1. `console/`: a Vite + React + TypeScript app in this repo. No UI kit and no Tailwind. Self-host Geist Sans and Geist Mono from the `geist` npm package (pin exact versions, `--save-exact`). Implement the colour, type and spacing tokens from DESIGN.md section 2 as CSS variables, with dark and light themes.
2. `scripts/console-data.ts` and `npm run console:build`. It reads `runs/**` and `bench/results/**` and writes `console/public/data/{nights,night-<date>,fixes,lines,bench}.json`.
   - Validate every input with zod.
   - Fail loudly, naming the file and line, on malformed logs.
   - An empty `runs/` produces valid empty JSON files, not an error.
3. The frame:
   - the 232px sidebar (nights, lines, bench);
   - hash routing for `/`, `/night/:date`, `/fix/:pr`, `/lines`, `/bench`;
   - a ⌘K / Ctrl+K command menu that jumps to any fix, line or night;
   - keyboard navigation (j/k, Enter, [ and ]).

   The screens themselves are P14: render honest empty states with the real data for now.
4. `.github/workflows/pages.yml` builds and deploys `console/` to GitHub Pages on pushes to `main` that touch `runs/`, `bench/` or `console/`. Pin actions by full commit SHA, with the version in a comment. Use least-privilege `permissions:`.
5. Update `test/repo-hygiene.test.ts`'s allowlist for the new root entries (`console`, `scripts`) and nothing else.

## Tests
- vitest for the data transforms, with fixture logs that include a crash, a refusal and an unknown exposure.
- Testing Library (jsdom) for routing, the command menu and keyboard navigation.
- At least 80% coverage on new code. The existing suites must stay green: run `npm run lint`, `npx tsc --noEmit` and `npx vitest run`.

## Rules
- Erasable TypeScript only: no enums and no parameter properties. The lint rules enforce this.
- SonarQube must stay clean. Avoid:
  - S4036 (no PATH lookups for executables);
  - S2871 (sort with a comparator);
  - S5852 (no super-linear regexes);
  - S3516 (no function that always returns the same value);
  - duplicated blocks;
  - nested template literals;
  - cognitive complexity of 15 or more.
- No secrets, no telemetry, no external CDNs: fonts are self-hosted.
- No change outside `console/`, `scripts/`, `.github/workflows/pages.yml`, `package.json`/`package-lock.json` (new scripts and devDependencies only), `vitest`/`eslint`/`tsconfig` config if needed to include the new code, and the hygiene test.

Plan first, then build. When done, list every file you changed and the test totals.
