import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  admitArgs,
  admitWorker,
  buildWorkerManifest,
  isAdmitted,
  loadAdmission,
  manifestText,
  omegaCliAdmissionRunner,
  resolveOmegaCommand,
  scrubbedEnv,
  writeWorkerManifest,
  type AdmissionRequest,
  type AdmissionRunner,
} from "../../src/crew/admission.js";
import { createAdmitHandler } from "../../src/cli.js";
import { makeTempDir, removeTempDir } from "../helpers/child.js";

const tirion = { command: process.platform === "win32" ? "C:\\tools\\tirion.exe" : "/opt/tirion", args: [] };
const passedKit = { status: "passed", ready: true, kitId: "code-worker-adapter-kit-1", fingerprint: "f1" };

describe("the worker manifest", () => {
  it("is an Omega code-worker manifest for the tirion CLI: implementer with code_edit", () => {
    const manifest = buildWorkerManifest();
    expect(manifest).toMatchObject({
      protocol: "omega-delegated-worker-adapter-manifest/v0",
      adapterId: "sternway-wright-tirion",
      runtimeKind: "code_worker",
      command: "tirion",
      taskDelivery: "args",
      taskArgFlag: "--prompt",
      roles: ["implementer"],
      capabilityRefs: ["code_edit"],
      supportsResume: true,
    });
    expect(manifest.args).toEqual(expect.arrayContaining(["--prompt-permission-mode", "fail-on-ask"]));
    expect(JSON.stringify(manifest)).not.toMatch(/GITHUB_TOKEN|SONAR_TOKEN/);
  });

  it("matches the committed worker.manifest.json (regenerate with writeWorkerManifest)", async () => {
    const committed = await readFile(fileURLToPath(new URL("../../worker.manifest.json", import.meta.url)), "utf8");
    expect(committed.replaceAll("\r\n", "\n")).toBe(manifestText(buildWorkerManifest()));
  });

  it("is deterministic and carries the given absolute command", () => {
    expect(buildWorkerManifest()).toEqual(buildWorkerManifest());
    const absolute = buildWorkerManifest({ command: tirion.command, args: ["fake.mjs"] }, 60);
    expect(absolute.command).toBe(tirion.command);
    expect((absolute.args as string[]).slice(0, 1)).toEqual(["fake.mjs"]);
    expect(absolute.fingerprint).not.toBe(buildWorkerManifest().fingerprint);
  });
});

describe("admission", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await makeTempDir("admit");
  });

  afterEach(async () => {
    await removeTempDir(dir);
  });

  it("runs once with the absolute manifest and a trial task, and stores a passed kit", async () => {
    const requests: AdmissionRequest[] = [];
    const runner: AdmissionRunner = async (request) => {
      requests.push(request);
      return { exitCode: 0, kit: passedKit, output: "" };
    };
    const record = await admitWorker({ stateRoot: dir, tirion, runner, passEnv: ["ANTHROPIC_API_KEY", "GITHUB_TOKEN"], now: () => new Date("2026-12-19T12:00:00Z") });

    expect(record).toMatchObject({ status: "passed", ready: true, kitId: "code-worker-adapter-kit-1", kitFingerprint: "f1", command: tirion.command, exitCode: 0, admittedAt: "2026-12-19T12:00:00.000Z" });
    expect(record.manifestFingerprint).toMatch(/^[0-9a-f]{64}$/);
    const [request] = requests;
    expect(request?.passEnv).toEqual(["TIRION_HOME", "TIRION_SETTINGS_PATH", "ANTHROPIC_API_KEY"]);
    expect(JSON.parse(await readFile(request?.manifestPath ?? "", "utf8"))).toMatchObject({ command: tirion.command });
    expect(await readFile(request?.taskFile ?? "", "utf8")).toContain("ADMITTED.txt");
    expect(await loadAdmission(dir)).toEqual(record);
    expect(isAdmitted(record)).toBe(true);
  });

  it.each([
    ["a failed kit", { exitCode: 1, kit: { status: "failed", ready: false }, output: "gate execution failed" }, "failed"],
    ["no kit at all", { exitCode: 1, output: "omega crashed" }, "failed"],
    ["a blocked kit", { exitCode: 1, kit: { status: "blocked" }, output: "" }, "blocked"],
  ] as const)("stores %s as not admitted", async (_name, run, status) => {
    const record = await admitWorker({ stateRoot: dir, tirion, runner: async () => ({ ...run }) });
    expect(record.status).toBe(status);
    expect(record.ready).toBe(false);
    expect(record.detail).toBe(run.output);
    expect(isAdmitted(await loadAdmission(dir))).toBe(false);
  });

  it("reads a missing or unreadable record as not admitted", async () => {
    expect(await loadAdmission(dir)).toBeUndefined();
    await writeFile(join(dir, "admission.json"), "{torn");
    expect(await loadAdmission(dir)).toBeUndefined();
    await writeFile(join(dir, "admission.json"), '{"ready":true}');
    expect(await loadAdmission(dir)).toBeUndefined();
    expect(isAdmitted(undefined)).toBe(false);
  });

  it("rethrows a read error other than a missing file", async () => {
    await mkdir(join(dir, "admission.json"));
    await expect(loadAdmission(dir)).rejects.toThrow();
  });
});

