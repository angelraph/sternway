// Morning report (docs/MORNING_REPORT_TEMPLATE.md) rendered from night facts. Pure: every number, symbol, link and
// time comes from the facts; the model (or its deterministic fallback) supplies only the opening and the decision.
import { posix } from "node:path";
import { SYMBOLS, type LineHealthFact, type MatrixRow, type OriginFact, type ReportFacts } from "./matrix.js";

export interface ReportText {
  /** At most two sentences. */
  opening: string;
  /** One sentence. */
  decision: string;
}

/** Keeps a title from breaking a table row or a link. */
function escapeCell(value: string): string {
  return value.replaceAll("|", String.raw`\|`).replaceAll("\n", " ");
}

/**
 * A file link as GitHub resolves it from the report: relative to the report's own folder runs/<night>. Facts hold
 * repository-relative paths ("runs/2026-12-21/advisories/6929.osv.json"); web links and absolute paths pass through.
 */
export function reportLink(path: string, night: string): string {
  const clean = path.replaceAll("\\", "/");
  if (clean.includes("://") || clean.startsWith("/")) return clean;
  return posix.relative(posix.join("runs", night), posix.normalize(clean));
}

function originLine(origin: OriginFact, night: string): string {
  const head = `- **#${origin.pr}** ${escapeCell(origin.title)}: `;
  const probes = `(${origin.probes} bisect probes)`;
  let source: string;
  if ("unknown" in origin.origin) {
    source = `origin unknown, ${origin.origin.unknown} ${probes}`;
  } else {
    const by = origin.origin.pr === undefined ? `commit \`${origin.origin.sha.slice(0, 7)}\`` : `[#${origin.origin.pr}](${origin.origin.url ?? ""})`;
    const release = origin.origin.introducedIn === undefined ? "before any release" : `in **${origin.origin.introducedIn}**`;
    source = `introduced by ${by} ${release} ${probes}`;
  }
  return `${head}${source}. Affected: ${origin.ranges}. [OSV record](${reportLink(origin.osvPath, night)})`;
}

function originsSection(facts: ReportFacts): string[] {
  if (facts.origins.length === 0) return ["No bug origins were traced tonight."];
  return facts.origins.map((origin) => originLine(origin, facts.night));
}

function matrixRow(row: MatrixRow, lines: readonly string[], night: string): string {
  const cells = lines.map((line) => {
    const cell = row.cells[line];
    return cell === undefined ? "not scanned" : `${cell.symbol} [${cell.link.text}](${reportLink(cell.link.url, night)})`;
  });
  return `| [#${row.pr}](${row.prUrl}) ${escapeCell(row.title)} | ${cells.join(" | ")} |`;
}

function matrixSection(facts: ReportFacts): string[] {
  if (facts.matrix.length === 0) {
    const { passes, heartbeats } = facts.counts;
    return [`No fixes merged since the last night. ${passes} ${passes === 1 ? "pass" : "passes"} ran, ${heartbeats} of them heartbeats with nothing to do.`];
  }
  return [
    `| Fix | ${facts.lines.join(" | ")} |`,
    `|---|${facts.lines.map(() => "---|").join("")}`,
    ...facts.matrix.map((row) => matrixRow(row, facts.lines, facts.night)),
    "",
    `${SYMBOLS.not_affected} not affected (proof) · ${SYMBOLS.backported} backported, draft PR · ${SYMBOLS.refused} refused · ${SYMBOLS.unknown} couldn't prove either way · ${SYMBOLS.waiting} still waiting`,
  ];
}

function incidentsSection(facts: ReportFacts): string[] {
  if (facts.incidents.length === 0) return ["Nothing went wrong tonight."];
  return facts.incidents.map((incident) => `- ${incident.time}: ${incident.text}`);
}

function gateText(health: LineHealthFact): string {
  return health.detail === undefined ? health.gate : `${health.gate} (${health.detail})`;
}

function healthSection(facts: ReportFacts): string[] {
  return ["| Line | SonarQube gate | Fixes behind main | Waiting for review |", "|---|---|---|---|", ...facts.health.map((h) => `| ${h.line} | ${gateText(h)} | ${h.behind} | ${h.open} |`)];
}

function trustLine(facts: ReportFacts): string {
  const cost = `Tonight's model cost: **$${facts.costUsd.toFixed(2)}**.`;
  if (facts.bench === "not run tonight") return `BackportBench: **not run tonight**. ${cost}`;
  return `BackportBench: exposure agreement **${facts.bench.exposure}**, behaviour match with maintainers' backports **${facts.bench.match}**. ${cost}`;
}

/** The report in the template's structure. */
export function renderMorningReport(facts: ReportFacts, text: ReportText): string {
  return [
    `# ⚓ Sternway: morning report, ${facts.night}`,
    "",
    `**${text.opening}**`,
    "",
    "## Where each bug came from",
    ...originsSection(facts),
    "",
    "## Which lines actually had the bug",
    ...matrixSection(facts),
    "",
    "## What went wrong tonight",
    ...incidentsSection(facts),
    "",
    "## Release-line health",
    ...healthSection(facts),
    "",
    "## How much to trust this",
    trustLine(facts),
    "",
    "## One decision for you",
    text.decision,
    "",
    `<sub>Sternway never merges. Every change was written by Tirion and checked by SonarQube against the branch it targets. Full log: runs/${facts.night}/night-shift.log</sub>`,
    "",
  ].join("\n");
}
