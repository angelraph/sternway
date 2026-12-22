// Usage text for `sternway --help` and `sternway <command> --help`. Every exit code listed here is one the command returns.

export type HelpTopic = "night" | "once" | "report" | "admit" | "bench" | "bench trace" | "bench pick" | "bench pick-advisories" | "audit" | "verify";

const USAGE_ERROR = "  2  usage error: unknown command, unknown flag or a bad value (usage on stderr)";

/** The command's own exit codes, then the usage error every command shares. */
function exitCodes(codes: readonly string[]): string {
  return ["Exit codes:", ...codes.map((code) => "  " + code), USAGE_ERROR, ""].join("\n");
}

const ENV_NOTE = `Environment: PATIENT_REPO, GITHUB_TOKEN, SONAR_TOKEN and the provider key (see .env.example),
optional TIRION_PATH, OMEGA_PATH, STERNWAY_CONFIG (a local .sternway.yml), STERNWAY_SOURCE_REPO.
`;

export const USAGE = `Usage: sternway <command> [flags]
       sternway <command> --help    usage of one command
       sternway help <command>      the same

Commands:
  night [--hours H] [--every M]
                            run the overnight scheduler loop (flags override
                            schedule.nightHours and schedule.passEveryMin)
  once --pr N [--line L] [--dry-run [--state DIR]]
                            run one fix (optionally one line) end to end; with
                            --dry-run: trace, expose, pick and resolve only,
                            nothing published
  bench [--split report|dev|all] [--only ID]
                            run BackportBench over bench/cases.json (default
                            split: report)
  bench trace [--only ID]   run TraceBench over tracebench/cases.json
  bench pick --repo O/N --line L [--source B] [--hand 15] [--bot 5] [--none 5]
             [--dev 5] [--force]
                            build bench/cases.json from the GitHub API
  bench pick-advisories --repo O/N [--package P] [--source B] [--controls 5]
             [--force]      build tracebench/cases.json from the advisories
  report [--night YYYY-MM-DD]
                            rebuild a night's advisories and morning report
                            (default: the last one); no model, no GitHub write
  admit                     admit Tirion as a delegated code worker
  audit [--since REF|DATE] [--lines 5.x,4.x] [--limit N] [--only PR] [--queue]
                            prove which merged fixes still ship broken on the
                            supported lines (no model calls, nothing published)
  verify [runs/<night>] [--json]
                            check offline that a night happened as claimed

${exitCodes(["0  success", "1  the command failed; the reason is on stderr"])}`;

const NIGHT_HELP = `Usage: sternway night [--hours H] [--every M]

Runs the night: one pass every M minutes for H hours. A pass scans for newly merged
fixes, advances each fix's bisect, and moves each open cell (fix x line) by one
workflow run. Every step is checkpointed, so a killed night resumes at the same step.
SIGINT or SIGTERM finish the step in progress, then stop.

Flags:
  --hours H   length of the night in hours, decimals allowed (default: schedule.nightHours)
  --every M   minutes between passes, decimals allowed (default: schedule.passEveryMin)

Writes state/ (queue, checkpoints, journal) and runs/<night>/ (night.jsonl,
night-shift.log, evidence/, advisories/, morning-report.md).
${ENV_NOTE}
${exitCodes(["0  the night ended (or was stopped by a signal after the current step)", "1  setup or runtime error"])}`;

