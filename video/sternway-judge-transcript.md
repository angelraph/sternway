# Sternway: transcript

**0:00** A fix lands on main. Somewhere, an older release line still ships the same bug. Nobody knows which one, and the backport waits. Sternway works that out overnight, and shows its working.

**0:12** Projects like fastify support more than one release line. For every fix, someone has to ask: which lines have this bug, and who writes the backport when the cherry pick does not apply?

**0:25** This is the Night Console. It is a static site built from the night's own files, so every number here links back to evidence you can open.

**0:36** We pointed the audit at fastify. Twenty five recent fixes, two release lines. For each pair it runs the fix's own test on the line. Seventeen fixes still ship broken on an older line. Two full runs gave the same answer.

**0:53** Each verdict links to its test output. Unknown means unknown. We never guess.

**1:02** Then Sternway ran the night on those gaps. By morning there were ten draft pull requests on the fork, each with a passing SonarQube gate, and a short list of what needs a person.

**1:14** The timeline is the night as it happened. The Tracer looks for where each bug came from. On fastify it found no clean tag, so it says unknown instead of guessing. The Surveyor proves each line with the fix's own test, and when a cherry pick fails, Tirion writes the backport.

**1:33** Twice, Tirion found that a line already handled the fix. It made no change and wrote why. That empty change still passed our check, so we fixed the check the same morning. A person decides. Sternway never merges.

**1:51** We killed the night with kill minus nine while the Assayer was verifying a backport. We started it again. The log says resumed, from the verify step, for the same cell. Nothing finished ran twice.

**2:07** Tirion wrote all of Sternway, from build prompts that live in the repo. When SonarQube found something, Tirion fixed it in the open. The gate on main passes, with no open issues.

**2:20** You do not have to take our word for it. One command checks the committed night: six hours, every kill followed by a resume, one pull request per cell, every gate passed.

**2:35** Sternway. Every fix reaches every line that needs it, by morning.
