Follow-up to prompts/P4d-fix-tracer-linux.md. Commit d0304f1 fixed two of the three Linux failures. CI run (see `gh run list --limit 1`, then `gh run view <id> --log-failed`) still has one failure on ubuntu-latest:

test/workflow/trace-fix.test.ts > runTraceFix > "bisects to the commit that introduced the bug and derives the per-line ranges":
AssertionError: expected '# bad: [47cca2f9…' (the saved bisect.log) to contain 'first bad commit: [9e65edd0…'

So on Linux, with refs-based end detection, the saved bisect log does not contain git's "# first bad commit" line. Decide what is right: the bisect log is evidence that ships in the advisory, so after the Tracer finds the origin it should be self-describing on every platform. Either make the Tracer save the log only after git has written its conclusion, or append a clearly marked Sternway line stating the origin, whichever is honest and replay-safe (git bisect replay must still accept the file). Then make the test assert on that, not on git-version-specific text. Do not weaken what the test proves.

Also: SonarQube still reports typescript:S5852 (super-linear backtracking) on src/crew/surveyor.ts lines 45 and 46 after the earlier rewrite. Rewrite those two checks so no regex with ambiguous repetition is used at all (for example, trim each line and use startsWith, or a regex anchored without \s*/[^\S]* quantifiers), keeping the classifier tests passing.

Run the FULL test suite under Linux in WSL this time (~/sternway-linux, Node 22 is installed there via nvm; sync the working tree into it first), not only the tracer files, and on Windows: npm.cmd run lint, npm.cmd run typecheck, npm.cmd test (git tests outside the sandbox). Remove any helper scripts or folders you create inside the repo. Do not commit; I review and commit.
