import type { ConsoleData, Run } from "../../scripts/console-data.js";
import { conditions } from "./evidence.js";
import { currentCells, newestFirst } from "./report.js";
import { Gate, Hint } from "./shared.js";
import type { PageProps } from "./routes.js";
import s from "./screens.module.css";

function Sparkline({ values }: { values: number[] }) {
  const max = Math.max(1, ...values);
  const points = values.map((value, i) => [4 + i * 104 / Math.max(1, values.length - 1), 20 - value * 16 / max]);
  return <svg width="112" height="24" role="img" aria-label={`Behind main, oldest first: ${values.join(", ")}`}>
    <polyline points={points.join(" ")} stroke="currentColor" strokeWidth="1.5" fill="none" />
    {points.map(([x, y]) => <circle key={x} cx={x} cy={y} r="2" fill="currentColor" />)}
  </svg>;
}

/**
 * Each line as of one run: every cell counted once in its state in that run or, failing that, in an older one, and the
 * gate as the newest of those runs read it. `older` is that run and every run before it, newest first.
 */
function snapshot(older: Run[]) {
  const [run] = older;
  const all = currentCells(older);
  return (run?.lines ?? []).map(line => {
    const list = all.filter(item => item.line === line);
    const gate = older.map(item => item.events.findLast(row => row.event === "line.health" && row.data.line === line))
      .find(row => row)?.data;
    const behind = list.filter(item => item.affected && item.state !== "backported").length;
    const drafts = list.filter(item => item.draft && item.draft.draft !== false).length;
    return { line, gate, behind, drafts, date: run?.date };
  });
}

export const LinesPage = ({ data, runs, search }: PageProps) =>
  data && <Lines data={data} runs={runs} selected={search.get("line")} />;

export function Lines({ data, runs, selected }: { data: ConsoleData; runs: Run[]; selected: string | null }) {
  const newest = newestFirst(runs);
  const snapshots = newest.flatMap((_, index) => snapshot(newest.slice(index)));
  return <><h1>Release lines</h1>
    {!data.lines.length ? <p>No release lines recorded.</p> : <div className={s.scroll}>
      <table aria-label="Release health"><thead><tr>
        {["Line", "SonarQube gate", "Behind main", "Trend", "Open drafts", "Last touched"].map(label => <th scope="col" key={label}>{label}</th>)}
      </tr></thead><tbody>{data.lines.map(line => {
        const history = snapshots.filter(row => row.line === line);
        const latest = history[0];
        const href = `#/lines?line=${encodeURIComponent(line)}`;
        return <tr key={line}><th scope="row"><a href={href} aria-current={selected === line ? "location" : undefined}><code>{line}</code> →</a></th>
          <td><Hint href={href} detail={conditions(latest?.gate)}><Gate gate={latest?.gate} line={latest && line} /></Hint></td>
          <td><code>{latest?.behind ?? "Not recorded"}</code></td>
          <td>{latest && <Sparkline values={history.map(row => row.behind).reverse()} />}</td>
          <td><code>{latest?.drafts ?? "Not recorded"}</code></td>
          <td>{latest && <a href={`#/night/${latest.date}`}><code>{latest.date}</code></a>}</td></tr>;
      })}</tbody></table></div>}
    {selected && <><h2>Nights touching <code>{selected}</code></h2>
      {data.nights.filter(night => night.lines.includes(selected)).map(({ date }) =>
        <a key={date} href={`#/night/${date}`}><code>{date}</code><span>View night →</span></a>)}
    </>}
  </>;
}
