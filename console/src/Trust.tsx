import type { Site } from "../../scripts/console-data.js";
import { Inline } from "./inline.js";
import { repository } from "./report.js";
import { useSite } from "./site.js";
import { Skeleton } from "./Skeleton.js";
import p from "./pages.module.css";

type Place = Site["trust"][number]["code"][number];

function Places({ title, places }: { title: string; places: Place[] }) {
  return <div>
    <h3>{title}</h3>
    <ul>{places.map(({ file, detail }) => <li key={file + detail}>
      {file && <a href={`${repository}/blob/main/${file}`}><code>{file}</code></a>}
      {detail && <span><Inline text={detail} /></span>}
    </li>)}</ul>
  </div>;
}

/** `#/trust`: every rule in docs/TRUST.md, the code that enforces it and the test that proves it. */
export function Trust() {
  const { site, failed } = useSite();
  return <>
    <h1>Trust rules</h1>
    <p className={p.intro}>Sternway runs while nobody watches, so each rule is enforced in code and proven by a test. A
      violation throws or refuses; it is never only logged. This page is built from <a className={p.inline}
        href={`${repository}/blob/main/docs/TRUST.md`}><code>docs/TRUST.md</code></a> on every deploy.</p>
    {failed && <p role="status">The rules could not be loaded. Reload to retry.</p>}
    {!site && !failed && <Skeleton label="Loading the trust rules…" />}
    {site && !site.trust.length && <p>No rules were published with this build.</p>}
    {site && <ol className={p.rules}>{site.trust.map(rule => <li key={rule.rule}>
      <h2><Inline text={rule.rule} /></h2>
      <div className={p.columns}>
        <Places title="Enforced in" places={rule.code} />
        <Places title="Proven by" places={rule.tests} />
      </div>
    </li>)}</ol>}
  </>;
}
