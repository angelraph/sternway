# P12c: commits must not depend on a global git identity

Build this now. It's a small fix; don't touch anything else.

CI fails `test/workflow/dry-run.test.ts` > "runs trace, expose, pick and resolve for real, stops at verify, and makes no GitHub write at all". On the GitHub runner, the cell's outcome is `error` with:

```
Committer identity unknown … fatal: empty ident name … not allowed
```

The runner has no global `user.name`/`user.email`, and a fresh VPS or a judge's clone may not either. Every git operation Sternway performs that creates a commit must work without a global identity:
- the cherry-pick in src/adapters/git.ts;
- trailer commits;
- bench replay commits;
- test fixtures' commits.

## Fix
1. Give every commit-creating git call an explicit, documented identity through the environment of that one child process: `GIT_AUTHOR_NAME`/`GIT_AUTHOR_EMAIL` and `GIT_COMMITTER_NAME`/`GIT_COMMITTER_EMAIL`.
   - Default: `Sternway <sternway@users.noreply.github.com>`.
   - Overridable through `.sternway.yml` (`git.identity`) or env.
   - A cherry-pick keeps the original author (`-x` provenance) and only sets the committer.
   - Don't write to any git config file.
2. Make the test helpers that create fixture commits independent of the global identity the same way.
3. Add a regression test that runs the dry-run path and a cherry-pick with `HOME` (and `XDG_CONFIG_HOME`, `GIT_CONFIG_GLOBAL=/dev/null` or a temp file) pointed at an empty config, and asserts it succeeds.

Run `npm run lint`, `npx tsc --noEmit` and `npx vitest run`; they stay green. Keep SonarQube clean: no S4036, no duplicated blocks, cognitive complexity under 15. Erasable TypeScript only. List the files you changed.
