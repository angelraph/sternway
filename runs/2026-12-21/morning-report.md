# ⚓ Sternway: morning report, 2026-12-21

**Good morning. 14 fixes were checked against 5.x and 4.x: 20 affected, 3 backported as draft PRs, 12 refused, 0 not affected, 0 unknown and 5 still waiting.**

## Where each bug came from
- **#6929** fix: remove error when HTTP QUERY request has empty body (#6929): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](../../runs/2026-12-21/advisories/6929.osv.json)
- **#6953** fix(reply): send stream trailers after the stream actually finishes (#6953): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](../../runs/2026-12-21/advisories/6953.osv.json)
- **#6965** fix: callNotFound should run not-found preHandler regardless of registration order (#6965): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](../../runs/2026-12-21/advisories/6965.osv.json)
- **#6990** fix: key the serialization cache by httpStatus and contentType (#6990): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](../../runs/2026-12-21/advisories/6990.osv.json)
- **#7001** fix: omit absent compileSerializationSchema metadata instead of passing null (#7001): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](../../runs/2026-12-21/advisories/7001.osv.json)
- **#7027** fix: omit response body for 205 and 304 responses (#7027): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](../../runs/2026-12-21/advisories/7027.osv.json)
- **#7054** fix: resolve reply.mediaType from raw response headers (#7054): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](../../runs/2026-12-21/advisories/7054.osv.json)
- **#7068** fix: copy a set-cookie array passed to reply.header instead of storing it (#7068): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](../../runs/2026-12-21/advisories/7068.osv.json)
- **#7089** fix: clamp error statusCode between 400 and 599 with 500 fallback (#7089): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](../../runs/2026-12-21/advisories/7089.osv.json)
- **#7118** fix: contain synchronous throws from custom content type parsers (#7118): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](../../runs/2026-12-21/advisories/7118.osv.json)
- **#7124** fix(decorators): evaluate instance getters once in getDecorator (#7124): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](../../runs/2026-12-21/advisories/7124.osv.json)
- **#7183** fix(validation): case-normalize header schemas with a registered $id (#7183): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](../../runs/2026-12-21/advisories/7183.osv.json)
- **#7233** fix: use "URI Too Long" as the error label for FST_ERR_MAX_PARAM_LENGTH (#7233): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](../../runs/2026-12-21/advisories/7233.osv.json)
- **#7250** fix: configure the router with the validated boolean router options (#7250): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](../../runs/2026-12-21/advisories/7250.osv.json)
- **#7270** fix(server): do not crash when the interface list cannot be enumerated (#7270): origin unknown, TEST_NOT_RED_AT_PARENT (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](../../runs/2026-12-21/advisories/7270.osv.json)
- **#7343** fix(reply): release stream payloads sent after the http2 stream closed (#7343): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](../../runs/2026-12-21/advisories/7343.osv.json)
- **#7367** fix(schema): allow `false` as a body content type schema (#7367): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](../../runs/2026-12-21/advisories/7367.osv.json)

