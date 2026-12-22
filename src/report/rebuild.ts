// `sternway report --night D`: rebuilds a finished night's advisories and morning report from its committed log and the
// saved state. No model call, no GitHub call (no write, no comment), no SonarQube read, and night.jsonl is never written:
// the Herald and the Purser run against a run log that only knows the night's folder.
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { RepoRef } from "../adapters/github.js";
import { ADVISORIES_DIR } from "../advisory/paths.js";
import type { SternwayConfig } from "../config.js";
import { runHerald } from "../crew/herald.js";
import { runPurser } from "../crew/purser.js";
import { CheckpointStore } from "../durability/checkpoint.js";
import { RunLog, type RunLogEvent } from "../durability/runlog.js";
import type { NightLogLine } from "../types.js";
import { loadTraceCheckpoint } from "../workflow/trace-fix.js";

/** A run log of one night that writes nothing. Herald and Purser log through it, and the log files stay as they are. */
export class SilentRunLog extends RunLog {
  override async log(event: RunLogEvent): Promise<NightLogLine> {
    return { ts: new Date().toISOString(), night: this.night, ...event };
  }
}

export interface RebuildInput {
  night: string;
  runsRoot: string;
  stateRoot: string;
  config: SternwayConfig;
  repo: RepoRef;
  /** Defaults to the clock. Only the `modified` of an advisory that changed gets it. */
  now?: () => Date;
}

export interface RebuildOutput {
  reportPath: string;
  markdown: string;
  /** Advisories by what the Herald did, and the fixes it could not rebuild (no finished trace or no cell in the state). */
  advisories: { written: number; unchanged: number; skipped: number[] };
}

async function advisoryPrs(runDir: string): Promise<number[]> {
  let names: string[];
  try {
    names = await readdir(join(runDir, ADVISORIES_DIR));
  } catch {
    return [];
  }
  const suffix = ".osv.json";
  return names
    .filter((name) => name.endsWith(suffix))
    .map((name) => Number(name.slice(0, -suffix.length)))
    .filter((pr) => Number.isInteger(pr) && pr > 0)
    .sort((a, b) => a - b);
}

/** Rewrites runs/<night>/advisories/* and runs/<night>/morning-report.md. Nothing else under runs/ changes. */
export async function rebuildNight(input: RebuildInput): Promise<RebuildOutput> {
  const runLog = new SilentRunLog(input.runsRoot, { night: input.night });
  const cells = (await new CheckpointStore(input.stateRoot).list()).map((checkpoint) => checkpoint.cell);
  const advisories: RebuildOutput["advisories"] = { written: 0, unchanged: 0, skipped: [] };
  for (const pr of await advisoryPrs(runLog.dir)) {
    const fixCells = cells.filter((cell) => cell.fix.pr === pr);
    const trace = (await loadTraceCheckpoint(input.stateRoot, pr))?.trace;
    const fix = fixCells[0]?.fix;
    if (trace === undefined || fix === undefined) {
      advisories.skipped.push(pr);
      continue;
    }
    const out = await runHerald({ fix, trace, cells: fixCells }, { config: input.config, repo: input.repo, stateRoot: input.stateRoot, runLog, ...(input.now === undefined ? {} : { now: input.now }) });
    if (out.result === "written") advisories.written++;
    else if (out.result === "unchanged") advisories.unchanged++;
    else advisories.skipped.push(pr);
  }
  const purser = await runPurser({ config: input.config, repo: input.repo, stateRoot: input.stateRoot, runLog });
  return { reportPath: purser.reportPath, markdown: purser.markdown, advisories };
}
