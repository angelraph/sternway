# Sternway

Sternway proves which supported release lines a merged fix actually needs, then carries the fix to those lines overnight. Tirion writes every change, Omega keeps the night going, and SonarQube decides what reaches a human.

> Work in progress. The specification is [docs/SPEC.md](docs/SPEC.md).

```sh
npm ci
npm run lint && npm run typecheck && npm test
npm run build && node dist/cli.js --help
```

Commands: `night`, `once --pr N [--line L]`, `bench`, `report`, `admit`.

Licensed under Apache-2.0 (see [LICENSE](LICENSE)).
