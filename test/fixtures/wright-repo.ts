// A conflicted cell ready for the Wright: the Pilot's 5.x semantic conflict, an admission record and a fake tirion.
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";
import type { TirionCommand } from "../../src/adapters/tirion.js";
import { DEFAULT_TEST_GLOBS } from "../../src/config.js";
import { runPilot } from "../../src/crew/pilot.js";
import type { WrightInput } from "../../src/crew/wright.js";
import { CheckpointStore } from "../../src/durability/checkpoint.js";
import { RunLog } from "../../src/durability/runlog.js";
import type { Cell } from "../../src/types.js";
import { fixturePath } from "../helpers/child.js";
import { createPilotRepo, pilotCell } from "./pilot-repo.js";

/** Omega's file stores encrypt with a key; tests use a fixed one instead of ~/.omega/store.key. */
export const TEST_OMEGA_STORE_KEY = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

export interface WrightFixture {
  root: string;
  repo: string;
  stateRoot: string;
  cell: Cell;
  worktreePath: string;
  baseSha: string;
  checkpoints: CheckpointStore;
  runLog: RunLog;
  input: WrightInput;
}

let cachedGitPath: string | undefined;

/** git's absolute path, found once in the test process so the fake tirion never resolves it through PATH. */
export function gitExecutablePath(): string {
  if (cachedGitPath !== undefined) return cachedGitPath;
  const names = process.platform === "win32" ? ["git.exe"] : ["git"];
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (dir === "" || !isAbsolute(dir)) continue;
    for (const name of names) {
      const candidate = join(dir, name);
      if (existsSync(candidate)) return (cachedGitPath = candidate);
    }
  }
  throw new Error("git not found on PATH");
}

export function fakeTirion(mode: string, ...extra: string[]): TirionCommand {
  return { command: process.execPath, args: [fixturePath("fake-tirion.mjs"), "--fake", mode, "--fake-git", gitExecutablePath(), ...extra] };
}

export async function writeAdmission(stateRoot: string, status = "passed"): Promise<void> {
  await writeFile(join(stateRoot, "admission.json"), JSON.stringify({ status, ready: status === "passed" }));
}

export async function createWrightFixture(root: string, options: { timeoutSec?: number } = {}): Promise<WrightFixture> {
  const pilotRepo = await createPilotRepo(root);
  const stateRoot = join(root, "state");
  const runLog = new RunLog(join(root, "runs"), { night: "2026-12-19" });
  const picked = await runPilot({
    cell: pilotCell(pilotRepo, "5.x", 7343),
    repo: pilotRepo.dir,
    stateRoot,
    config: { sensitivePaths: [], pilot: { classifierModel: "test:none", classifierTimeoutSec: 5 }, tests: { testGlobs: [...DEFAULT_TEST_GLOBS] } },
    runLog,
    classifier: async () => ({ classification: "semantic", reason: "the limits differ" }),
  });
  if (picked.next !== "Wright") throw new Error(`expected a conflict for the Wright, got ${picked.next}`);
  const checkpoints = new CheckpointStore(stateRoot);
  await checkpoints.save({ cell: picked.cell, lastDoneStep: "pick", savedAt: picked.cell.updatedAt });
  await writeAdmission(stateRoot);
  return {
    root,
    repo: pilotRepo.dir,
    stateRoot,
    cell: picked.cell,
    worktreePath: picked.worktreePath,
    baseSha: pilotRepo.lines["5.x"],
    checkpoints,
    runLog,
    input: {
      cell: picked.cell,
      worktreePath: picked.worktreePath,
      stateRoot,
      config: { budget: { maxDiffRatio: 3, allowedExtraPaths: ["test/**"] }, wright: { timeoutSec: options.timeoutSec ?? 60, passEnv: ["STERNWAY_TEST_PROVIDER_KEY"] } },
    },
  };
}
