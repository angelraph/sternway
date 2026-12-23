import { useLayoutEffect, useRef, useState } from "react";
import { animate } from "motion/mini";
import type { ConsoleData, Run } from "../../scripts/console-data.js";
import { FixLink, fixTarget } from "./fixLink.js";
import { nightLink, NotFound } from "./NotFound.js";
import type { PageProps } from "./routes.js";
import { conditions, duration, evidence } from "./evidence.js";
import { currentCells, newestFirst, repository, type Cell, type Entry } from "./report.js";
import { Gate, Status, useReduced } from "./shared.js";
import s from "./screens.module.css";

// Commit indices in a recorded range are one-based. Older logs only have the verdicts.
function cuts(probes: Entry[], width: number) {
  let low = 0;
  let high = width;
  const segments = [];
  for (const { data, ts } of probes) {
    if (data.verdict !== "good" && data.verdict !== "bad") continue;
    const pivot = data.position ?? Math.floor((low + high) / 2);
    if (pivot <= low || pivot >= high) continue;
    const good = data.verdict === "good";
    segments.push({ ts, left: good ? low : pivot, width: good ? pivot - low : high - pivot, good });
    if (good) low = pivot;
    else high = pivot;
  }
  return { segments, low, high };
}

function Bisect({ probes, commits, found }: { probes: Entry[]; commits: number | undefined; found: boolean }) {
  const [iteration, replay] = useState(0);
  const reduced = useReduced();
  const ref = useRef<HTMLDivElement>(null);
  const exact = commits && probes.every(row => row.data.position != null);
  const width = exact ? commits : 320;
  const { segments, low, high } = cuts(probes, width);
  // A skipped commit rules nothing out, so it is not counted as a probe of the range.
  const decided = probes.filter(row => row.data.verdict === "good" || row.data.verdict === "bad").length;
  useLayoutEffect(() => {
    if (!ref.current?.animate || reduced) return;
    const animations = [...ref.current.children].map((part, index) => animate(part,
      { opacity: [0, 1], transform: ["scaleX(0)", "scaleX(1)"] }, { duration: 0.22, delay: index * 0.22 }));
    return () => animations.forEach(animation => animation.cancel());
  }, [iteration, reduced]);
  if (!probes.length) return <p>No probe sequence recorded.</p>;
  return <div className={s.action}>
    <div className={s.scroll}><div className={s.strip} style={{ width }} ref={ref} aria-hidden="true">
      {segments.map(part => <i key={part.ts} style={{ left: part.left, width: part.width, transformOrigin: part.good ? "left" : "right" }} />)}
      {found && <b style={{ left: low, width: Math.max(1, high - low) }} />}
    </div></div>
    <code>{exact ? `${width} commits` : "Schematic range"} · {decided} probes</code>
    {!reduced && <button onClick={() => replay(iteration + 1)}>↻ Replay bisect</button>}
  </div>;
}

