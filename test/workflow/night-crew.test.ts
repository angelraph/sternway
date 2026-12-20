import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { runHarbormaster } from "../../src/crew/harbormaster.js";
import { writeFileAtomic } from "../../src/durability/fsutil.js";
import { RunLog } from "../../src/durability/runlog.js";
import type { runBackportCell } from "../../src/workflow/backport-cell.js";
import type { PassContext } from "../../src/workflow/night.js";
import { CONFIG_FILE, PROBES_PER_PASS, createNightCrew, loadCrewSetup, parseRepoRef, type CrewSetup } from "../../src/workflow/night-crew.js";
import { traceCheckpointPath, type runTraceFix } from "../../src/workflow/trace-fix.js";
import { crewConfig, fixCell, traceOf } from "../fixtures/night-crew.js";
import { fixturePath, makeTempDir, removeTempDir } from "../helpers/child.js";
import { commitFiles, initRepo } from "../helpers/git-repo.js";

const CONFIG_YAML = [
  "source: main",
  'lines: ["5.x", "4.x"]',
  'since: "2026-12-01"',
  'tests: { perCell: "npm test -- {files}", suite: "npm test" }',
  "package: { ecosystem: npm, name: patient }",
  "sonar: { organization: acme, projectKey: acme_patient }",
  "",
].join("\n");

const CONFIG = crewConfig();

let root: string;
let stateRoot: string;

beforeEach(async () => {
  root = await makeTempDir("night-crew");
  stateRoot = join(root, "state");
});

afterEach(async () => {
  await removeTempDir(root);
});

function context(pass = 4): PassContext {
  return { pass, runLog: new RunLog(join(root, "runs"), { night: "2026-12-21" }), shouldStop: () => false };
}

function crewSetup() {
  const harbormaster = vi.fn<typeof runHarbormaster>(async () => ({ newCells: [fixCell(3, "5.x"), fixCell(3, "4.x")], refusals: [], scannedAt: "now" }));
  const traceFix = vi.fn<typeof runTraceFix>(async (input) => ({ ...traceOf(input.fix.pr), bisectLogPath: "bisect.log", ...(input.probeBatch === undefined ? {} : { paused: true as const }) }));
  const backportCell = vi.fn<typeof runBackportCell>(async (input) => ({ cell: input.cell, outcome: "waiting" }));
  const refresh = vi.fn(async () => undefined);
  const setup: CrewSetup = {
    config: CONFIG,
    stateRoot,
    sourceRepo: "https://example.invalid/patient.git",
    cellRepo: join(root, "clone"),
    repoRef: { owner: "acme", repo: "patient" },
    github: {} as CrewSetup["github"],
    refresh,
    baseShaFor: async () => "b".repeat(40),
    cellDeps: {} as CrewSetup["cellDeps"],
    runners: { harbormaster, traceFix, backportCell },
  };
  return { setup, harbormaster, traceFix, backportCell, refresh };
}

// Writes checkpoints and the real Herald's advisory to disk.
describe("createNightCrew", { timeout: 30_000 }, () => {
  it("scans through the Harbormaster after refreshing the clone, and counts the new cells", async () => {
    const { setup, harbormaster, refresh } = crewSetup();
    const ctx = context();
    await expect(createNightCrew(setup).scan(ctx)).resolves.toEqual({ newCells: 2 });
    expect(refresh).toHaveBeenCalledOnce();
    expect(harbormaster).toHaveBeenCalledWith(expect.objectContaining({ config: CONFIG, stateRoot, pass: 4, runLog: ctx.runLog, repo: setup.repoRef, baseShaFor: setup.baseShaFor }));
  });

  it("runs one bisect batch per call in batch mode and to the end in complete mode", async () => {
    const { setup, traceFix } = crewSetup();
    const crew = createNightCrew(setup);
    const fix = fixCell(3, "5.x").fix;
    await expect(crew.trace(fix, context(), "batch")).resolves.toMatchObject({ done: false, advanced: true, trace: { pr: 3 } });
    expect(traceFix.mock.calls[0]?.[0]).toMatchObject({ probeBatch: PROBES_PER_PASS, pass: 4, sourceRepo: setup.sourceRepo });
    await expect(crew.trace(fix, context(), "complete")).resolves.toMatchObject({ done: true, advanced: true });
    expect(traceFix.mock.calls[1]?.[0]).not.toHaveProperty("probeBatch");
  });

  it("answers a finished trace from its checkpoint without running it", async () => {
    const { setup, traceFix } = crewSetup();
    await writeFileAtomic(traceCheckpointPath(stateRoot, 3), JSON.stringify({ pr: 3, done: true, trace: traceOf(3), savedAt: "now" }));
    await expect(createNightCrew(setup).trace(fixCell(3, "5.x").fix, context(), "batch")).resolves.toEqual({ done: true, advanced: false, trace: traceOf(3) });
    expect(traceFix).not.toHaveBeenCalled();
  });

  it("runs a cell through backport-cell with the trace, the pass and the stop check", async () => {
    const { setup, backportCell } = crewSetup();
    const ctx = context(7);
    const cell = fixCell(3, "5.x");
    await expect(createNightCrew(setup).runCell(cell, traceOf(3), ctx)).resolves.toMatchObject({ outcome: "waiting" });
    expect(backportCell).toHaveBeenCalledWith(
      expect.objectContaining({ cell, trace: traceOf(3), repo: setup.cellRepo, stateRoot }),
      expect.objectContaining({ pass: 7, runLog: ctx.runLog, shouldStop: ctx.shouldStop }),
    );
  });

  it("uses the Herald hook it is given, and the real Herald without one", async () => {
    const { setup } = crewSetup();
    const cell = fixCell(3, "5.x");
    const ctx = context();
    await expect(createNightCrew(setup).herald(cell.fix, traceOf(3), [cell], ctx)).resolves.toBe("written");
    const record = JSON.parse(await readFile(join(ctx.runLog.dir, "advisories", "3.osv.json"), "utf8")) as { id: string };
    expect(record.id).toBe("STERNWAY-patient-3");
    await expect(createNightCrew(setup).herald(cell.fix, traceOf(3), [cell], ctx)).resolves.toBe("unchanged");
    const herald = vi.fn(async () => "written" as const);
    await expect(createNightCrew({ ...setup, herald }).herald(cell.fix, traceOf(3), [cell], context())).resolves.toBe("written");
  });
});