const ONCE_HELP = `Usage: sternway once --pr N [--line L] [--dry-run [--state DIR]]

Runs one merged fix now: scans for it if it is not queued yet, traces its origin to
the end, writes its advisory draft, then runs each of its cells (or only line L)
through one backport-cell run.

With --dry-run: reads the PR, traces it, then runs expose, pick and resolve for real
in a scratch clone under DIR (default: a new temp folder; never state/). Nothing is
pushed, no PR, comment or Omega receipt is made and SonarQube is not waited for
(verify reports "skipped in dry run"). GITHUB_TOKEN is optional (public reads; at
most two API calls). Prints one summary per cell.

Flags:
  --pr N       the merged fix PR number (required)
  --line L     only this release line, for example 5.x
  --dry-run    publish nothing (see above)
  --state DIR  the dry run's state folder (clones, checkpoints, runs/)

${ENV_NOTE}
Exit codes:
  0  every cell registered a draft PR or ended with a reason (dry run: it finished)
  1  an error, or no queued cell for the PR
  2  a cell is still waiting (for example on the SonarQube analysis), or a usage error
`;

const REPORT_HELP = `Usage: sternway report [--night YYYY-MM-DD]

Rebuilds runs/<night>/advisories/ and runs/<night>/morning-report.md from
runs/<night>/night.jsonl and the saved state/. It makes no model call, no GitHub
call and no comment, reads no SonarQube gate, and leaves night.jsonl as it is.
The report uses the plain summary. Links to fix and origin PRs use the upstream
key of the config.

Flags:
  --night D   the night to report (default: the last night in state/night.json)

Environment: PATIENT_REPO and STERNWAY_CONFIG (a local .sternway.yml) are enough; without
STERNWAY_CONFIG the config is read from the patient repo (needs GITHUB_TOKEN).

${exitCodes(["0  report written", "1  no such night, no run log, or a setup error"])}`;

const ADMIT_HELP = `Usage: sternway admit

Admits Tirion once as an Omega delegated code worker
(omega delegated-work code-worker-admit worker.manifest.json) and stores the result in
state/admission.json. The Wright refuses to run (WORKER_NOT_ADMITTED) until it passed.

Environment: optional TIRION_PATH and OMEGA_PATH (absolute paths; never looked up on PATH).

${exitCodes(["0  the admission kit passed", "1  the kit did not pass, or Tirion or Omega was not found"])}`;

const BENCH_HELP = `Usage: sternway bench [--split report|dev|all] [--only ID]
       sternway bench trace|pick|pick-advisories --help

Runs BackportBench: replays each case in bench/cases.json (a real backport) through
Sternway and scores it against what the maintainers did. Writes bench/results/ and
bench/RESULTS.md, every case included, failures too.

Flags:
  --split S   report (default; the cases that are reported), dev (the tuning set) or all
  --only ID   one case id, for example b-7343

${ENV_NOTE}
${exitCodes(["0  the bench ran and RESULTS.md was written", "1  no cases file, or a setup or runtime error"])}`;

const BENCH_TRACE_HELP = `Usage: sternway bench trace [--only ID]

Runs TraceBench: traces each fix in tracebench/cases.json to its origin and compares
the proven affected ranges with the published advisory (exact, tighter, wider, unknown).
Writes its summary into bench/RESULTS.md.

Flags:
  --only ID   one case id

${ENV_NOTE}
${exitCodes(["0  the bench ran and RESULTS.md was written", "1  no cases file, or a setup or runtime error"])}`;

const BENCH_PICK_HELP = `Usage: sternway bench pick --repo O/N --line L [--source B] [--hand 15] [--bot 5]
                          [--none 5] [--dev 5] [--force]

Builds bench/cases.json from the GitHub API (read-only): hand-made backports into
line L, bot-made ones as a control, merged fixes on the source branch that were never
backported, and a dev set kept apart for tuning.

Flags:
  --repo O/N    the repository, for example fastify/fastify (required)
  --line L      the release line, for example 5.x (required)
  --source B    the source branch (default: main)
  --hand N      hand-made backports (default: 15)
  --bot N       bot-made backports (default: 5)
  --none N      fixes that were never backported (default: 5)
  --dev N       cases kept aside as the dev set (default: 5)
  --force       overwrite an existing cases file

Environment: GITHUB_TOKEN.

${exitCodes(["0  cases written", "1  the cases file exists (pass --force), or a GitHub error"])}`;

