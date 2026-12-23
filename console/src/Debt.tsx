import { useId, useState } from "react";
import type { ConsoleData } from "../../scripts/console-data.js";
import { clock } from "./evidence.js";
import { FixLink, type FixLinks } from "./fixLink.js";
import { repository, type State } from "./report.js";
import { Status } from "./shared.js";
import type { PageProps } from "./routes.js";
import s from "./screens.module.css";

type Audit = NonNullable<ConsoleData["audit"]>;
type Pair = Audit["fixes"][number];
type Verdict = Pair["status"];
const states: Record<Verdict, [State, string]> = {
  "affected-not-backported": ["affected", "Affected, not backported"],
  backported: ["backported", "Backported"],
  "not-affected": ["not_affected", "Not affected"],
  unknown: ["unknown", "Unknown"],
};
const verdicts = Object.keys(states) as Verdict[];
type Filter = Verdict | "all";

// audit.json holds a full commit SHA or a PR URL; show a short SHA or the PR number.
export function backportLabel(ref: string) {
  const number = ref.startsWith("https://") ? ref.split("/").at(-1) : undefined;
  return number ? `#${number}` : ref.slice(0, 7);
}

function Pairing({ audit, pair, shown }: { audit: Audit; pair: Pair | undefined; shown: boolean }) {
  if (!pair) return <small className={s.muted}>Not audited</small>;
  if (!shown) return <small className={s.muted}>Filtered out</small>;
  const [state, label] = states[pair.status];
  return <a href={`${repository}/blob/main/${audit.dir}/${pair.evidence}`} title={`Evidence for #${pair.pr} on ${pair.line}`}>
    <Status state={state} label={label} />{pair.backportRef && <code>{backportLabel(pair.backportRef)}</code>}
  </a>;
}

function Filters({ audit, filter, choose }: { audit: Audit; filter: Filter; choose: (value: Filter) => void }) {
  const name = useId();
  const options: Filter[] = ["all", ...verdicts];
  return <fieldset className={s.filters}>
    <legend>Filter by status</legend>
    {options.map(value => <label key={value}>
      <input type="radio" name={name} value={value} checked={filter === value} onChange={() => choose(value)} />
      {value === "all" ? "All" : <Status state={states[value][0]} label={states[value][1]} />}
      <code>{audit.fixes.filter(pair => value === "all" || pair.status === value).length}</code>
    </label>)}
  </fieldset>;
}

function Matrix({ audit, filter, links }: { audit: Audit; filter: Filter; links: FixLinks | undefined }) {
  const lines = [...new Set([...audit.lines, ...audit.fixes.map(pair => pair.line)])];
  const fixes = [...new Map(audit.fixes.map(pair => [pair.pr, pair.title])).entries()];
  const shown = (pair: Pair) => filter === "all" || pair.status === filter;
  const rows = fixes.filter(([pr]) => audit.fixes.some(pair => pair.pr === pr && shown(pair)));
  if (!rows.length) return <p className={s.quiet}>No fix and line pair has this status.</p>;
  return <div className={s.scroll}><table aria-label="Backport debt by fix and line">
    <thead><tr><th scope="col">Fix</th>{lines.map(line => <th key={line} scope="col"><code>{line}</code></th>)}</tr></thead>
    <tbody>{rows.map(([pr, title]) => <tr key={pr}>
      <th scope="row"><FixLink links={links} repo={audit.upstream ?? audit.repo} number={pr} /><small className={s.title}>{title}</small></th>
      {lines.map(line => {
        const pair = audit.fixes.find(item => item.pr === pr && item.line === line);
        return <td key={line}><Pairing audit={audit} pair={pair} shown={!pair || shown(pair)} /></td>;
      })}
    </tr>)}</tbody>
  </table></div>;
}

export const DebtPage = ({ data }: PageProps) => data && <Debt audit={data.audit} links={data.links} />;

export function Debt({ audit, links }: { audit: ConsoleData["audit"]; links?: FixLinks }) {
  const [filter, choose] = useState<Filter>("all");
  if (!audit) {
    return <><h1>Backport debt</h1>
      <p className={s.quiet}>No audit has been published yet. Run <code>sternway audit</code> in the project, commit
        its <code>runs/audit-&lt;date&gt;/</code> folder, and the next console build shows which merged fixes still ship on
        older release lines.</p></>;
  }
  const debt = audit.fixes.filter(pair => pair.status === "affected-not-backported");
  const fixes = new Set(debt.map(pair => pair.pr)).size;
  return <><h1>Backport debt</h1>
    <p className={s.lead}><code>{debt.length}</code> affected, never backported
      <small className={s.muted}>fix and line pairs, across <code>{fixes}</code> {fixes === 1 ? "fix" : "fixes"}, proved by
        their own tests</small></p>
    <p className={s.quiet}><code>{audit.repo}</code> · fixes merged since <code>{audit.since}</code> · audited
      {" "}<code>{audit.generatedAt.slice(0, 10)} {clock(audit.generatedAt).slice(0, 5)} UTC</code></p>
    {audit.fixes.length ? <><Filters audit={audit} filter={filter} choose={choose} /><Matrix audit={audit} filter={filter} links={links} /></>
      : <p className={s.quiet}>The audit found no merged fixes since <code>{audit.since}</code>.</p>}
  </>;
}
