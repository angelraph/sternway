Build this now: a small plain-text cleanup across Sternway's output and screens.

Sternway's reports, PR bodies and console should read like a person wrote them. Remove every em dash (U+2014), en dash (U+2013) and every `---` line from product code and its tests:

1. console/src (Bench.tsx, Fix.tsx, Lines.tsx, Morning.tsx and any other screen): where a dash stands for an empty value, show a plain word instead: "none" for a missing advisory id or draft PR, "0" or "none" for counts that are not known yet (pick whichever reads true), and "Not scanned" on its own for an unscanned matrix cell. Keep the glyph plus label rule from docs/DESIGN.md.
2. src/report/morning-report.ts: an empty matrix cell becomes "not scanned" instead of "–". Update test/crew/purser.test.ts to match.
3. The Registrar's draft PR body ends with a `---` separator line before "Sternway never merges. A maintainer decides." Drop the separator and keep one blank line. Update the snapshot in test/crew/__snapshots__/registrar.test.ts.snap by running the test with -u, then read the new snapshot to check it.
4. Search src, console/src, scripts and test for any remaining U+2014, U+2013 or `---` lines in strings users see, and fix them the same way. Leave package-lock.json and vendored schemas alone.

5. The repository now presents itself like a product: a `media/` folder (console screenshots and the film thumbnail), a `video/` folder (the demo film's script, transcript and sources), and three top-level documents, `SUBMISSION.md`, `AGENTS.md` and `AUDIT.md`. They already exist. Add all five to the TRACKED allowlist in test/repo-hygiene.test.ts, keeping it sorted the way it is.

Then run eslint, tsc --noEmit and the tests you changed. Do not git commit or push. Keep SonarQube checks passing: no binaries by bare name through PATH (S4036), no sort without a compare function (S2871), no regexes with ambiguous repetition (S5852), no duplicated blocks.
