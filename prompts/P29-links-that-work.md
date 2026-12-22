P29: every link Sternway writes opens the right page.

Two kinds of links in the committed night are broken.

1. Fix PR links point at the patient repository. The night runs on the fork `angelraph/fastify`, where Sternway opens its draft PRs (#1 to #12). The fixes themselves were merged upstream, in `fastify/fastify`: `https://github.com/angelraph/fastify/pull/6929` is a 404, and `https://github.com/fastify/fastify/pull/6929` is the fix. `sourcePrUrl` in `src/crew/registrar.ts` builds every fix and origin link from `repo`, so the morning report, the OSV records (`references`, `details`), the Herald's text and the console's Debt page all link to PRs that do not exist.

   Add an optional config key `upstream: owner/name`, documented in `.sternway.example.yml`, `docs/SPEC.md` and `docs/patient/fastify.sternway.yml` (set to `fastify/fastify` there): the repository where fixes are merged, used only to build links. Sternway never calls its API and never writes to it; `docs/TRUST.md` says so in one row, and a test proves no adapter call uses it. When it is unset, links use `repo`, as now. Fix PR and origin PR links use `upstream`. Draft backport PR links stay on `repo`. The console reads it from the committed data (add it to the night and audit data the build writes, validated as `owner/name`) for the Debt page and every fix link.

2. The morning report links from the repository root, but it is saved at `runs/<night>/morning-report.md`, so GitHub resolves `runs/2026-12-21/advisories/6929.osv.json` to `runs/2026-12-21/runs/2026-12-21/advisories/6929.osv.json`, a 404. Make every file link in the report relative to the report's own folder: `advisories/6929.osv.json`, `evidence/sw-7001-4.x/verify.json`, `../audit-2026-12-21/evidence/sw-6929-4.x`. Evidence paths inside the OSV JSON stay repository-relative, as now (they are data, not links).

Then rebuild the committed reports. `sternway report --night D` must rebuild the morning report and that night's advisories from the committed log and evidence, with no model call (use the plain summary), no GitHub write and no comment, and it must not change `night.jsonl` (byte for byte; a test proves it). Run it for 2026-12-21 and 2026-12-22 in the working tree with `upstream: fastify/fastify` (read the config from `docs/patient/fastify.sternway.yml` or pass it the way the command allows), and check that no file under `runs/` other than `morning-report.md` and `advisories/*` changed.

Tests: `sourcePrUrl` with and without `upstream`; the draft PR link stays on `repo`; report links resolve from the report's folder (join the folder and the link, and the file exists in a fixture); `report` leaves the log untouched. In `console/src/pages.test.tsx`, the Changelog test expects P29 as the newest build prompt.

Run `npm run lint`, `npm run typecheck`, `npm run console:build` and `GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 npx vitest run`. Do not git commit or push.
