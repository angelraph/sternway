import { memo, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { animate } from "motion";
import type { Run } from "../../scripts/console-data.js";
import s from "./Timeline.module.css";

const agents = ["Harbormaster", "Tracer", "Surveyor", "Pilot", "Wright", "Assayer", "Registrar", "Herald", "Purser"] as const;
const hour = 3_600_000;
type Row = Run["events"][number] & { at: number; index: number };
type Gap = { start?: Row; resume?: Row };

function interruptions(rows: Row[]) {
  const gaps: Gap[] = [];
  let killed: Gap | undefined;
  for (const row of rows) {
    if (row.event === "process.killed") {
      killed = { start: row };
      gaps.push(killed);
    }
    if (row.event !== "process.resumed") continue;
    if (killed) {
      killed.resume = row;
      killed = undefined;
    } else if (row.cell || row.data.cell || row.data.fromStep) {
      // A checkpoint can resume during an ordinary pass, without a process restart.
      gaps.push({ resume: row });
    } else {
      const previous = rows[row.index - 1];
      const start = previous?.event === "process.started" ? rows[row.index - 2] : previous;
      gaps.push(start ? { start, resume: row } : { resume: row });
    }
  }
  return gaps;
}

function prepare(events: Run["events"]) {
  const rows = events.map(row => ({ ...row, at: Date.parse(row.ts) }))
    .sort((a, b) => a.at - b.at).map((row, index) => ({ ...row, index }));
  const start = rows[0]?.at ?? 0;
  const end = rows.at(-1)?.at ?? start;
  const duration = end - start;
  const position = (at: number, origin = start) => `${duration ? 100 * (at - origin) / duration : 0}%`;
  const clock = (at: number) => new Date(at).toISOString().slice(11, 19);
  const active = new Map<string, Row>();
  const ends = new Map<Row, number>();
  for (const row of rows) {
    if (["process.killed", "process.started"].includes(row.event)) active.clear();
    const key = JSON.stringify([row.agent, row.cell, row.step]);
    if (row.event === "step.start") active.set(key, row);
    const opening = active.get(key);
    if (opening && row.event === "step.done") {
      ends.set(opening, row.at);
      active.delete(key);
    }
  }
  const lanes = agents.map(agent => ({ agent, marks: rows.filter(row => row.agent === agent) }));
  const ticks = rows.filter(row => row.event === "pass.heartbeat");
  return { rows, start, end, duration, position, clock, lanes, ticks, gaps: interruptions(rows), ends };
}
type Night = ReturnType<typeof prepare>;

function GapMarker({ gap, night, reduced }: { gap: Gap; night: Night; reduced: boolean }) {
  const line = useRef<HTMLDivElement>(null);
  const hatch = useRef<SVGSVGElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    if (reduced || !line.current?.animate) return;
    const draw = animate(line.current, { transform: ["scaleY(0)", "scaleY(1)"] }, { duration: 0.24 });
    const fade = hatch.current && animate(hatch.current, { opacity: [0, 1] }, { delay: 0.24, duration: 0.16 });
    return () => { draw.cancel(); fade?.cancel(); };
  }, [reduced]);
  if (!gap.start) return null;
  const left = night.position(gap.start.at);
  return <>
    <div ref={line} className={s.crash} style={{ left }} />
    {gap.resume && <svg ref={hatch} className={s.hatch} style={{ left, width: night.position(gap.resume.at, gap.start.at) }}>
      <pattern id={id} patternUnits="userSpaceOnUse" width="6" height="6">
        <path d="M0 6L6 0" stroke="currentColor" />
      </pattern>
      <rect width="100%" height="100%" fill={`url(#${id})`} />
    </svg>}
  </>;
}

function Notice({ gap: { start, resume }, night }: { gap: Gap; night: Night }) {
  const step = resume?.data.fromStep ?? resume?.step;
  return <div className={s.notice}>
    {start && <>{start.event === "process.killed" ? "│ Process killed" : "│ Last event before restart (gap inferred)"} <code>{night.clock(start.at)}</code></>}
    {resume && <> ↳ Resumed <code>{night.clock(resume.at)}</code>
      {step && <> · step <code>{step}</code></>}
      {resume.data.sessionId && <> · Tirion session <code>{resume.data.sessionId}</code></>}
      {resume.cell && <> · <code>{resume.cell}</code></>}
    </>}
  </div>;
}

function describe(row: Row) {
  const facts = Object.entries(row.data).filter(([, value]) => value != null).map(([key, value]) => `${key}=${JSON.stringify(value)}`);
  return [row.agent ?? "system", row.cell, row.step, row.event, `pass=${row.pass}`, ...facts].filter(Boolean).join(" ");
}

function isEffect(row: Row) {
  return ["step.pushed", "step.push", "step.pr", "pr.opened"].includes(row.event);
}