describe("parseRepoRef", () => {
  it("splits owner/repo and rejects anything else", () => {
    expect(parseRepoRef("acme/patient.js")).toEqual({ owner: "acme", repo: "patient.js" });
    expect(() => parseRepoRef("acme")).toThrow(/owner\/repo/);
    expect(() => parseRepoRef("a/b/c")).toThrow(/owner\/repo/);
  });
});

describe("loadCrewSetup", { timeout: 60_000 }, () => {
  async function patientRepo(files: Record<string, string>): Promise<string> {
    const dir = join(root, "patient");
    await initRepo(dir);
    await commitFiles(dir, files, "init");
    return dir;
  }

  function baseEnv(sourceRepo: string): NodeJS.ProcessEnv {
    return {
      PATIENT_REPO: "acme/patient",
      GITHUB_TOKEN: "test-token",
      STERNWAY_SOURCE_REPO: sourceRepo,
      TIRION_PATH: process.execPath,
      OMEGA_PATH: fixturePath("fake-omega.mjs"),
    };
  }

  it("requires PATIENT_REPO and GITHUB_TOKEN", async () => {
    await expect(loadCrewSetup({}, stateRoot)).rejects.toThrow("PATIENT_REPO is not set");
    await expect(loadCrewSetup({ PATIENT_REPO: "acme/patient", GITHUB_TOKEN: " " }, stateRoot)).rejects.toThrow("GITHUB_TOKEN is not set");
  });

  it("clones the patient repo, reads .sternway.yml from its default branch and tells git never to prompt", async () => {
    const repo = await patientRepo({ [CONFIG_FILE]: CONFIG_YAML, "README.md": "patient\n" });
    const env = baseEnv(repo);
    const setup = await loadCrewSetup(env, stateRoot);
    expect(setup.config.lines).toEqual(["5.x", "4.x"]);
    expect(setup.repoRef).toEqual({ owner: "acme", repo: "patient" });
    expect(setup.sourceRepo).toBe(repo);
    expect(env.GIT_TERMINAL_PROMPT).toBe("0");
    expect(await setup.baseShaFor("main")).toMatch(/^[0-9a-f]{40}$/);
    await expect(setup.refresh?.()).resolves.toBeUndefined();
    expect(setup.cellDeps.tirion.command).toBe(process.execPath);
    setup.cellDeps.supervisor.dispose(); // one supervisor per process
  });

  it("reads STERNWAY_CONFIG when set, and refuses a repo without .sternway.yml", async () => {
    const repo = await patientRepo({ "README.md": "patient\n" });
    await expect(loadCrewSetup(baseEnv(repo), stateRoot)).rejects.toThrow(/\.sternway\.yml not found/);
    const configPath = join(root, "local.yml");
    await writeFileAtomic(configPath, CONFIG_YAML.replace('["5.x", "4.x"]', '["4.x"]'));
    const setup = await loadCrewSetup({ ...baseEnv(repo), STERNWAY_CONFIG: configPath, SONAR_TOKEN: "sonar" }, stateRoot);
    expect(setup.config.lines).toEqual(["4.x"]);
    setup.cellDeps.supervisor.dispose();
  });
});