## Which lines actually had the bug
| Fix | 5.x | 4.x |
|---|---|---|
| [#6929](https://github.com/fastify/fastify/pull/6929) fix: remove error when HTTP QUERY request has empty body (#6929) | 🔴→🟢 [#1](https://github.com/angelraph/fastify/pull/1) | ⛔ [evidence](../../runs/audit-2026-12-21/evidence/sw-6929-4.x) |
| [#6953](https://github.com/fastify/fastify/pull/6953) fix(reply): send stream trailers after the stream actually finishes (#6953) | not scanned | ⛔ [#2](https://github.com/angelraph/fastify/pull/2) |
| [#6965](https://github.com/fastify/fastify/pull/6965) fix: callNotFound should run not-found preHandler regardless of registration order (#6965) | ⛔ [evidence](../../runs/audit-2026-12-21/evidence/sw-6965-5.x) | ⛔ [evidence](../../runs/audit-2026-12-21/evidence/sw-6965-4.x) |
| [#6990](https://github.com/fastify/fastify/pull/6990) fix: key the serialization cache by httpStatus and contentType (#6990) | not scanned | ⛔ [#3](https://github.com/angelraph/fastify/pull/3) |
| [#7001](https://github.com/fastify/fastify/pull/7001) fix: omit absent compileSerializationSchema metadata instead of passing null (#7001) | 🔴→🟢 [#4](https://github.com/angelraph/fastify/pull/4) | ⛔ [evidence](../../runs/2026-12-21/evidence/sw-7001-4.x/verify.json) |
| [#7027](https://github.com/fastify/fastify/pull/7027) fix: omit response body for 205 and 304 responses (#7027) | 🔴→🟢 [#5](https://github.com/angelraph/fastify/pull/5) | ⏳ [#6](https://github.com/angelraph/fastify/pull/6) |
| [#7054](https://github.com/fastify/fastify/pull/7054) fix: resolve reply.mediaType from raw response headers (#7054) | ⛔ [evidence](../../runs/audit-2026-12-21/evidence/sw-7054-5.x) | not scanned |
| [#7068](https://github.com/fastify/fastify/commit/5c081d4b7237f0eb2db9f1204dc6400e3aa1325e) fix: copy a set-cookie array passed to reply.header instead of storing it (#7068) | ⛔ [evidence](../../runs/audit-2026-12-21/evidence/sw-7068-5.x) | not scanned |
| [#7089](https://github.com/fastify/fastify/pull/7089) fix: clamp error statusCode between 400 and 599 with 500 fallback (#7089) | not scanned | ⛔ [evidence](../../runs/audit-2026-12-21/evidence/sw-7089-4.x) |
| [#7118](https://github.com/fastify/fastify/pull/7118) fix: contain synchronous throws from custom content type parsers (#7118) | not scanned | ⛔ [evidence](../../runs/audit-2026-12-21/evidence/sw-7118-4.x) |
| [#7124](https://github.com/fastify/fastify/pull/7124) fix(decorators): evaluate instance getters once in getDecorator (#7124) | not scanned | ⛔ [evidence](../../runs/audit-2026-12-21/evidence/sw-7124-4.x) |
| [#7183](https://github.com/fastify/fastify/pull/7183) fix(validation): case-normalize header schemas with a registered $id (#7183) | not scanned | ⏳ [#7](https://github.com/angelraph/fastify/pull/7) |
| [#7233](https://github.com/fastify/fastify/pull/7233) fix: use "URI Too Long" as the error label for FST_ERR_MAX_PARAM_LENGTH (#7233) | ⏳ [#8](https://github.com/angelraph/fastify/pull/8) | ⛔ [evidence](../../runs/audit-2026-12-21/evidence/sw-7233-4.x) |
| [#7250](https://github.com/fastify/fastify/pull/7250) fix: configure the router with the validated boolean router options (#7250) | ⏳ [#9](https://github.com/angelraph/fastify/pull/9) | ⏳ [#10](https://github.com/angelraph/fastify/pull/10) |

✅ not affected (proof) · 🔴→🟢 backported, draft PR · ⛔ refused · ❓ couldn't prove either way · ⏳ still waiting

## What went wrong tonight
- 05:05: process restarted; the night resumed at pass 1.
- 05:05: pass 2 started 24 min late.
- 07:34: process restarted; the night resumed at pass 2.
- 07:34: pass 3 started 134 min late.
- 07:35: process restarted; sw-6929-5.x resumed at step verify, finished steps were not run again.
- 07:47: sw-6929-4.x refused: FEATURE_ABSENT. the line has no lib/handle-request.js, test/types/errors.tst.ts, which the fix changes.
- 07:52: sw-6965-5.x failed: Command failed: /usr/bin/git -c merge.conflictStyle=diff3 cherry-pick -x 4176096a31f5b4c31512c36f578b08a596a72435
The previous cherry-pick is now empty, possibly due to conflict resolution.
If you wish to commit it anyway, use:

    git commit --allow-empty

Otherwise, please use 'git cherry-pick --skip'
.
- 07:53: sw-6965-4.x refused: TIRION_FAILED. Tirion exited 0 without a new commit carrying "Sternway-Cell: sw-6965-4.x".
- 07:57: pass 4 started 16 min late.
- 07:57: sw-6965-5.x failed: Command failed: /usr/bin/git -c merge.conflictStyle=diff3 cherry-pick -x 4176096a31f5b4c31512c36f578b08a596a72435
The previous cherry-pick is now empty, possibly due to conflict resolution.
If you wish to commit it anyway, use:

    git commit --allow-empty

Otherwise, please use 'git cherry-pick --skip'
.
- 08:00: sw-7001-4.x refused: GATE_FAILED_TWICE. the fix's tests still fail on 069e527e3559463c5a377d0b98ea5f1b99c84d12 (exit 1) on a clean pick, which the Wright cannot rework.
- 08:01: sw-6965-5.x failed: Command failed: /usr/bin/git -c merge.conflictStyle=diff3 cherry-pick -x 4176096a31f5b4c31512c36f578b08a596a72435
The previous cherry-pick is now empty, possibly due to conflict resolution.
If you wish to commit it anyway, use:

    git commit --allow-empty

Otherwise, please use 'git cherry-pick --skip'
.
- 08:14: process restarted; the night resumed at pass 5.
- 08:41: sw-6965-5.x failed: Command failed: /usr/bin/git -c merge.conflictStyle=diff3 cherry-pick -x 4176096a31f5b4c31512c36f578b08a596a72435
The previous cherry-pick is now empty, possibly due to conflict resolution.
If you wish to commit it anyway, use:

    git commit --allow-empty

Otherwise, please use 'git cherry-pick --skip'
.
- 09:11: pass 7 started 30 min late.
- 09:31: sw-6965-5.x failed: Command failed: /usr/bin/git -c merge.conflictStyle=diff3 cherry-pick -x 4176096a31f5b4c31512c36f578b08a596a72435
The previous cherry-pick is now empty, possibly due to conflict resolution.
If you wish to commit it anyway, use:

    git commit --allow-empty

Otherwise, please use 'git cherry-pick --skip'
.
- 10:01: pass 8 started 40 min late.
- 10:03: sw-6965-5.x failed: Command failed: /usr/bin/git -c merge.conflictStyle=diff3 cherry-pick -x 4176096a31f5b4c31512c36f578b08a596a72435
The previous cherry-pick is now empty, possibly due to conflict resolution.
If you wish to commit it anyway, use:

    git commit --allow-empty

Otherwise, please use 'git cherry-pick --skip'
.
- 10:52: sw-6965-5.x failed: Command failed: /usr/bin/git -c merge.conflictStyle=diff3 cherry-pick -x 4176096a31f5b4c31512c36f578b08a596a72435
The previous cherry-pick is now empty, possibly due to conflict resolution.
If you wish to commit it anyway, use:

    git commit --allow-empty

Otherwise, please use 'git cherry-pick --skip'
.
- 10:57: process restarted; the night resumed at pass 1.
- 10:57: pass 2 started 4 min late.
- 10:59: sw-6953-4.x: SonarQube gate failed (1 failed condition, 0 open issues). Sent back to Tirion once.
- 11:00: sw-6953-4.x refused: TIRION_FAILED. Tirion failed (exit 1) again after 1 retry.
- 11:00: sw-6965-5.x failed: Command failed: /usr/bin/git -c merge.conflictStyle=diff3 cherry-pick -x 4176096a31f5b4c31512c36f578b08a596a72435
The previous cherry-pick is now empty, possibly due to conflict resolution.
If you wish to commit it anyway, use:

    git commit --allow-empty

Otherwise, please use 'git cherry-pick --skip'
.
- 11:00: process restarted; sw-6990-4.x resumed at step verify, finished steps were not run again.
- 11:00: sw-6990-4.x: SonarQube gate failed (1 failed condition, 0 open issues). Sent back to Tirion once.
- 11:01: sw-6990-4.x refused: TIRION_FAILED. Tirion exited 0 without a new commit carrying "Sternway-Cell: sw-6990-4.x".
- 11:12: sw-6965-5.x failed: Command failed: /usr/bin/git -c merge.conflictStyle=diff3 cherry-pick -x 4176096a31f5b4c31512c36f578b08a596a72435
The previous cherry-pick is now empty, possibly due to conflict resolution.
If you wish to commit it anyway, use:

    git commit --allow-empty

Otherwise, please use 'git cherry-pick --skip'
.
- 11:26: sw-7054-5.x failed: Command failed: /usr/bin/git -c merge.conflictStyle=diff3 cherry-pick -x 19d5be0daf1c0daace758efe3ea788f924ca1224
The previous cherry-pick is now empty, possibly due to conflict resolution.
If you wish to commit it anyway, use:

    git commit --allow-empty

Otherwise, please use 'git cherry-pick --skip'
.
- 11:27: sw-7068-5.x failed: Command failed: /usr/bin/git -c merge.conflictStyle=diff3 cherry-pick -x 5c081d4b7237f0eb2db9f1204dc6400e3aa1325e
The previous cherry-pick is now empty, possibly due to conflict resolution.
If you wish to commit it anyway, use:

    git commit --allow-empty

Otherwise, please use 'git cherry-pick --skip'
.
- 11:28: sw-7089-4.x refused: FEATURE_ABSENT. the line has no lib/error-status.js, which the fix changes.
- 11:29: sw-7118-4.x refused: FEATURE_ABSENT. the line has no lib/content-type-parser.js, which the fix changes.
- 11:32: sw-6965-5.x failed: Command failed: /usr/bin/git -c merge.conflictStyle=diff3 cherry-pick -x 4176096a31f5b4c31512c36f578b08a596a72435
The previous cherry-pick is now empty, possibly due to conflict resolution.
If you wish to commit it anyway, use:

    git commit --allow-empty

Otherwise, please use 'git cherry-pick --skip'
.
- 11:42: sw-7054-5.x failed: Command failed: /usr/bin/git -c merge.conflictStyle=diff3 cherry-pick -x 19d5be0daf1c0daace758efe3ea788f924ca1224
The previous cherry-pick is now empty, possibly due to conflict resolution.
If you wish to commit it anyway, use:

    git commit --allow-empty

Otherwise, please use 'git cherry-pick --skip'
.
- 11:42: sw-7068-5.x failed: Command failed: /usr/bin/git -c merge.conflictStyle=diff3 cherry-pick -x 5c081d4b7237f0eb2db9f1204dc6400e3aa1325e
The previous cherry-pick is now empty, possibly due to conflict resolution.
If you wish to commit it anyway, use:

    git commit --allow-empty

Otherwise, please use 'git cherry-pick --skip'
.
- 11:43: process restarted; the night resumed at pass 4.
- 11:52: sw-6965-5.x refused: PICK_EMPTY. the fix's change is already on 5.x, but its test fails there; needs a person.
- 12:02: sw-7054-5.x refused: PICK_EMPTY. the fix's change is already on 5.x, but its test fails there; needs a person.
- 12:02: sw-7068-5.x refused: PICK_EMPTY. the fix's change is already on 5.x, but its test fails there; needs a person.
- 12:02: process restarted; sw-7124-4.x resumed at step expose, finished steps were not run again.
- 12:05: sw-7124-4.x refused: TIRION_FAILED. Tirion exited 0 without a new commit carrying "Sternway-Cell: sw-7124-4.x".
- 12:19: pass 6 started 7 min late.
- 12:54: sw-7233-4.x refused: TIRION_FAILED. Tirion exited 0 without a new commit carrying "Sternway-Cell: sw-7233-4.x".

## Release-line health
| Line | SonarQube gate | Fixes behind main | Waiting for review |
|---|---|---|---|
| 5.x | unknown (SonarQube Cloud api/qualitygates/project_status returned HTTP 404) | 5 | 5 |
| 4.x | unknown (SonarQube Cloud api/qualitygates/project_status returned HTTP 404) | 12 | 5 |

## How much to trust this
BackportBench: **not run tonight**. Tonight's model cost: **$0.00**.

## One decision for you
Decide by hand how #6965 should reach 5.x, which Sternway could not prove on its own.

<sub>Sternway never merges. Every change was written by Tirion and checked by SonarQube against the branch it targets. Full log: runs/2026-12-21/night-shift.log</sub>
