# BackportBench: ground truth for Sternway

**Why:** Future AGI judges AI agents for a living. A published score against what real maintainers did is the strongest trust signal an entry can show, and it can't be faked.

## Corpus
Patient fork of `fastify/fastify` (MIT). Its merged PR history has 166 backports. Most are bot-made clean picks titled `[Backport 5.x] …`. The interesting ones were made **by hand** by maintainers, with titles like `… (backport #NNNN)`, and those are the conflicted cases.

## Picking cases (about 25)
1. List merged PRs into `5.x` (or the oldest supported line) whose title contains `backport`:
   `gh pr list -R fastify/fastify --state merged --base 5.x --search "backport in:title" --limit 200 --json number,title,author,mergeCommit,body`
2. For each, find the source PR (the `#NNNN` in the title or body) and its merge SHA on `main`.
3. Split them:
   - **Hand-made (conflicted):** the author is not `github-actions[bot]`. Take all of them, up to 15. Examples seen on 19 Dec: #7378 (source #7343), #7337 (#7287), #7347 (#7327), #7384 (#7380).
   - **Bot-made (clean):** take 5 as a control set.
   - **Not backported:** take 5 merged `fix:` PRs on `main` from the same period with **no** backport. These test whether Sternway's exposure proof agrees that they were not needed, or flags that they were.
4. For each backported case, `preBackportSha` is the first parent of the human backport's merge commit on the line.
5. Save to `bench/cases.json`:
```json
{"id":"b-7343","sourcePr":7343,"humanBackportPr":7378,"line":"5.x","preBackportSha":"<sha>","kind":"hand"}
```

## Metrics per case
| Metric | Definition |
|---|---|
| `exposure_agrees` | Sternway says `affected` where a human backported; `not_affected` where they didn't (or flags it with evidence) |
| `tests_green` | the fix's tests pass on Sternway's branch |
| `behaviour_match` | the **human backport's** tests also pass on Sternway's branch |
| `gate_ok` | SonarQube gate passes for Sternway's branch against the line |
| `size_ratio` | Sternway diff size ÷ human diff size (closer to 1 is better; >3 is a refusal) |
| `files_jaccard` | overlap of files touched |
| `cost_usd`, `minutes` | from Tirion result-json and timestamps |

**Headline numbers** for the README and the report: *exposure agreement x/25*, *behavioural match on hand-made backports y/15*, *median size ratio*, *median cost*. (x and y were placeholders in this plan; the measured numbers are in [bench/RESULTS.md](../bench/RESULTS.md).) Publish every case, failures included, in `bench/RESULTS.md`.

## Track 2: TraceBench (origin and affected ranges against published advisories)

This is the strongest number in the submission. **Sternway's proven affected ranges are checked against the ranges in fastify's real, published security advisories.**

1. Pull the advisories: `gh api /repos/fastify/fastify/security-advisories --paginate` (and the GitHub Advisory Database: `gh api "/advisories?ecosystem=npm&affects=fastify"`). Keep the ones whose fix PR or commit is linked and has a test.
2. For each: run `trace-fix` on the fix commit, and compare Sternway's `introduced` and `fixed` per line with the advisory's `vulnerable_version_range` / `patched_versions`.
3. Score:
   - `range_exact`: same introduced and fixed versions.
   - `range_tighter_proven`: Sternway's range is narrower **and** its evidence shows the test passing on the versions it excludes. This is the headline finding when it happens: *"the advisory over-reports affected versions; here is the proof."*
   - `range_wider_proven`: Sternway shows the test failing on versions the advisory left out, so users were told they were safe when they weren't. **Report these responsibly:** put them in the README as "possible advisory corrections" and, if you are confident, open a polite issue upstream after the hackathon. Never present them as attacks.
   - `unknown`: the test couldn't be run on old versions (bisect skips).
4. Add the bug-free control: 5 non-security fixes, where `trace-fix` must find a single origin commit whose PR touches the same files.

Headline example for the README: *"On N published fastify advisories, Sternway reproduced the affected range exactly in A, proved a tighter range in B, and found C where older versions are affected but not listed."*

## Honesty rules
- Do not tune prompts on the cases you report. Keep 5 cases aside as a dev set, tune on those, and report the other 20.
- Run the bench as part of a real night (it counts toward the 6-hour log), or as its own logged run.
