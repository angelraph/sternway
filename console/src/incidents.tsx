import { Fragment, type ReactNode } from "react";
import type { Run } from "../../scripts/console-data.js";
import { clock } from "./evidence.js";
import { refusalReason, traceReasons } from "./refusals.js";
import { plural, type Cell, type Entry } from "./report.js";
import s from "./screens.module.css";

/** One row of "What went wrong": a sentence, and the times, fixes or cells it covers. */
interface Item { key: string; text: ReactNode; marks: { key: string; node: ReactNode }[] }

const newest = (a: Entry, b: Entry) => b.ts.localeCompare(a.ts);
const fixOf = (id: string) => Number(id.split("-")[1]);
const cellOf = (row: Entry) => row.cell ?? row.data.cell;
const fixLink = (fix: number, label: string) => <a href={`#/fix/${fix}`}><code>{label}</code></a>;

/** The times of events, newest first. */
const times = (rows: Entry[]) => rows.toSorted(newest).map((row, index) => ({ key: `${row.ts}:${index}`, node: <code>{clock(row.ts)}</code> }));

function restarts(run: Run): Item[] {
  // A restart is a process-level resume. A resume with a cell is one step picked up in flight.
  const resumed = run.events.filter(row => row.event === "process.resumed" && !cellOf(row));
  const killed = run.events.filter(row => row.event === "process.killed");
  const items: Item[] = [];
  if (resumed.length) {
    items.push({ key: "restarts", marks: times(resumed), text: `Restarted ${plural(resumed.length, "time")} (kill -9 or deploy); ${
      resumed.length === 1 ? "it" : "each"} resumed from its checkpoint.` });
  }
  if (killed.length) items.push({ key: "killed", marks: times(killed), text: `The process was killed ${plural(killed.length, "time")}.` });
  return items;
}

/** The trace: a fix whose origin could not be found carries a reason code and no cell. */
function traces(run: Run): Item[] {
  const byCode = new Map<string, Map<number | string, Entry>>();
  for (const row of run.events) {
    const code = row.data.code;
    if (!code || code === "NOT_AFFECTED" || cellOf(row)) continue;
    const fixes = byCode.get(code) ?? new Map<number | string, Entry>();
    fixes.set(row.data.pr ?? row.ts, row);
    byCode.set(code, fixes);
  }
  return [...byCode].map(([code, fixes]) => {
    const reason = traceReasons[code] ?? `ended with ${code.toLowerCase().replaceAll("_", " ")}`;
    return { key: `trace:${code}`, text: `${plural(fixes.size, "fix", "fixes")} ${reason} (${code}), so ${fixes.size === 1 ? "its" : "their"} origin is unknown.`,
      marks: [...fixes.values()].sort(newest).map(row => ({ key: row.ts, node: row.data.pr ? fixLink(row.data.pr, `#${row.data.pr}`) : <code>{clock(row.ts)}</code> })) };
  });
}

export const refusedCells = (list: Cell[]) => list.filter(item => item.state === "refused" || item.state === "unknown");

/** The code a refused cell was logged with. An unknown exposure without a code is EXPOSURE_UNKNOWN; otherwise no code. */
export const refusalCode = (item: Cell) => item.rows.findLast(row => row.data.code && row.data.code !== "NOT_AFFECTED")?.data.code
  ?? (item.state === "unknown" ? "EXPOSURE_UNKNOWN" : "");

function refusals(list: Cell[]): Item[] {
  const byCode = new Map<string, Cell[]>();
  for (const item of refusedCells(list)) {
    const code = refusalCode(item);
    byCode.set(code, [...(byCode.get(code) ?? []), item]);
  }
  return [...byCode].map(([code, group]) => ({ key: `refused:${code}`,
    text: `Refused ${plural(group.length, "cell")}: ${code ? code + ", " : ""}${refusalReason(code)}.`,
    marks: group.sort((a, b) => b.time - a.time).map(item => ({ key: item.id, node: fixLink(item.fix, item.id) })) }));
}

function cellErrors(run: Run, list: Cell[]): Item[] {
  const refused = new Set(refusedCells(list).map(item => item.id));
  const byCell = new Map<string, Entry[]>();
  for (const row of run.events) {
    const id = cellOf(row);
    if (row.event === "cell.error" && id) byCell.set(id, [...(byCell.get(id) ?? []), row]);
  }
  return [...byCell].map(([id, rows]) => ({ key: `errors:${id}`, marks: times(rows),
    text: <>{fixLink(fixOf(id), id)} failed {plural(rows.length, "time")}{refused.has(id) && " before it was refused"}.</> }))
    .sort((a, b) => b.marks.length - a.marks.length || a.key.localeCompare(b.key));
}

function late(run: Run): Item[] {
  const rows = run.events.filter(row => row.event === "pass.late");
  if (!rows.length) return [];
  const worst = Math.max(...rows.map(row => row.data.lateByMs ?? 0));
  const minutes = worst ? `${rows.length === 1 ? "by" : "the latest by"} ${Math.round(worst / 60000)} min` : "";
  const started = rows.length === 1 ? "1 pass started late" : `${rows.length} passes started late`;
  return [{ key: "late", marks: times(rows), text: `${started}${minutes ? ", " + minutes : ""}.` }];
}

/** Anything else that went wrong, in plain words: errors outside a cell, and a failed SonarQube gate on a line. */
function others(run: Run): Item[] {
  const errors = run.events.filter(row => row.event.endsWith(".error") && !(row.event === "cell.error" && cellOf(row)));
  const items: Item[] = errors.length
    ? [{ key: "errors", marks: times(errors), text: `Hit ${plural(errors.length, "error")} outside any single cell.` }] : [];
  for (const row of run.events.filter(item => item.event === "line.health" && item.data.status === "ERROR")) {
    items.push({ key: `gate:${row.ts}`, marks: times([row]), text: `The SonarQube gate failed on ${row.data.line ?? "a line"}.` });
  }
  return items;
}

/** The grouped list: one row per kind, in plain sentences, newest first inside a kind. */
export const incidents = (run: Run, list: Cell[]): Item[] =>
  [...restarts(run), ...traces(run), ...refusals(list), ...cellErrors(run, list), ...late(run), ...others(run)];

export function Incidents({ run, list }: { run: Run; list: Cell[] }) {
  const items = incidents(run, list);
  if (!items.length) return <p>No incidents recorded.</p>;
  return <ul className={s.incidents}>{items.map(item => <li key={item.key}>
    <span>● {item.text}</span>
    {item.marks.map(mark => <Fragment key={mark.key}>{mark.node}</Fragment>)}
  </li>)}</ul>;
}
