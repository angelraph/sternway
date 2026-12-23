P31: links that stay working.

On 23 Dec we checked every link a judge can click, by hand, and found three kinds of breakage. They are fixed in the data now, but nothing stops them coming back:
1. The 21 Dec morning report linked fixes on the fork and linked its advisories and evidence from the repository root (fixed by hand, AUDIT.md finding 10).
2. `docs/TRUST.md` named `pushForBenchSonar` where the Trust page expects a file, so the console linked `blob/main/pushForBenchSonar`, a 404.
3. GitHub no longer serves upstream PR `fastify/fastify#7068`, though fastify's own backport #7087 names it and its fix commit `5c081d4b7237f0eb2db9f1204dc6400e3aa1325e` is public. The committed advisories now link that commit. The console still builds `https://github.com/fastify/fastify/pull/7068` from the upstream and the number, on the fix page (`#/fix/7068`), the Backport debt page and anywhere else it links a fix PR.

Build this:

1. A committed file `runs/upstream-links.json` that maps a fix number to the link to use instead of the PR, with a one line reason. Start it with one entry:
   `{ "7068": { "url": "https://github.com/fastify/fastify/commit/5c081d4b7237f0eb2db9f1204dc6400e3aa1325e", "reason": "GitHub no longer serves PR #7068; this is its fix commit, named by backport #7087." } }`
   `scripts/console-data.ts` reads it when present, validates it with zod (keys are digits, `url` is `https://github.com/` only, `reason` is short plain text) and publishes it with the data. A missing file means no overrides.
2. In `console/`, one helper builds every link to a fix PR from the upstream (or repo) and the number, and uses the override when one exists, with its reason as the link's `title`. Replace every place that builds a fix PR link by hand with it (`Debt.tsx`, the fix page, the morning page, the advisories page, and any other). Links to Sternway's own draft PRs on the fork are not fix links and stay as they are.
3. An offline link check that runs in `npm test`, so CI fails before a broken link ships. Add `test/docs-links.test.ts`:
   - Every relative link and image in `README.md`, `AUDIT.md`, `SUBMISSION.md`, `AGENTS.md`, `docs/*.md`, `video/README.md`, `media/` references, `runs/*/morning-report.md` and `runs/*/advisories/*.md` resolves to a file or folder that exists, read the way GitHub reads it: relative to the file that holds the link. Anchors and `mailto:` are skipped, `http` links are not fetched.
   - Every place in `docs/TRUST.md` that the Trust page turns into a file link (the same parsing as `places()` in `scripts/console-data.ts`; reuse it rather than copy it) names a file that exists.
   - In each night under `runs/`, a link to `github.com/<owner>/<name>/pull/<n>` where `<n>` is one of that night's fix numbers uses the night's upstream, or is replaced by the entry in `runs/upstream-links.json`. A fix link that points at the fork fails the test.
   Keep it fast (no network, no git) and give each failure the file and the link.
4. Leave AUDIT.md, README.md and SUBMISSION.md to us. You may fix `docs/TRUST.md` if the check finds a problem there.

Do not change anything else under `runs/` (the data fixes are already committed). Do not weaken any existing check.

Tests: the helper uses the override and its title, and the plain PR link otherwise; console-data accepts a good `upstream-links.json`, refuses a bad one, and treats a missing one as empty; the link check passes on the real repository and fails on a small fixture with a missing relative file, a TRUST place that is not a file, and a fork fix link. In `console/src/pages.test.tsx`, the Changelog test expects P31 as the newest build prompt.

Run `npm run lint`, `npm run typecheck`, `npm run console:build` (against the real `runs/`, under the landing budget) and `GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 npx vitest run`. Do not git commit or push.
