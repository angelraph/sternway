// audit.md: the human report of `sternway audit`. Pure; every number comes from the rows of audit.json.
import type { AuditFile, AuditRow, AuditStatus } from "./audit.js";

const STATUS_ORDER: readonly AuditStatus[] = ["affected-not-backported", "backported", "not-affected", "unknown"];
const STATUS_LABEL: Record<AuditStatus, string> = {
  "affected-not-backported": "affected, not backported",
  backported: "backported",
  "not-affected": "not affected",
  unknown: "unknown",
};

function byVersion(a: string, b: string): number {
  return a.localeCompare(b, "en", { numeric: true });
}

function cellText(text: string): string {
  return text.replaceAll("|", String.raw`\|`).replaceAll("\n", " ");
}

function plural(count: number, one: string, many: string): string {
  return String(count) + " " + (count === 1 ? one : many);
}

/** "N fixes still ship broken on 4.x/5.x (proved by their own tests)". */
export function auditHeadline(file: Pick<AuditFile, "fixes" | "lines">): string {
  const broken = file.fixes.filter((row) => row.status === "affected-not-backported");
  const fixes = new Set(broken.map((row) => row.pr));
  if (fixes.size === 0) {
    return "No fix still ships broken on " + [...file.lines].sort(byVersion).join("/") + " (proved by their own tests)";
  }
  const lines = [...new Set(broken.map((row) => row.line))].sort(byVersion).join("/");
  const verb = fixes.size === 1 ? " still ships" : " still ship";
  return plural(fixes.size, "fix", "fixes") + verb + " broken on " + lines + " (proved by their own tests)";
}

export function statusCounts(rows: readonly AuditRow[]): Record<AuditStatus, number> {
  const counts: Record<AuditStatus, number> = { "affected-not-backported": 0, backported: 0, "not-affected": 0, unknown: 0 };
  for (const row of rows) counts[row.status]++;
  return counts;
}

function pairCell(row: AuditRow | undefined): string {
  if (row === undefined) return "-";
  const link = "[" + STATUS_LABEL[row.status] + "](" + row.evidence + ")";
  if (row.backportRef === undefined) return link;
  const ref = row.backportRef.startsWith("http") ? row.backportRef : "`" + row.backportRef.slice(0, 12) + "`";
  return link + " " + ref;
}

function matrix(file: AuditFile): string[] {
  const prs = [...new Set(file.fixes.map((row) => row.pr))];
  const out = ["| Fix | " + file.lines.join(" | ") + " |", "|---|" + file.lines.map(() => "---|").join("")];
  for (const pr of prs) {
    const rows = file.fixes.filter((row) => row.pr === pr);
    const title = cellText(rows[0]?.title ?? "");
    const cells = file.lines.map((line) => pairCell(rows.find((row) => row.line === line)));
    out.push("| #" + String(pr) + " " + title + " | " + cells.join(" | ") + " |");
  }
  return out;
}

export function auditMarkdown(file: AuditFile): string {
  const counts = statusCounts(file.fixes);
  const fixCount = new Set(file.fixes.map((row) => row.pr)).size;
  const out = [
    "# Backport debt: " + file.repo,
    "",
    "**" + auditHeadline(file) + ".**",
    "",
    plural(fixCount, "fix", "fixes") + " merged since " + file.since + " (" + file.sinceIso + ") x " + plural(file.lines.length, "line", "lines") + " = " + plural(file.fixes.length, "pair", "pairs") + ". Generated " + file.generatedAt + ".",
  ];
  if (counts.unknown > 0) out.push("", plural(counts.unknown, "pair", "pairs") + " could not be proven either way (unknown) and are not counted as broken.");
  if (file.fixes.length > 0) out.push("", ...matrix(file));
  out.push("", "## Counts", "", "| Status | Pairs |", "|---|---|", ...STATUS_ORDER.map((status) => "| " + STATUS_LABEL[status] + " | " + String(counts[status]) + " |"));
  if (file.notes.length > 0) out.push("", "## Notes", "", ...file.notes.map((note) => "- " + note));
  out.push("", "Each status links to its evidence: the test run (expose.json) or the backport found (backport.json). The audit made no model call, pushed nothing and opened no PR.", "");
  return out.join("\n");
}