function Origin({ run, fix }: { run: Run; fix: number }) {
  const rows = run.events.filter(row => row.data.pr === fix);
  const bisect = rows.findLast(row => row.data.origin)?.data;
  const probes = rows.filter(row => row.event === "tracer.probe");
  const origin = run.events.find(row => row.step === "attribute" && row.data.sha === bisect?.origin)?.data;
  const author = origin?.author;
  const found = Boolean(bisect?.origin && bisect.origin !== "unknown");
  return <><h2>Origin</h2>
    {found ? <div className={s.panel}>
      {author && <><b className={s.avatar} aria-hidden="true">{author.slice(0, 1).toUpperCase()}</b>{author}{" "}</>}
      Introduced by {origin?.pr && <a href={origin.url}><code>#{origin.pr}</code></a>}
      <code>{bisect?.origin} · {origin?.introducedIn ?? "Version unknown"} · {bisect?.probes ?? probes.length} probes</code>
    </div> : <p>⬚ Origin unknown</p>}
    <h2>Bisect</h2><Bisect probes={probes} commits={rows.find(row => row.data.commits)?.data.commits} found={found} />
  </>;
}

function LineProof({ item }: { item: Cell }) {
  const { rows, draft, gate } = item;
  const conflict = rows.find(row => row.data.conflictClass)?.data.conflictClass;
  const attempt = rows.findLast(row => row.event === "step.attempt") ?? rows.findLast(row => row.data.sessionId);
  const start = rows.findLast(row => row.step === "resolve" && row.event === "step.start");
  const elapsed = attempt?.data.durationMs ?? (attempt && start && Date.parse(attempt.ts) - Date.parse(start.ts));
  const proof = rows.findLast(row => row.data.tests)?.data;
  return <tr><th scope="row"><code>{item.line}</code><Status state={item.state} /></th>
    <td><code>{evidence(item)}</code><br />{conflict?.replaceAll("_", " ") ?? "No conflict recorded"}</td>
    <td><code>{attempt?.data.sessionId ?? "No session"}<br />{elapsed !== undefined && duration(elapsed)}
      {attempt?.data.costUsd != null && <> · ${attempt.data.costUsd.toFixed(2)}</>}</code></td>
    <td>{proof?.tests === "red_to_green" ? "■ Red → ◧ Green" : proof?.tests ?? "⬚ Unverified"}
      <br /><code>{proof?.headSha}</code></td>
    <td><Gate gate={gate} /><br />{conditions(gate)}</td>
    <td>{draft ? <a href={draft.url}><code>#{draft.number}</code> →</a> : "No draft"}</td></tr>;
}

function Advisory({ record }: { record: Run["advisories"][number]["record"] }) {
  const [message, setMessage] = useState("");
  const json = JSON.stringify(record, null, 2);
  async function copy() {
    try {
      await navigator.clipboard.writeText(json);
      setMessage("✓ Copied");
    } catch {
      setMessage("⊘ Copy unavailable. Select the JSON manually.");
    }
  }
  return <><div className={s.action}>{record.summary}<span role="status">{message}</span>
    <button className={s.button} onClick={() => void copy()}>Copy JSON</button></div>
    <pre role="region" aria-label="OSV advisory JSON"><code>{json}</code></pre></>;
}

/** Every evidence file of the fix: in each committed night, then in the audit. Each links to the file in the repository. */
function EvidenceFiles({ runs, fix, data }: { runs: Run[]; fix: number; data: ConsoleData | undefined }) {
  const prefix = `evidence/sw-${fix}-`;
  const folder = data?.meta.sample ? "console/fixtures/runs" : "runs";
  const audit = data?.audit;
  const groups = [
    ...newestFirst(runs).map(run => ({ label: `Night ${run.date}`, base: `${folder}/${run.date}`, files: run.evidenceFiles })),
    { label: "Audit", base: audit?.dir, files: audit?.evidenceFiles },
  ].flatMap(({ label, base, files }) => base === undefined ? [] :
    (files ?? []).filter(name => name.startsWith(prefix)).map(name => ({ label, base, name })));
  if (!groups.length) return <p>No evidence files recorded.</p>;
  return <ul aria-label="Evidence files">{groups.map(({ label, base, name }) => <li key={`${base}/${name}`}>
    {label}: <a href={`${repository}/blob/main/${base}/${name}`}><code>{name.slice("evidence/".length)}</code></a></li>)}</ul>;
}

/**
 * One fix across its lines. `run` is the newest night that has the fix (origin, advisory); each line shows its current
 * state: the newest night that has the cell, falling back to older nights.
 */
export function Fix({ run, fix, runs = [run], data }: { run: Run; fix: number; runs?: Run[]; data?: ConsoleData }) {
  // One row per line, in the newest nights' line order, like the morning matrix.
  const order = newestFirst(runs).flatMap(night => night.lines);
  const list = currentCells(runs).filter(item => item.fix === fix)
    .sort((a, b) => order.indexOf(a.line) - order.indexOf(b.line));
  const record = run.advisories.find(item => item.fix === fix)?.record;
  return <><Origin run={run} fix={fix} />
    <h2>Release evidence</h2>{list.length ? <div className={s.scroll}><table aria-label="Release evidence"><thead><tr>
      {["Line", "Exposure / conflict", "Tirion", "Proof", "SonarQube", "Draft"].map(name => <th key={name} scope="col">{name}</th>)}
    </tr></thead><tbody>{list.map(item => <LineProof key={item.id} item={item} />)}</tbody></table></div> : <p>No line evidence recorded.</p>}
    <h2>Evidence files</h2><EvidenceFiles runs={runs} fix={fix} data={data} />
    <h2>OSV advisory</h2>{record ? <Advisory record={record} /> : <p>No advisory published.</p>}
  </>;
}

export const FixRoute = ({ data, runs, path }: PageProps) =>
  data && <FixPage data={data} runs={runs} fix={Number(path.slice("#/fix/".length))} />;

/** `#/fix/<pr>`: one fix across every line, and the nights that recorded it. */
export function FixPage({ data, runs, fix }: { data: ConsoleData; runs: Run[]; fix: number }) {
  if (!data.fixes.includes(fix)) return <NotFound />;
  const run = newestFirst(runs).find(item => item.fixes.includes(fix));
  const repo = run?.upstream ?? data.audit?.upstream ?? data.audit?.repo;
  return <>
    <h1>Fix <code>#{fix}</code></h1>
    {fixTarget(data.links, repo, fix) && <p><FixLink links={data.links} repo={repo} number={fix}>Merged fix on GitHub</FixLink></p>}
    {run && <Fix run={run} runs={runs} data={data} fix={fix} />}
    <h2>Recorded on</h2>
    {data.nights.filter(night => night.fixes.includes(fix)).map(night => nightLink(night.date))}
  </>;
}
