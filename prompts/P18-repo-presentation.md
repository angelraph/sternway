P18: the repository's presentation files.

The repository now has four new top-level entries, written by Claude: AUDIT.md (the internal review), SUBMISSION.md (the Night Shift submission), media/ (screenshots used in the README) and video/ (the demo film's script, transcript and the source of every shot).

Build this now:
1. Add "AUDIT.md", "SUBMISSION.md", "media" and "video" to the TRACKED list in test/repo-hygiene.test.ts, in alphabetical order with the rest. Change nothing else in that test.
2. Run npx vitest run test/repo-hygiene.test.ts and confirm both tests pass.
3. Run npm run lint and npm run typecheck.
Do not git commit or push.
