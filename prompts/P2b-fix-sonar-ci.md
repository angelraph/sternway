SonarQube Cloud fails the quality gate on main (security rating on new code) because of two vulnerabilities in .github/workflows/ci.yml:

1. Line 26: Omitting "--ignore-scripts" allows lifecycle scripts to run during package installation.
2. Line 34: Use full commit SHA hash for this dependency.

Fix both in .github/workflows/ci.yml:
- Install with `npm ci --ignore-scripts`. Check that lint, typecheck and tests still work without install scripts (none of our dependencies should need them; if one does, say which).
- Pin every third-party action (actions/checkout, actions/setup-node, SonarSource/sonarqube-scan-action, and any other) to a full 40-character commit SHA, with the version tag in a trailing comment, e.g. `uses: actions/checkout@<sha> # v4.2.2`. Look up the real SHAs for the latest release tags with `git ls-remote` (network is allowed); do not invent them.
- While there, set `permissions: contents: read` at workflow level if it is not set.

Run npm run lint, npm run typecheck and npm test. Do not commit; I review and commit.
Keep SonarQube checks passing.
