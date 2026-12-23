import type { ConsoleData, Run } from "../../scripts/console-data.js";
import { FixLink, fixTarget } from "./fixLink.js";
import { repository } from "./report.js";
import type { PageProps } from "./routes.js";
import s from "./screens.module.css";

type Advisory = Run["advisories"][number];

function ranges(record: Advisory["record"]) {
  return record.affected.flatMap(item => (item.ranges ?? []).map(range => ({
    line: range.database_specific.line,
    introduced: range.events.find(event => event.introduced)?.introduced,
    fixed: range.events.find(event => event.fixed)?.fixed,
    confirmed: range.database_specific.confirmed,
    unreleased: range.database_specific.unreleased,
  })));
}

/** The link to the merged fix, with its separator; nothing when no repository or replacement link is known. */
function MergedFix({ data, repo, fix }: { data: ConsoleData; repo: string | undefined; fix: number }) {
  const where = repo ?? data.audit?.upstream ?? data.audit?.repo;
  if (!fixTarget(data.links, where, fix)) return null;
  return <><FixLink links={data.links} repo={where} number={fix}>Merged fix on GitHub</FixLink> ·{" "}</>;
}

export const AdvisoriesPage = ({ data, runs }: PageProps) => data && <Advisories data={data} runs={runs} />;

/** `#/advisories`: every OSV advisory draft, its affected range per line, and the JSON it was built from. */
export function Advisories({ data, runs }: { data: ConsoleData; runs: Run[] }) {
  const folder = data.meta.sample ? "console/fixtures/runs" : "runs";
  const list = runs.flatMap(run => run.advisories.map(item => ({ ...item, date: run.date, upstream: run.upstream })));
  return <><h1>Advisories</h1>
    <p className={s.quiet}>Drafts only. The Herald writes one OSV record per fix from the proven ranges; a person decides
      whether to publish it.</p>
    {!list.length && <p>No advisory drafts recorded yet.</p>}
    {list.map(({ fix, record, date, upstream }) => <section key={`${date}-${fix}`} aria-label={record.id}>
      <h2><code>{record.id}</code></h2>
      <p className={s.quiet}>{record.summary}</p>
      <div className={s.scroll}><table aria-label={`Affected ranges in ${record.id}`}><thead><tr>
        {["Line", "Introduced", "Fixed", "Confirmed"].map(label => <th scope="col" key={label}>{label}</th>)}
      </tr></thead><tbody>{ranges(record).map(range => <tr key={range.line}>
        <th scope="row"><code>{range.line}</code></th>
        <td><code>{range.introduced ?? "Unknown"}</code></td>
        <td><code>{range.fixed ?? (range.unreleased ? "Unreleased" : "Not fixed")}</code></td>
        <td>{range.confirmed ? "Yes" : "No, the line's newest tag was not red"}</td>
      </tr>)}</tbody></table></div>
      <p className={s.inline}>
        <a href={`#/fix/${fix}`}>Fix <code>#{fix}</code></a> ·{" "}
        <MergedFix data={data} repo={upstream} fix={fix} />
        <a href={`#/night/${date}`}>Night <code>{date}</code></a> ·{" "}
        <a href={`${repository}/blob/main/${folder}/${date}/advisories/${fix}.osv.json`}>OSV JSON</a>
      </p>
    </section>)}
  </>;
}
