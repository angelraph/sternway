# Vendored OSV schema

`osv-schema-1.6.json` is the official OSV JSON schema, copied unmodified from the `ossf/osv-schema` repository:

- Source: https://github.com/ossf/osv-schema/blob/v1.6.7/validation/schema.json
- Tag: `v1.6.7` (the newest `v1.6.x` tag when vendored, 2026-12-20)
- Commit: `ed713ef6511fa4113c89e25ea5e3da5291c6f05d`
- Raw URL fetched: https://raw.githubusercontent.com/ossf/osv-schema/ed713ef6511fa4113c89e25ea5e3da5291c6f05d/validation/schema.json
- `$schema`: JSON Schema draft 2020-12, so `src/advisory/osv.ts` validates with ajv's `Ajv2020` class plus `ajv-formats`.

One rule is widened in memory by `osv.ts`, never in this file: the schema's `$defs.prefix` lists the home databases
allowed to assign ids (GHSA, CVE, ...). A Sternway draft is not in any of them yet, so `STERNWAY-` ids are accepted as
an alternative (`anyOf`). The database that files the advisory assigns its own id. Every other rule applies unchanged.
