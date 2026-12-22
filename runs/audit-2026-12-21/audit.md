# Backport debt: angelraph/fastify

**17 fixes still ship broken on 4.x/5.x (proved by their own tests).**

25 fixes merged since 2025-06-01 (2025-06-01T00:00:00.000Z) x 2 lines = 50 pairs. Generated 2026-12-21T22:45:51.698Z.

12 pairs could not be proven either way (unknown) and are not counted as broken.

| Fix | 5.x | 4.x |
|---|---|---|
| #6965 fix: callNotFound should run not-found preHandler regardless of registration order (#6965) | [affected, not backported](evidence/sw-6965-5.x/expose.json) | [affected, not backported](evidence/sw-6965-4.x/expose.json) |
| #6901 fix(types): custom logger instance not assignable to FastifyInstance (#6901) | [unknown](evidence/sw-6901-5.x/no-test.json) | [unknown](evidence/sw-6901-4.x/no-test.json) |
| #6975 fix(types): restore this context in route shorthand hooks (#6975) | [unknown](evidence/sw-6975-5.x/no-test.json) | [unknown](evidence/sw-6975-4.x/no-test.json) |
| #7001 fix: omit absent compileSerializationSchema metadata instead of passing null (#7001) | [affected, not backported](evidence/sw-7001-5.x/expose.json) | [affected, not backported](evidence/sw-7001-4.x/expose.json) |
| #6929 fix: remove error when HTTP QUERY request has empty body (#6929) | [affected, not backported](evidence/sw-6929-5.x/expose.json) | [affected, not backported](evidence/sw-6929-4.x/expose.json) |
| #7054 fix: resolve reply.mediaType from raw response headers (#7054) | [affected, not backported](evidence/sw-7054-5.x/expose.json) | [unknown](evidence/sw-7054-4.x/expose.json) |
| #7068 fix: copy a set-cookie array passed to reply.header instead of storing it (#7068) | [affected, not backported](evidence/sw-7068-5.x/expose.json) | [unknown](evidence/sw-7068-4.x/expose.json) |
| #6953 fix(reply): send stream trailers after the stream actually finishes (#6953) | [backported](evidence/sw-6953-5.x/backport.json) `64595706d49a` | [affected, not backported](evidence/sw-6953-4.x/expose.json) |
| #7089 fix: clamp error statusCode between 400 and 599 with 500 fallback (#7089) | [backported](evidence/sw-7089-5.x/backport.json) `35c8494c0975` | [affected, not backported](evidence/sw-7089-4.x/expose.json) |
| #7118 fix: contain synchronous throws from custom content type parsers (#7118) | [backported](evidence/sw-7118-5.x/backport.json) `6cd2882c84ed` | [affected, not backported](evidence/sw-7118-4.x/expose.json) |
| #6842 fix(types): allow socket path strings in addresses (#6842) | [backported](evidence/sw-6842-5.x/backport.json) `377ce24e4223` | [unknown](evidence/sw-6842-4.x/no-test.json) |
| #7124 fix(decorators): evaluate instance getters once in getDecorator (#7124) | [not affected](evidence/sw-7124-5.x/expose.json) | [affected, not backported](evidence/sw-7124-4.x/expose.json) |
| #7183 fix(validation): case-normalize header schemas with a registered $id (#7183) | [backported](evidence/sw-7183-5.x/backport.json) `bfdf530c5bc3` | [affected, not backported](evidence/sw-7183-4.x/expose.json) |
| #7233 fix: use "URI Too Long" as the error label for FST_ERR_MAX_PARAM_LENGTH (#7233) | [affected, not backported](evidence/sw-7233-5.x/expose.json) | [affected, not backported](evidence/sw-7233-4.x/expose.json) |
| #7243 fix(logger): route all internal log lines through LogController (#7243) | [backported](evidence/sw-7243-5.x/backport.json) `dd1a1136730c` | [unknown](evidence/sw-7243-4.x/expose.json) |
| #7217 fix: reject a handlerTimeout above the Node.js timer limit (#7217) | [not affected](evidence/sw-7217-5.x/expose.json) | [unknown](evidence/sw-7217-4.x/expose.json) |
| #7250 fix: configure the router with the validated boolean router options (#7250) | [affected, not backported](evidence/sw-7250-5.x/expose.json) | [affected, not backported](evidence/sw-7250-4.x/expose.json) |
| #7270 fix(server): do not crash when the interface list cannot be enumerated (#7270) | [backported](evidence/sw-7270-5.x/backport.json) `04052f09b0ca` | [affected, not backported](evidence/sw-7270-4.x/expose.json) |
| #6990 fix: key the serialization cache by httpStatus and contentType (#6990) | [backported](evidence/sw-6990-5.x/backport.json) `5bc73261b794` | [affected, not backported](evidence/sw-6990-4.x/expose.json) |
| #7295 fix(content-type): reject malformed parameter sections (#7295) | [backported](evidence/sw-7295-5.x/backport.json) `1fe88e3b54ae` | [unknown](evidence/sw-7295-4.x/expose.json) |
| #7287 fix(reply): do not forward hop-by-hop and stale framing headers from a Response (#7287) | [not affected](evidence/sw-7287-5.x/expose.json) | [unknown](evidence/sw-7287-4.x/expose.json) |
| #7367 fix(schema): allow `false` as a body content type schema (#7367) | [affected, not backported](evidence/sw-7367-5.x/expose.json) | [affected, not backported](evidence/sw-7367-4.x/expose.json) |
| #7027 fix: omit response body for 205 and 304 responses (#7027) | [affected, not backported](evidence/sw-7027-5.x/expose.json) | [affected, not backported](evidence/sw-7027-4.x/expose.json) |
| #7343 fix(reply): release stream payloads sent after the http2 stream closed (#7343) | [not affected](evidence/sw-7343-5.x/expose.json) | [affected, not backported](evidence/sw-7343-4.x/expose.json) |
| #7381 fix(404): route unknown HTTP/2 methods to the not-found handler (#7381) | [backported](evidence/sw-7381-5.x/backport.json) `b1f27e6d56eb` | [unknown](evidence/sw-7381-4.x/expose.json) |

## Counts

| Status | Pairs |
|---|---|
| affected, not backported | 24 |
| backported | 10 |
| not affected | 4 |
| unknown | 12 |

## Notes

- fixes come from the clone's history: squash-merge subjects ending in "(#N)", selected by title prefix (labels are not visible there)

Each status links to its evidence: the test run (expose.json) or the backport found (backport.json). The audit made no model call, pushed nothing and opened no PR.