const BENCH_PICK_ADVISORIES_HELP = `Usage: sternway bench pick-advisories --repo O/N [--package P] [--source B]
                                     [--controls 5] [--force]

Builds tracebench/cases.json from the repository's published security advisories
(read-only), plus control fixes merged in the last year.

Flags:
  --repo O/N      the repository (required)
  --package P     the npm package name (default: the repository name)
  --source B      the source branch (default: main)
  --controls N    control fixes without an advisory (default: 5)
  --force         overwrite an existing cases file

Environment: GITHUB_TOKEN.

${exitCodes(["0  cases written", "1  the cases file exists (pass --force), or a GitHub error"])}`;

const AUDIT_HELP = `Usage: sternway audit [--since REF|DATE] [--lines 5.x,4.x] [--limit N] [--only PR] [--queue]

Backport debt: for every fix merged into the source branch since --since and selected
by select, decides one status per supported line: backported (the fix commit, a
cherry-pick -x of it, a "(#N)" subject or a merged PR into the line naming it),
affected-not-backported (the fix's own tests fail on the line head), not-affected
(they pass) or unknown (no test, setup failed, cannot load: never a guess).
No model calls; it never pushes, comments or opens a PR. A killed audit resumes at
the next undone (fix x line) pair and never re-runs a finished one.

Flags:
  --since S     a ref or an ISO date (default: since in .sternway.yml)
  --lines L     comma-separated lines (default: lines in .sternway.yml)
  --limit N     only the newest N fixes
  --only PR     only this fix PR
  --queue       queue affected-not-backported pairs as cells for the next night

Writes state/audit/ (clone, plan, journal, worktrees) and runs/audit-<date>/
(audit.json, audit.md, audit.jsonl, evidence/).
${ENV_NOTE}GITHUB_TOKEN is optional here: without it fixes come from the clone's "(#N)"
subjects and merged backport PRs are not looked up.

${exitCodes(["0  audit.json and audit.md written (whatever they report)", "1  setup or runtime error (bad --since, a missing line branch, no such PR)"])}`;

const VERIFY_HELP = `Usage: sternway verify [runs/<night>] [--json]

Checks offline that a night happened as claimed, from committed files only
(night.jsonl, the snapshot runs/<night>/state/ when committed, bench/RESULTS.md):
  1 duration     first to last event 6 h or more, no gap over 3 pass intervals
  2 unattended   no event from a manual or interactive source
  3 resume       every crash or kill resumed at the same step, cell and Tirion
                 session, no finished step re-run (journal keys too)
  4 idempotence  exactly one PR per cell id (GitHub too when reachable)
  5 gates        no PR marked ready before its SonarQube gate OK; no merge
  6 integrity    every line parses, events in time order

Arguments and flags:
  runs/<night>  the night folder (default: the newest runs/<date>/ with a night.jsonl)
  --json        print the report as JSON instead of the table

Environment: optional PATIENT_REPO (owner/repo: read the PRs on GitHub) and GITHUB_TOKEN
(otherwise unauthenticated public reads); without PATIENT_REPO: "not checked online".

${exitCodes(["0  every required check passed", "1  a required check failed, or there is no night log to read"])}`;

export const COMMAND_HELP: Readonly<Record<HelpTopic, string>> = {
  night: NIGHT_HELP,
  once: ONCE_HELP,
  report: REPORT_HELP,
  admit: ADMIT_HELP,
  bench: BENCH_HELP,
  "bench trace": BENCH_TRACE_HELP,
  "bench pick": BENCH_PICK_HELP,
  "bench pick-advisories": BENCH_PICK_ADVISORIES_HELP,
  audit: AUDIT_HELP,
  verify: VERIFY_HELP,
};

export function isHelpTopic(topic: string): topic is HelpTopic {
  return Object.hasOwn(COMMAND_HELP, topic);
}