describe("the Omega CLI", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await makeTempDir("omega");
  });

  afterEach(async () => {
    await removeTempDir(dir);
  });

  it("is resolved from OMEGA_PATH or npm's global folder, never by bare name", () => {
    const script = process.platform === "win32" ? "C:\\omega\\omega-launch.cjs" : "/omega/omega-launch.cjs";
    expect(resolveOmegaCommand({ OMEGA_PATH: script }, "linux", () => true, "/node")).toEqual({ command: "/node", args: [script] });
    const binary = process.platform === "win32" ? "C:\\omega\\omega.exe" : "/omega/omega";
    expect(resolveOmegaCommand({ OMEGA_PATH: binary }, "linux", () => true, "/node")).toEqual({ command: binary, args: [] });
    expect(() => resolveOmegaCommand({ OMEGA_PATH: "omega" })).toThrow("absolute");
    expect(resolveOmegaCommand({ APPDATA: "C:\\Users\\a\\AppData\\Roaming" }, "win32", () => true, "C:\\node\\node.exe").args[0]).toBe(
      join("C:\\Users\\a\\AppData\\Roaming", "npm", "node_modules", "@future-agi", "omega", "omega-launch.cjs"),
    );
    expect(resolveOmegaCommand({}, "linux", () => true, "/n/bin/node").args[0]).toBe(join("/n", "lib", "node_modules", "@future-agi", "omega", "omega-launch.cjs"));
    expect(() => resolveOmegaCommand({}, "linux", () => false, "/n/bin/node")).toThrow("Omega CLI not found");
  });

  it("builds the code-worker-admit command line with stores under the state folder", () => {
    const request: AdmissionRequest = { manifestPath: "m.json", taskFile: "t.md", cwd: "trial", passEnv: ["A", "B"], storeDir: "s", kitPath: "kit.json" };
    const args = admitArgs(request);
    expect(args.slice(0, 7)).toEqual(["delegated-work", "code-worker-admit", "m.json", "--task-file", "t.md", "--cwd", "trial"]);
    expect(args).toEqual(expect.arrayContaining(["--pass-env", "A", "--pass-env", "B", "--out", "kit.json", "--json", "--store", join("s", "delegated-work.json")]));
  });

  it("drops the tokens from the environment Omega runs with", () => {
    expect(scrubbedEnv({ PATH: "/bin", GITHUB_TOKEN: "x", sonar_token: "y", GH_TOKEN: "z" })).toEqual({ PATH: "/bin" });
  });

  it("runs the CLI and reads the kit it wrote", { timeout: 30_000 }, async () => {
    const fake = join(dir, "fake-omega.mjs");
    await writeFile(
      fake,
      [
        "import { writeFileSync } from 'node:fs';",
        "const args = process.argv.slice(2);",
        "const out = args[args.indexOf('--out') + 1];",
        "writeFileSync(out, JSON.stringify({ status: 'passed', ready: true, sawToken: process.env.GITHUB_TOKEN ?? null }));",
        "console.log('Code worker adapter admission: passed');",
      ].join("\n"),
    );
    const request: AdmissionRequest = { manifestPath: "m.json", taskFile: "t.md", cwd: dir, passEnv: [], storeDir: dir, kitPath: join(dir, "kit.json") };
    const run = await omegaCliAdmissionRunner(resolveOmegaCommand({ OMEGA_PATH: fake }), { ...process.env, GITHUB_TOKEN: "secret" })(request);
    expect(run).toMatchObject({ exitCode: 0, kit: { status: "passed", ready: true, sawToken: null } });
    expect(run.output).toContain("admission: passed");

    await writeFile(fake, "process.exit(3);");
    const failed = await omegaCliAdmissionRunner(resolveOmegaCommand({ OMEGA_PATH: fake }))({ ...request, kitPath: join(dir, "none.json") });
    expect(failed).toMatchObject({ exitCode: 3 });
    expect(failed.kit).toBeUndefined();
  });

  it("can regenerate the manifest file", async () => {
    const path = join(dir, "worker.manifest.json");
    await writeWorkerManifest(path);
    expect(await readFile(path, "utf8")).toBe(manifestText(buildWorkerManifest()));
  });
});

describe("sternway admit", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await makeTempDir("admit-cli");
  });

  afterEach(async () => {
    await removeTempDir(dir);
  });

  function io() {
    const out: string[] = [];
    const err: string[] = [];
    return { io: { out: (text: string) => void out.push(text), err: (text: string) => void err.push(text) }, out, err };
  }

  it("prints the status and exits 0 only when the kit passed", async () => {
    const passed = io();
    const handler = createAdmitHandler({ stateRoot: dir, tirion: () => tirion, runner: () => async () => ({ exitCode: 0, kit: passedKit, output: "" }), io: passed.io });
    await expect(handler({ kind: "admit" })).resolves.toBe(0);
    expect(passed.out.join("")).toContain("Tirion code-worker admission: passed");

    const failed = io();
    const failing = createAdmitHandler({ stateRoot: dir, tirion: () => tirion, runner: () => async () => ({ exitCode: 1, kit: { status: "failed" }, output: "eval failed" }), io: failed.io });
    await expect(failing({ kind: "admit" })).resolves.toBe(1);
    expect(failed.out.join("")).toContain("admission: failed");
    expect(failed.err.join("")).toContain("eval failed");
    expect(isAdmitted(await loadAdmission(dir))).toBe(false);
  });

  it("reports a missing tirion as an error", async () => {
    const captured = io();
    const handler = createAdmitHandler({
      stateRoot: dir,
      tirion: () => {
        throw new Error("tirion not found");
      },
      io: captured.io,
    });
    await expect(handler({ kind: "admit" })).resolves.toBe(1);
    expect(captured.err.join("")).toContain("sternway admit: tirion not found");
  });
});
