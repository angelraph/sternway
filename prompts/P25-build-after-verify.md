P25: the console build must not grow when a night is committed.

With the real night in `runs/2026-12-21`, `npm run console:build` reports "Landing page first load: 129.3 kB gzipped (budget 70.0 kB)" and fails. The entry chunk grows from 228 kB to 440 kB minified. Building the same data with `npx vite build -c console/vite.config.ts` on its own gives 69.5 kB, under budget. The difference: when a night exists, `scripts/console-data.ts` first loads `src/verify/verify.ts` with Vite's `runnerImport`, and then calls Vite's `build()` in the same process, which pulls far more into the entry chunk. CI never had a committed night, so it never hit this.

Change `scripts/console-data.ts` so the Vite build of the console runs in a fresh child process (spawn node with Vite's CLI or a small build script, by absolute path to the node binary, `process.execPath`, never a bare name through PATH), after the data and `site.json` are written. Keep the chunk report and the budget check exactly as they are, reading the build's manifest or the dist folder instead of the in-process bundle if you need to. Keep the verify step. Do not raise the budget.

Tests in `scripts/console-data.test.ts` for the size report still pass. Then run `npm run console:build` against the real `runs/` folder (in the working tree; change nothing in it): the landing first load must be under 70 kB. In `console/src/pages.test.tsx`, the Changelog test expects P25 as the newest build prompt.

Run `npm run lint`, `npm run typecheck`, `npm run console:build` and `GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 npx vitest run`. Do not git commit or push.
