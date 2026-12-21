import { useId, useState } from "react";
import type { ConsoleData } from "../../scripts/console-data.js";
import type { PageProps } from "./routes.js";
import s from "./screens.module.css";

type Run = ConsoleData["bench"][number];
type Case = Run["cases"][number];
type Cell = { value: string | number; glyph?: string; mono?: boolean };
const status = {
  ran: { value: "Ran", glyph: "●" }, error: { value: "Error", glyph: "×" }, not_run: { value: "Not run", glyph: "○" },
};
const results = {
  backported: { value: "Backported", glyph: "◧" }, not_affected: { value: "Not affected", glyph: "□" },
  refused: { value: "Refused", glyph: "⊘" }, needs_human: { value: "Needs human", glyph: "!" },
  unfinished: { value: "Unfinished", glyph: "○" },
};
const verdicts = {
  range_exact: { value: "Exact", glyph: "=" }, range_tighter_proven: { value: "Tighter proven", glyph: "<" },
  range_wider_proven: { value: "Wider proven", glyph: ">" }, unknown: { value: "Unknown", glyph: "⬚" },
};
const unchecked = { value: "Not checked", glyph: "○" };
const passed = { value: "Passed", glyph: "✓" };
const failed = { value: "Failed", glyph: "×" };
const code = (value: string | number) => ({ value, mono: true });

function check(value: boolean | undefined | null | "not_checked") {
  if (typeof value !== "boolean") return unchecked;
  return value ? passed : failed;
}

function agreement(row: Extract<Case, { sourcePr: number }>) {
  if (row.status !== "ran") return unchecked;
  return row.score.exposure_agrees ? { value: "Agrees", glyph: "✓" } : { value: "Disagrees", glyph: "×" };
}

function cells(row: Case): Record<string, Cell> & { Case: Cell } {
  const common = { Case: code(row.id), Status: status[row.status], Kind: { value: row.kind } };
  if ("fixPr" in row) {
    return {
      ...common, Fix: code(`#${row.fixPr}`), Advisory: code(row.advisoryId ?? "None"),
      Verdict: row.verdict ? verdicts[row.verdict] : check(row.controlPassed),
      Lines: code(row.lines.length), Commit: code(row.fixCommit.slice(0, 8)),
    };
  }
  return {
    ...common, Split: { value: row.split }, Source: code(`#${row.sourcePr}`), Line: code(row.line),
    Result: row.sternway ? results[row.sternway.result] : unchecked,
    Agreement: agreement(row),
    Tests: check(row.score.tests_green), Behaviour: check(row.score.behaviour_match), Gate: check(row.score.gate_ok),
    "Cost ($)": code(row.costUsd), Minutes: code(row.minutes),
  };
}

function summary({ headline, cases }: Run) {
  if (!headline) return <><code>{cases.length}</code> {cases.length === 1 ? "case" : "cases"} recorded. No final summary published.</>;
  if ("exposureAgreed" in headline) {
    return <><code>{headline.exposureAgreed} / {headline.cases}</code> exposure agreement across report cases.</>;
  }
  if (!headline.advisories) return <><code>{headline.controlsPassed} / {headline.controls}</code> controls passed.</>;
  return <><code>{headline.exact} / {headline.advisories}</code> advisory ranges reproduced exactly.</>;
}

const collator = new Intl.Collator("en", { numeric: true });
function compare(a: Cell, b: Cell) {
  if (typeof a.value === "number" && typeof b.value === "number") return a.value - b.value;
  return collator.compare(String(a.value), String(b.value));
}

function CaseTable({ run }: { run: Run }) {
  const id = useId();
  const [{ column, descending }, sort] = useState({ column: "Case", descending: false });
  const rows = run.cases.map(cells);
  const headers = Object.keys(rows[0] ?? {});
  rows.sort((a, b) => compare(a[column] ?? a.Case, b[column] ?? b.Case) * (descending ? -1 : 1));
  const direction = descending ? "descending" : "ascending";
  const arrow = descending ? "↓" : "↑";
  return <section>
    <h2 id={id}>{run.track === "bench" ? "BackportBench" : "TraceBench"} <code>{run.date}</code></h2>
    {!rows.length ? <p>No cases recorded.</p> : <>
      <p>{summary(run)}</p>
      <div className={s.scroll}>
        <table aria-labelledby={id}>
          <thead><tr>{headers.map(name => <th key={name} scope="col" aria-sort={name === column ? direction : undefined}>
            <button type="button" onClick={() => sort({ column: name, descending: column === name && !descending })}>
              {name} <span aria-hidden="true">{name === column ? arrow : "↕"}</span>
            </button>
          </th>)}</tr></thead>
          <tbody>{rows.map(row => <tr key={row.Case.value}>
            {Object.entries(row).map(([name, cell]) => <td key={name}>
              {cell.glyph && <span aria-hidden="true">{cell.glyph} </span>}
              {cell.mono ? <code>{cell.value}</code> : cell.value}
            </td>)}
          </tr>)}</tbody>
        </table>
      </div>
    </>}
  </section>;
}

export const BenchPage = ({ data }: PageProps) => data && <Bench bench={data.bench} />;

export function Bench({ bench }: { bench: ConsoleData["bench"] }) {
  return <>
    <h1>Bench</h1>
    {!bench.length && <p>No benchmark results published.</p>}
    {bench.map(run => <CaseTable key={run.track + run.date} run={run} />)}
  </>;
}
