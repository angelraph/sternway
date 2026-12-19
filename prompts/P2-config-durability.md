Implement the config and durability core of Sternway. docs/SPEC.md is the specification; read sections 5, 6 and 7 first. The P1 stubs in src/config.ts, src/durability/checkpoint.ts and src/durability/journal.ts already declare the types; keep those type names and fill them in.

1. src/config.ts: a zod schema for .sternway.yml (SPEC section 7) with defaults where the spec gives them, and loadConfig(text) / loadConfigFile(path) that parse YAML and return a typed SternwayConfig. Invalid config throws one error that lists every bad field by path. .sternway.example.yml must parse cleanly (test it).

2. src/durability/checkpoint.ts: per-cell checkpoint at state/cells/<cellId>.checkpoint.json. save() writes to a temp file in the same folder, fsyncs, then fs.rename (atomic). load(cellId) returns undefined when missing and throws a clear error on a corrupt file. list() returns every checkpoint. The state root is a constructor argument so tests use a temp dir.

3. src/durability/journal.ts: append-only state/journal.jsonl with {key, kind, phase: "intent"|"done", ts, data}. recordIntent(key, kind, data), recordDone(key, data), pendingIntents() returns intents with no matching done, isDone(key). Each append is one line, flushed before returning. A torn last line (partial write after a crash) is ignored on read, not fatal.

4. src/durability/runlog.ts: the runs logger from SPEC section 6. runs/<night>/night.jsonl (one JSON event per line) and runs/<night>/night-shift.log (human-readable line per event, timestamped in ISO with offset). Events include pass.started, pass.heartbeat, pass.finished, process.started and process.resumed. <night> is the date the night began in Asia/Kolkata, so a run that crosses midnight stays in one folder.

Tests (vitest), including the crash tests that the pull-the-plug demo relies on:
- A child process (spawned with node) records an intent and is killed hard (process.kill with SIGKILL) before recording done; after restart, pendingIntents() returns exactly that key and nothing else.
- A child process is killed while repeatedly saving a checkpoint; afterwards the checkpoint file always parses (never half-written).
- A journal file whose last line is truncated still loads.
- Config: valid example, missing required field, wrong type, unknown line name format.
- runlog: night folder for a timestamp after midnight IST still maps to the night that started the previous evening.
Make the crash tests work on Windows and Linux.

Finish by running npm run lint, npm run typecheck and npm test, and fix anything that fails. Do not commit; I review and commit.

Plan first, then build. Keep SonarQube checks passing. Write vitest tests for every module you add, with ≥80% coverage on new code and no duplicated blocks. Never install anything from the `@omega` scope; only `@future-agi/*` Omega packages.