const Tracks = memo(function Tracks({ night, count, reduced }: { night: Night; count: number; reduced: boolean }) {
  const { lanes, position, ticks, ends, gaps } = night;
  return <>
    {lanes.map(({ agent, marks }) => <div key={agent} className={s.lane}>
      <div className={s.name}>{agent}</div>
      {marks.map(row => <i key={row.index} className={isEffect(row) ? s.effect : s.step}
        title={`${night.clock(row.at)} ${describe(row)}`} style={{ left: position(row.at),
          right: `calc(100% - ${position(ends.get(row) ?? row.at)})`, opacity: row.index < count ? 1 : 0.2 }} />)}
    </div>)}
    <div className={s.lane}>
      <div className={s.name}>Heartbeats <code>{ticks.length}</code></div>
      {ticks.map(row => <i key={row.index} className={s.tick} style={{ left: position(row.at) }} />)}
    </div>
    {gaps.map(gap => <GapMarker key={gap.start?.index ?? gap.resume?.index} {...{ gap, night, reduced }} />)}
  </>;
});

const Log = memo(function Log({ night, count }: { night: Night; count: number }) {
  const log = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [count]);
  return <div className={s.log}>
    <h2>Run log · <code>{count} / {night.rows.length}</code></h2>
    {/* A scrollable region, so it is a labelled landmark rather than a focus stop (Sonar S6845). */}
    <div ref={log} role="region" aria-label="Run log">
      <div role="log" aria-label="Run log entries" aria-relevant="additions">
        {night.rows.slice(0, count).map(row => <div key={row.index}>
          <time dateTime={row.ts}>{night.clock(row.at)}</time> {describe(row)}
        </div>)}
      </div>
    </div>
  </div>;
});

function Replay({ night }: { night: Night }) {
  const { duration, start, end, clock, rows, gaps } = night;
  const media = useMemo(() => window.matchMedia?.("(prefers-reduced-motion: reduce)"), []);
  const [reduced, setReduced] = useState(media?.matches ?? false);
  const [time, setTime] = useState(end);
  const [from, play] = useState<number | null>(null);
  useEffect(() => {
    function preference() {
      setReduced(media?.matches ?? false);
      play(null);
      setTime(end);
    }
    media?.addEventListener?.("change", preference);
    return () => media?.removeEventListener?.("change", preference);
  }, [media, end]);
  useEffect(() => {
    if (from === null || reduced) return;
    const playback = animate(from, end, { ease: "linear", duration: (end - from) / hour * 4,
      onUpdate: setTime, onComplete: () => play(null) });
    return () => playback.stop();
  }, [from, end, reduced]);

  function toggle() {
    if (from !== null) return play(null);
    const next = time === end ? start : time;
    setTime(next);
    play(next);
  }
  const onSpace = useEffectEvent(toggle);
  useEffect(() => {
    function space(e: KeyboardEvent) {
      if (e.key !== " " || e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.target instanceof Element && e.target.closest("a, button, input:not([type=range]), textarea, select, dialog, [contenteditable]")) return;
      e.preventDefault();
      onSpace();
    }
    if (!reduced && duration) window.addEventListener("keydown", space);
    return () => window.removeEventListener("keydown", space);
  }, [reduced, duration]);

  function seek(at: number) {
    play(null);
    setTime(at);
  }

  const index = rows.findIndex(row => row.at > time);
  const count = index < 0 ? rows.length : index;
  const divisions = Math.min(6, Math.ceil(duration / hour));
  return <div className={s.layout}>
    <div>
      <div className={s.legend}>━ Step · ◆ Push or PR · ┃ Heartbeat · UTC</div>
      <div className={s.chart}>
        <div className={s.axis}>
          {Array.from({ length: divisions + 1 }, (_, i) => <code key={i}>
            {clock(start + duration * i / (divisions || 1)).slice(0, 5)}
          </code>)}
        </div>
        <Tracks {...{ night, count, reduced }} />
        <div className={s.viewport}><div className={s.head} style={{ transform: `translateX(${night.position(time)})` }} /></div>
      </div>
      <div className={s.controls}>
        {!reduced && duration > 0 && <button onClick={toggle}>{from === null ? "▶ Replay" : "Ⅱ Pause"} <kbd>Space</kbd></button>}
        <input type="range" aria-label="Night playhead" min={start} max={end} step="any" disabled={!duration}
          value={time} aria-valuetext={clock(time)} onChange={e => seek(e.currentTarget.valueAsNumber)}
          onKeyDown={e => {
            if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
            e.preventDefault();
            if (e.key === "ArrowLeft") seek(rows.findLast(row => row.at < time)?.at ?? start);
            else seek(rows[count]?.at ?? end);
          }} />
        <code>{clock(time)}</code>
      </div>
      {gaps.map(gap => <Notice key={gap.start?.index ?? gap.resume?.index} {...{ gap, night }} />)}
    </div>
    <Log {...{ night, count }} />
  </div>;
}

export function Timeline({ run }: { run: Run }) {
  const night = useMemo(() => prepare(run.events), [run.events]);
  if (!night.rows.length) return <p>No events recorded this night.</p>;
  return <Replay key={run.date} night={night} />;
}
