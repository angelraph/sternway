# Sternway walkthrough: transcript

**0:00** This is a walkthrough of Sternway for maintainers who want to try it. We start on the landing page and open every screen of the Night Console in order.

**0:09** The landing page shows the last night at a glance: how many fixes were checked, which release lines still ship a bug, and what is waiting for a person. Every number is a link.

**0:21** The morning report is what you read with your coffee. Each fix has one line per release line: affected, not affected, backported, or unknown, with the test output behind it.

**0:34** The night page is the run log as a timeline. You can see each pass, each agent's step, and the moments the process was killed and resumed.

**0:44** Open a fix to see its whole story: where the Tracer looked for its origin, what the Surveyor proved on each line, and what Tirion wrote when a cherry pick did not apply.

**0:56** The lines page turns it around. For each supported release line, it lists the fixes that line still needs.

**1:04** Backport debt comes from the audit, which needs no model at all. It is the list of merged fixes that still ship broken somewhere, proven by their own tests.

**1:14** The bench page shows how Sternway scores on BackportBench and TraceBench, including the cases it could not solve.

**1:22** Verify explains how to check a committed night yourself, with one command and no tokens.

**1:29** The FAQ answers what maintainers ask first: what Sternway may touch, what it never does, and what it costs to run.

**1:38** To try it on your own project, clone the repo, install, and run the audit first. It needs no model and shows your backport debt in minutes. When you are ready, run a night.

**1:50** Sternway never merges. It does the homework, and leaves the decision to you.
