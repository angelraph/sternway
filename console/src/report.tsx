import type { Run } from "../../scripts/console-data.js";

export type Entry = Run["events"][number];
/** Sternway's own repository: the night logs and audit evidence are committed under runs/. */
export const repository = "https://github.com/angelraph/sternway";
export type State = "affected" | "backported" | "not_affected" | "refused" | "unknown";

function outcome(row: Entry): State | undefined {
  if (row.event === "step.pr" || (row.step === "register" && row.data.pr)) return "backported";
  if (row.data.exposure) return row.data.exposure;
  if (["pilot.refuse", "step.refused"].includes(row.event) || row.data.code) return "refused";
  return undefined;
}

function cellReport(run: Run, id: string, rows: Entry[]) {
  const [, number, ...parts] = id.split("-");
  const proof = run.proofs.find(item => item.cellId === id);
  const resolved = rows.findLast(row => outcome(row));
  const state = (resolved && outcome(resolved)) ?? proof?.classification ?? "unknown";
  const draft = rows.findLast(row => row.event === "step.pr" && row.data.number)?.data;
  const gate = rows.findLast(row => row.event === "step.gate" && row.agent !== "Registrar")?.data;
  const affected = state === "backported" || proof?.classification === "affected" || rows.some(row => row.data.exposure === "affected");
  return { id, fix: Number(number), line: parts.join("-"), rows, proof, state, draft, gate, affected,
    time: Date.parse((resolved ?? rows.at(-1))?.ts ?? run.date),
    needs: state === "unknown" || state === "refused" };
}
export type Cell = ReturnType<typeof cellReport>;

/** The fix's own test gave a verdict on this line: affected (backported or not) or not affected. */
export const proven = (cell: Cell) => cell.affected || cell.state === "not_affected" || cell.proof?.classification === "not_affected";

export const plural = (count: number, one: string, many = one + "s") => `${count} ${count === 1 ? one : many}`;

export function cells(run: Run) {
  const grouped = new Map<string, Entry[]>();
  for (const row of run.events) {
    const ids = Array.isArray(row.data.newCells) ? row.data.newCells : [];
    for (const id of ids) if (!grouped.has(id)) grouped.set(id, []);
    const id = row.cell ?? row.data.cell;
    if (id) {
      const list = grouped.get(id) ?? [];
      list.push(row);
      grouped.set(id, list);
    }
  }
  return [...grouped].map(([id, rows]) => cellReport(run, id, rows))
    .filter(item => run.lines.includes(item.line)).sort((a, b) => a.time - b.time);
}
