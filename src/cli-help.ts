// Usage text for `sternway --help` and `sternway <command> --help`. Every exit code listed here is one the command returns.

export type HelpTopic = "night" | "once" | "report" | "admit" | "bench" | "bench trace" | "bench pick" | "bench pick-advisories";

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
                            rebuild the morning report for a night (default:
                            the last one); never posts a second comment
  admit                     admit Tirion as a delegated code worker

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

Rebuilds the morning report (runs/<night>/morning-report.md) from the facts in
runs/<night>/night.jsonl. The issue comment is keyed by the night id, so a rerun
never posts a second comment.

Flags:
  --night D   the night to report (default: the last night in state/night.json)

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

export const COMMAND_HELP: Readonly<Record<HelpTopic, string>> = {
  night: NIGHT_HELP,
  once: ONCE_HELP,
  report: REPORT_HELP,
  admit: ADMIT_HELP,
  bench: BENCH_HELP,
  "bench trace": BENCH_TRACE_HELP,
  "bench pick": BENCH_PICK_HELP,
  "bench pick-advisories": BENCH_PICK_ADVISORIES_HELP,
};

export function isHelpTopic(topic: string): topic is HelpTopic {
  return Object.hasOwn(COMMAND_HELP, topic);
}
