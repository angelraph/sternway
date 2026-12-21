import { Inline } from "./inline.js";
import { repository } from "./report.js";
import { useSite } from "./site.js";
import { Skeleton } from "./Skeleton.js";
import p from "./pages.module.css";

/** `#/changelog`: the build log, one entry per build prompt, generated at build time from git log and prompts/. */
export function Changelog() {
  const { site, failed } = useSite();
  return <>
    <h1>Changelog</h1>
    <p className={p.intro}>Tirion wrote the code from one build prompt at a time. Each entry is one prompt, its first commit
      and what it built. The prompts are in <a className={p.inline} href={`${repository}/tree/main/prompts`}><code>prompts/</code></a>.</p>
    {failed && <p role="status">The build log could not be loaded. Reload to retry.</p>}
    {!site && !failed && <Skeleton label="Loading the build log…" />}
    {site && <ol className={p.log} aria-label="Build log, newest first">{site.changelog.map(entry => <li key={entry.id}>
      <code className={p.id}>{entry.id}</code>
      <div>
        <p><Inline text={entry.summary} /></p>
        <small>
          {entry.date ? <time dateTime={entry.date}>{entry.date}</time> : "Not committed yet"}
          {entry.commit && <> · <a className={p.inline} href={`${repository}/commit/${entry.commit}`}><code>{entry.commit}</code></a></>}
          {entry.commits.length > 1 && <> · {entry.commits.length} commits</>}
          {entry.prompts.map(file => <span key={file}> · <a className={p.inline} href={`${repository}/blob/main/${file}`}>
            <code>{file.slice("prompts/".length)}</code></a></span>)}
        </small>
      </div>
    </li>)}</ol>}
  </>;
}
