import { COMMAND_HELP } from "../../src/cli-help.js";
import { useSite } from "./site.js";
import { Skeleton } from "./Skeleton.js";
import p from "./pages.module.css";

export const command = "npx github:angelraph/sternway verify";

/** The numbered checks in `sternway verify --help`, read at build time so this page never drifts from the CLI. */
export function checks(help = COMMAND_HELP.verify) {
  const list: { id: string; title: string; text: string }[] = [];
  let inside = false;
  for (const line of help.split("\n")) {
    const text = line.trim();
    if (!inside) {
      inside = text.endsWith("):") && list.length === 0;
      continue;
    }
    if (!text) break;
    const first = text.charAt(0);
    if (first >= "1" && first <= "9" && text.charAt(1) === " ") {
      const rest = text.slice(2).trim();
      const name = rest.split(" ", 1)[0] ?? "";
      list.push({ id: name, title: name.charAt(0).toUpperCase() + name.slice(1), text: rest.slice(name.length).trim() });
    } else if (list.length) {
      const last = list[list.length - 1];
      if (last) last.text += " " + text;
    }
  }
  return list;
}

const glyphs = { pass: "◧", fail: "■", info: "□" } as const;
const words = { pass: "Passed", fail: "Failed", info: "Information" } as const;

function Result() {
  const { site, failed } = useSite();
  if (failed) return <p role="status">The latest result could not be loaded. Reload to retry.</p>;
  if (!site) return <Skeleton label="Loading the latest result…" />;
  const result = site.verify;
  if (!result) {
    return <p>No night has been committed yet. When the first night is committed under <code>runs/</code>, the next
      deploy runs these checks on it and shows the result here.</p>;
  }
  return <>
    <p className={p.lead}>Night <a className={p.inline} href={`#/night/${result.night}`}><code>{result.night}</code></a>:
      {" "}{result.ok ? "every required check passed." : "a required check failed."}</p>
    <div className={p.table}><table aria-label={`Verify result for ${result.night}`}>
      <thead><tr><th scope="col">Check</th><th scope="col">Result</th><th scope="col">Detail</th></tr></thead>
      <tbody>{result.checks.map(check => <tr key={check.id}>
        <th scope="row">{check.title}{!check.required && <small> (not required)</small>}</th>
        <td data-status={check.status}><i aria-hidden="true">{glyphs[check.status]}</i> {words[check.status]}</td>
        <td>{check.detail}{check.problems > 0 && <> ({check.problems} {check.problems === 1 ? "problem" : "problems"})</>}</td>
      </tr>)}</tbody>
    </table></div>
  </>;
}

/** `#/verify`: the six checks of `sternway verify`, the one command that runs them, and the latest committed result. */
export function Verify() {
  return <>
    <h1>Verify a night</h1>
    <p className={p.intro}>Do not take the morning report on trust. One command reads the committed run log, offline, and
      checks that the night happened as claimed. It exits 0 only when every required check passes.</p>
    <pre className={p.terminal} role="region" aria-label="Command"><code>{command}</code></pre>
    <h2>The six checks</h2>
    <ol className={p.checks}>{checks().map(check => <li key={check.id}><b>{check.title}</b> {check.text}</li>)}</ol>
    <h2>Latest committed night</h2>
    <Result />
  </>;
}
