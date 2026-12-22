P21: read the SonarQube gate on the draft PR, because the free plan has no branch results.

What happened on 22 Dec: the fork's scan workflow analysed all five pushed `sternway/*` branches, and SonarQube Cloud then refused every read of them with "Organization is not allowed to access data from non main branches." Branch analysis is a paid feature. Pull request analysis is free, and the fork's workflow (`.github/workflows/sternway-sonar.yml` on the fork's main) now scans every open draft PR whose head is `sternway/*`, as a pull request analysis. So the Assayer must read the gate on the PR, and the PR has to exist first.

Change the backport cell so that, once a head is proven and pushed, the draft PR is opened before the gate is read:

1. Config: add `sonar.gateOn: "pull_request" | "branch"`, default `"pull_request"`, in `src/config.ts` (zod schema and type) and document it in `docs/patient/fastify.sternway.yml` and in the config section of `docs/SPEC.md`.
2. `src/crew/assayer.ts`: after red to green and the suite pass and the push, when `gateOn` is `"pull_request"`, the cell has no `pr` yet, and the run publishes (not a replay or dry run), open the draft PR through a new `github` dependency (`Pick<GitHubAdapter, "createOrUpdateDraftPr">`) with head `sternway/<cellId>`, base the cell's line, the same title the Registrar uses, and a body from the Registrar's pure `buildPrBody` (export what you need; its SonarQube line then says the gate is not read yet). Use the idempotency key `registrar:<cellId>` so the Registrar later updates the same PR instead of opening a second one. Record `cell.pr` with `draft: true`, checkpoint it before reading the gate, and log a `pr.opened` event with the number and URL. Write the intent to the journal before the call and done after it, like the push, so a kill between them never opens two PRs. Then read the gate with `sonarTargetFor(cell, pr.number)`. With `gateOn: "branch"` nothing changes.
3. `src/workflow/backport-cell.ts`: pass `deps.github` and the repo ref to the Assayer.
4. The Registrar is unchanged in behaviour: it still requires the proof (red to green, suite, gate OK for the verified head), and `createOrUpdateDraftPr` updates the PR body with the final gate. It still never marks the PR ready and never merges.
5. Trust: keep every rule. The early PR is a draft from a Sternway branch only, through the same adapter that refuses any other head. Add a row to `docs/TRUST.md` (and a test) for: "With gateOn pull_request, the draft PR opens only after red to green, a passing suite and the push; it stays a draft".

Tests:
- `gateOn: "pull_request"`: the Assayer opens exactly one draft PR after the push, then reads the gate for `{ pullRequest }`; a resumed verify after a kill between the PR intent and done does not open a second one; a cell that already has `pr` opens nothing new.
- `gateOn: "branch"`: no PR from the Assayer, the gate is read for the branch, as today.
- tests fail red to green or the suite fails: no PR is opened.
- replay and dry run: no PR.
- Update the fakes in the existing Assayer, backport cell and night tests for the new dependency.

Run `npm run lint`, `npm run typecheck` and `GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 npx vitest run`. Do not git commit or push.
