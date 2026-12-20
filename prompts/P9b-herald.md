Build this now. Implement the Herald: src/advisory/osv.ts and src/crew/herald.ts (both are stubs today), and plug it into the night loop's herald hook (src/workflow/night.ts and src/workflow/night-crew.ts, which use skipHerald today). Read docs/SPEC.md sections 1, 4 (Herald row), 5a (Tracer ranges) and 6 (Trace, the OSV comment, Cell). Reuse the trace-fix output, checkpoint, run log, config (package.ecosystem/name) and the Registrar's PR body builder. Do not duplicate them.

## OSV record (src/advisory/osv.ts)
- A pure builder from (fix, trace, cells, config, repo) to an OSV 1.6 record:
  - id `STERNWAY-<repo name>-<pr>`; schema_version "1.6.0"; `modified` and `published` set to one ISO timestamp passed in (so output is deterministic in tests).
  - summary from the fix PR title (trimmed, at most 120 characters).
  - details in plain Markdown: what was fixed, the origin commit and origin PR, how it was found (bisect between good/bad tags, number of probes), and the exposure result per line (red/green, with evidence paths).
  - affected: one entry for the package with one SEMVER range per supported line, events [{introduced}, {fixed}]. Versions are bare semver (strip a leading "v"). A line whose fix is not yet released gets only {introduced} in the range; the "unreleased" status goes in database_specific. A line proven not_affected gets no range.
  - references: the fix PR (type FIX), the origin PR (type WEB, when known), and each backport draft PR (type FIX) known for the fix's cells.
  - database_specific.sternway: per-line evidence paths, bisectLog path, origin, confirmed flags per range, unreleased lines, and the Sternway version.
- Honesty: if the origin is unknown or a range is unconfirmed, the record says so in details and database_specific, and never invents a version. If no line has a confirmed introduced version, `affected` keeps only the package and an empty `ranges` is NOT written; instead put the state in database_specific and say "affected versions unknown" in details. The record must still validate.
- Validation: vendor the official OSV schema from https://github.com/ossf/osv-schema (validation/schema.json at the v1.6.x tag) into src/advisory/schema/osv-schema-1.6.json, with a comment file or top-level note recording the source URL and commit SHA. Validate with ajv 8 and ajv-formats (both already installed as dependencies; do not install anything). Pick the Ajv class that matches the schema's $schema draft. An invalid record is a bug: throw with the ajv errors; never write it.

## Herald (src/crew/herald.ts)
- For a fix with a finished trace: build and validate the record, write runs/<night>/advisories/<pr>.osv.json (atomic write, stable key order, 2-space indent) and runs/<night>/advisories/<pr>.md: a five-line plain summary (what, origin, affected range per line, backports, "Draft advisory. Sternway never publishes; a maintainer reviews and files it.").
- Idempotent: writing the same content again changes nothing. The night calls the hook again when the set of backport PR URLs for that fix changes (store a fingerprint per fix in night state instead of the plain heralded list, migrating the old field), so references stay current.
- Never publishes anywhere: no network calls at all in this module.
- Log herald.written with the path and range count, or herald.skipped with the reason.
- Registrar: when <pr>.md exists for the cell's fix, include its summary in the draft PR body under an "Advisory draft" heading, with the relative path to the .osv.json. Update the body snapshot.

## Tests (vitest, no network)
- Schema-valid output for the trace fixture used by the Tracer tests (test/fixtures/trace-repo.ts), checked by the vendored schema.
- Unknown origin: valid record, no invented versions, details and database_specific say why.
- Unconfirmed range, not_affected line, unreleased line, and a leading "v" in tags.
- References include draft PRs; adding a PR changes the fingerprint and the night rewrites the record; same input twice writes nothing new.
- An invalid record throws and writes nothing (feed a broken record to the validator).
- Night integration with the real Herald behind the hook, using the existing night fakes.

Finish by running npm.cmd run lint, npm.cmd run typecheck and npm.cmd test on Windows (git tests outside the sandbox). If your sandbox refuses WSL, say so; I run the Linux suite. Run long commands in the foreground with enough timeout. Create no helper files in the repo outside what you ship. Do not commit; I review and commit.

Plan first, then build. Keep SonarQube checks passing, including in test fixtures: no binaries resolved through PATH by bare name (S4036), no .sort() without a compare function (S2871), no regexes with ambiguous repetition (S5852), no duplicated blocks, no nested template literals, no functions that always return the same value (S3516). Only erasable TypeScript (no parameter properties or enums; the lint rules enforce it). ≥80% coverage on new code. Never install anything from the `@omega` scope.
