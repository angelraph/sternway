# Demo film

Two cuts, made from the real night and the live Night Console. Nothing in them is staged: every screen is the console built from `runs/`, every terminal is a recording of a real command.

| Cut | Length | For | Transcript | Captions |
|---|---|---|---|---|
| Judge | 2:41 | the Night Shift judges | [transcript](sternway-judge-transcript.md) | [SRT](sternway-judge.srt) |
| Walkthrough | 1:57 | maintainers who want to try it | [transcript](sternway-walkthrough-transcript.md) | [SRT](sternway-walkthrough.srt) |

What the judge cut shows, in order:

1. The problem: a fix lands on main and an older release line still ships the bug.
2. The landing page and the backport debt from `sternway audit` on fastify, a 70 minute run shown sped up.
3. The morning report, the night's timeline and one fix, including the two times Tirion found a line already handled the fix and made no change.
4. The plug test: the `kill -9` at 02:04 UTC during the Assayer's verify step, and the resume from the same step.
5. Tirion building Sternway from the prompts in [prompts/](../prompts/), and `sternway verify` checking the committed night.

The voice is a synthetic voice (Microsoft Edge text to speech). The film is rendered with Remotion from the clips and recordings; the source of every shot is kept with the film engine, outside this repository.
