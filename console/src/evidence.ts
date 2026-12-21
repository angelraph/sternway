import type { Cell, Entry } from "./report.js";

// Formatting for the console screens. Kept out of report.tsx, which the landing page ships in the first chunk.

export const clock = (ts: string) => new Date(ts).toISOString().slice(11, 19);
export function duration(ms: number) {
  const minutes = Math.floor(ms / 60000);
  return minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m ${Math.floor(ms / 1000) % 60}s`;
}

export function conditions(gate: Entry["data"] | undefined) {
  if (gate?.conditions?.length) return gate.conditions.map(item => `${item.metric}: ${item.status}`).join(" · ");
  return gate?.failedConditions === undefined ? "No conditions recorded" : `Failed conditions: ${gate.failedConditions}`;
}

export function evidence(cell: Cell) {
  const proof = cell.proof;
  if (proof) return `${proof.command ?? "Command unavailable"} · exit ${proof.exitCode ?? "unknown"} · ${proof.baseSha}`;
  return cell.rows.findLast(row => row.data.code)?.data.code ?? "No test evidence recorded";
}
