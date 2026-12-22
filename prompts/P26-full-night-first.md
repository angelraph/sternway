P26: the console features the latest full night, and lists short runs as what they are.

`runs/` now holds two logs: `runs/2026-12-21`, the 6 hour night (22:51 to 04:51 UTC, then a follow-up in the same log until 07:52), and `runs/2026-12-22`, a 1 hour run (07:57 to 08:58 UTC) that read the SonarQube gates of the draft PRs still waiting and registered them. `sternway verify runs/2026-12-22` fails check 1 ("1 h 1 m apart, under 6 h"), which is correct: it is a short run, not a night.

Today the console picks the newest folder (`latestNight` in `scripts/console-data.ts`) for the landing page, the morning page and the verify badge, so the 1 hour run would be shown as "the last night" with a failed check.

Change it:
1. A night is "full" when its first `night.start` event says it was scheduled for 6 hours or more (`data.endsAt - data.startedAt`, or `nightHours` if the event carries it). `latestNight` returns the newest full night; when there is none, the newest night, as today.
2. The landing page, the morning page and the verify badge use that night. Verify still runs on it, unchanged.
3. The Nights page lists every log, newest first, as today, and marks a short run as "short run, 1 h" (its scheduled length) next to its date. Its own night page and morning report still open.

Tests: with a 6 hour night and a newer 1 hour run, the featured night is the 6 hour one and the Nights page shows both, the short one marked; with only a short run, it is featured as today. Run `npm run console:build` against the real `runs/` folder (do not change anything in it) and check that `console/public/data/site.json` names 2026-12-21 for the verify badge. In `console/src/pages.test.tsx`, the Changelog test expects P26 as the newest build prompt.

Run `npm run lint`, `npm run typecheck`, `npm run console:build` and `GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 npx vitest run`. Do not git commit or push.
