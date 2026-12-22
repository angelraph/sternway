import type { ConsoleData, Run } from "../../scripts/console-data.js";
import { duration } from "./evidence.js";
import { cells } from "./report.js";
import type { PageProps } from "./routes.js";
import s from "./screens.module.css";

/** What one night's log says, or nothing when the log was not published. */
export function summary(run: Run | undefined) {
  if (!run) return undefined;
  const times = run.events.map(row => Date.parse(row.ts)).sort((a, b) => a - b);
  const list = cells(run);
  const gates = list.map(item => item.gate?.status).filter(status => status === "OK" || status === "ERROR");
  return {
    length: times.length ? duration((times.at(-1) ?? 0) - (times[0] ?? 0)) : undefined,
    crashes: run.events.filter(row => row.event === "process.killed").length,
    drafts: list.filter(item => item.draft).length,
    passed: gates.filter(status => status === "OK").length,
    failed: gates.filter(status => status === "ERROR").length,
  };
}

export const NightsPage = ({ data, runs }: PageProps) => data && <Nights data={data} runs={runs} />;

/** `#/nights`: every committed night, newest first. */
export function Nights({ data, runs }: { data: ConsoleData; runs: Run[] }) {
  return <><h1>Nights</h1>
    {!data.nights.length ? <p>No nights recorded yet. The first published run will appear here.</p> : <div className={s.scroll}>
      <table aria-label="Every night, newest first"><thead><tr>
        {["Night", "Duration", "Crashes", "Resumes", "PRs drafted", "SonarQube gates"].map(label => <th scope="col" key={label}>{label}</th>)}
      </tr></thead><tbody>{data.nights.map(night => {
        const facts = summary(runs.find(run => run.date === night.date));
        return <tr key={night.date}>
          <th scope="row"><a href={`#/night/${night.date}`}><code>{night.date}</code> →</a>
            {night.short && <small> short run, {night.hours} h</small>}</th>
          <td><code>{facts?.length ?? "Not recorded"}</code></td>
          <td><code>{facts?.crashes ?? "Not recorded"}</code></td>
          <td><code>{night.resumes}</code></td>
          <td><code>{facts?.drafts ?? "Not recorded"}</code></td>
          <td>{facts ? <code>{facts.passed} passed · {facts.failed} failed</code> : <code>Not recorded</code>}</td>
        </tr>;
      })}</tbody></table></div>}
  </>;
}
