# ⚓ Sternway: morning report, {{night}}

**{{opening}}**
<!-- two sentences written by the model from facts only, e.g.
"Good morning. 11 fixes from yesterday were checked against 5.x and 4.x: 7 cells were affected, 5 are carried over and waiting as draft PRs, 1 needs you." -->

## Where each bug came from
{{#origins}}- **#{{pr}}** {{title}}: introduced by [#{{originPr}}]({{originUrl}}) in **{{introducedIn}}** ({{probes}} bisect probes). Affected: {{ranges}}. [OSV record]({{osvPath}})
{{/origins}}
<!-- e.g. "#7343 stream payload after http2 close: introduced by #6911 in v5.1.0 (11 probes). Affected: >=5.1.0 <5.4.1 (5.x), 4.x not affected (test green on v4.29.1)." -->

## Which lines actually had the bug
| Fix | {{#lines}}{{.}} | {{/lines}}
|---|{{#lines}}---|{{/lines}}
{{#rows}}| [#{{pr}}]({{prUrl}}) {{title}} | {{#cells}}{{symbol}} {{link}} | {{/cells}}
{{/rows}}

✅ not affected (proof) · 🔴→🟢 backported, draft PR · ⛔ refused · ❓ couldn't prove either way

## What went wrong tonight
{{#incidents}}- {{time}}: {{text}}
{{/incidents}}
<!-- e.g.
- 03:12: process killed during Wright on sw-7343-5.x. 03:13: resumed at step resolve; same Tirion session; nothing redone; still 1 PR.
- 04:40: SonarQube gate failed for sw-7380-4.x (new code smell, cognitive complexity). Sent back to Tirion once; passed on the retry.
- sw-7287-4.x refused: FEATURE_ABSENT. lib/response-forwarding.js does not exist on 4.x.
-->

## Release-line health
| Line | SonarQube gate | Fixes behind main | Waiting for review |
|---|---|---|---|
{{#health}}| {{line}} | {{gate}} | {{behind}} | {{open}} |
{{/health}}

## How much to trust this
BackportBench: exposure agreement **{{bench.exposure}}**, behaviour match with maintainers' backports **{{bench.match}}**. Tonight's model cost: **${{cost}}**.

## One decision for you
{{decision}}

<sub>Sternway never merges. Every change was written by Tirion and checked by SonarQube against the branch it targets. Full log: runs/{{night}}/night-shift.log</sub>
