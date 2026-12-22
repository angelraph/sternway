# ⚓ Sternway: morning report, 2026-12-22

**Good morning. 7 fixes were checked against 5.x and 4.x: 9 affected, 7 backported as draft PRs, 2 refused, 0 not affected, 0 unknown and 0 still waiting.**

## Where each bug came from
- **#6929** fix: remove error when HTTP QUERY request has empty body (#6929): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](runs/2026-12-22/advisories/6929.osv.json)
- **#6953** fix(reply): send stream trailers after the stream actually finishes (#6953): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](runs/2026-12-22/advisories/6953.osv.json)
- **#6965** fix: callNotFound should run not-found preHandler regardless of registration order (#6965): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](runs/2026-12-22/advisories/6965.osv.json)
- **#6990** fix: key the serialization cache by httpStatus and contentType (#6990): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](runs/2026-12-22/advisories/6990.osv.json)
- **#7001** fix: omit absent compileSerializationSchema metadata instead of passing null (#7001): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](runs/2026-12-22/advisories/7001.osv.json)
- **#7027** fix: omit response body for 205 and 304 responses (#7027): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](runs/2026-12-22/advisories/7027.osv.json)
- **#7054** fix: resolve reply.mediaType from raw response headers (#7054): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](runs/2026-12-22/advisories/7054.osv.json)
- **#7068** fix: copy a set-cookie array passed to reply.header instead of storing it (#7068): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](runs/2026-12-22/advisories/7068.osv.json)
- **#7089** fix: clamp error statusCode between 400 and 599 with 500 fallback (#7089): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](runs/2026-12-22/advisories/7089.osv.json)
- **#7118** fix: contain synchronous throws from custom content type parsers (#7118): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](runs/2026-12-22/advisories/7118.osv.json)
- **#7124** fix(decorators): evaluate instance getters once in getDecorator (#7124): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](runs/2026-12-22/advisories/7124.osv.json)
- **#7183** fix(validation): case-normalize header schemas with a registered $id (#7183): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](runs/2026-12-22/advisories/7183.osv.json)
- **#7233** fix: use "URI Too Long" as the error label for FST_ERR_MAX_PARAM_LENGTH (#7233): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](runs/2026-12-22/advisories/7233.osv.json)
- **#7250** fix: configure the router with the validated boolean router options (#7250): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](runs/2026-12-22/advisories/7250.osv.json)
- **#7270** fix(server): do not crash when the interface list cannot be enumerated (#7270): origin unknown, TEST_NOT_RED_AT_PARENT (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](runs/2026-12-22/advisories/7270.osv.json)
- **#7343** fix(reply): release stream payloads sent after the http2 stream closed (#7343): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](runs/2026-12-22/advisories/7343.osv.json)
- **#7367** fix(schema): allow `false` as a body content type schema (#7367): origin unknown, NO_GOOD_TAG (0 bisect probes). Affected: 4.x unknown; 5.x unknown. [OSV record](runs/2026-12-22/advisories/7367.osv.json)

## Which lines actually had the bug
| Fix | 5.x | 4.x |
|---|---|---|
| [#7027](https://github.com/angelraph/fastify/pull/7027) fix: omit response body for 205 and 304 responses (#7027) | not scanned | 🔴→🟢 [#6](https://github.com/angelraph/fastify/pull/6) |
| [#7183](https://github.com/angelraph/fastify/pull/7183) fix(validation): case-normalize header schemas with a registered $id (#7183) | not scanned | 🔴→🟢 [#7](https://github.com/angelraph/fastify/pull/7) |
| [#7233](https://github.com/angelraph/fastify/pull/7233) fix: use "URI Too Long" as the error label for FST_ERR_MAX_PARAM_LENGTH (#7233) | 🔴→🟢 [#8](https://github.com/angelraph/fastify/pull/8) | not scanned |
| [#7250](https://github.com/angelraph/fastify/pull/7250) fix: configure the router with the validated boolean router options (#7250) | 🔴→🟢 [#9](https://github.com/angelraph/fastify/pull/9) | 🔴→🟢 [#10](https://github.com/angelraph/fastify/pull/10) |
| [#7270](https://github.com/angelraph/fastify/pull/7270) fix(server): do not crash when the interface list cannot be enumerated (#7270) | not scanned | 🔴→🟢 [#11](https://github.com/angelraph/fastify/pull/11) |
| [#7343](https://github.com/angelraph/fastify/pull/7343) fix(reply): release stream payloads sent after the http2 stream closed (#7343) | not scanned | ⛔ [evidence](runs/audit-2026-12-21/evidence/sw-7343-4.x) |
| [#7367](https://github.com/angelraph/fastify/pull/7367) fix(schema): allow `false` as a body content type schema (#7367) | ⛔ [evidence](runs/audit-2026-12-21/evidence/sw-7367-5.x) | 🔴→🟢 [#12](https://github.com/angelraph/fastify/pull/12) |

✅ not affected (proof) · 🔴→🟢 backported, draft PR · ⛔ refused · ❓ couldn't prove either way · ⏳ still waiting

## What went wrong tonight
- 13:54: sw-7343-4.x refused: TIRION_FAILED. Tirion failed (exit 1) again after 1 retry.
- 13:54: sw-7367-5.x refused: PICK_EMPTY. the fix's change is already on 5.x, but its test fails there; needs a person.

## Release-line health
| Line | SonarQube gate | Fixes behind main | Waiting for review |
|---|---|---|---|
| 5.x | unknown (SonarQube Cloud api/qualitygates/project_status returned HTTP 404) | 1 | 2 |
| 4.x | unknown (SonarQube Cloud api/qualitygates/project_status returned HTTP 404) | 1 | 5 |

## How much to trust this
BackportBench: **not run tonight**. Tonight's model cost: **$0.00**.

## One decision for you
Decide by hand how #7367 should reach 5.x, which Sternway could not prove on its own.

<sub>Sternway never merges. Every change was written by Tirion and checked by SonarQube against the branch it targets. Full log: runs/2026-12-22/night-shift.log</sub>
