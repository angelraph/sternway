P24: the Night Console must accept every event the real night logs.

`npm run console:build` fails on the committed night `runs/2026-12-21/night.jsonl`: line 5 is a `test.setup` event and the schema in `scripts/console-data.ts` rejects it ("must match pattern /^step\..+$/"). The night also logs `pr.opened` (the Assayer opening the draft PR, from P21), which the schema does not list either.

Change `scripts/console-data.ts`:
- add `test.setup` and `pr.opened` to the known events;
- `test.setup` is a setup record (install command, cache hit, duration): keep it out of the public timeline and the counts, and never copy its `cwd` or `command` to Pages;
- `pr.opened` shows on the night's timeline as the Assayer opening the draft PR, with the PR number and its github.com URL, like the Registrar's PR events.

Tests in `scripts/console-data.test.ts`: a log with a `test.setup` line builds, and none of its fields appear in the output; a `pr.opened` line appears with its number and URL. Then run `npm run console:build` against the real `runs/` folder (it is in the working tree; do not change anything in it) and make sure it passes, the landing budget included. In `console/src/pages.test.tsx`, the Changelog test expects P24 as the newest build prompt.

Run `npm run lint`, `npm run typecheck`, `npm run console:build` and `GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 npx vitest run`. Do not git commit or push.
