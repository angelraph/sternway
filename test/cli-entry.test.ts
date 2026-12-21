// The `sternway` binary: package.json's bin entry, the shebang that makes it run on Linux and through npm's
// Windows shim, and the CLI's help run as a real process (src/cli.ts through Node's type stripping, no build).
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { COMMAND_HELP, USAGE } from "../src/cli.js";
import { runTypeScript } from "./helpers/child.js";

const root = new URL("../", import.meta.url);
const cliSource = fileURLToPath(new URL("src/cli.ts", root));
/** A loaded machine can take far longer than runTypeScript's 20 s default to start node and strip the types. */
const CHILD_TIMEOUT_MS = 60_000;

function runCli(args: readonly string[]) {
  return runTypeScript(cliSource, args, CHILD_TIMEOUT_MS);
}

async function readJson(path: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(new URL(path, root), "utf8")) as Record<string, unknown>;
}

describe("the sternway bin entry", () => {
  it("points bin and start at dist/cli.js, which the build emits from src/cli.ts", async () => {
    const pkg = await readJson("package.json");
    expect(pkg.bin).toEqual({ sternway: "dist/cli.js" });
    expect(pkg.type).toBe("module");
    expect((pkg.scripts as Record<string, string>).start).toBe("node dist/cli.js");
    const build = await readJson("tsconfig.build.json");
    expect(build.compilerOptions).toMatchObject({ noEmit: false, rootDir: "src", outDir: "dist" });
    expect(build.include).toEqual(["src"]);
  });

  it("starts src/cli.ts with a node shebang on its very first line", async () => {
    const source = await readFile(cliSource, "utf8");
    const [first = ""] = source.split("\n");
    expect(first.replace("\r", "")).toBe("#!/usr/bin/env node");
  });
});

// Each test runs one child, so the test timeout only has to stay above one child timeout.
describe("the CLI as a process", { timeout: CHILD_TIMEOUT_MS + 30_000 }, () => {
  it("prints the usage with exit 0 for --help", async () => {
    const run = await runCli(["--help"]);
    expect(run).toMatchObject({ code: 0, stdout: USAGE, stderr: "" });
    expect(run.stdout).toContain("Exit codes:");
  });

  it.each([
    [["night", "--help"], "night"],
    [["once", "-h"], "once"],
    [["bench", "pick", "--help"], "bench pick"],
    [["help", "admit"], "admit"],
  ] as const)("prints %j with exit 0", async (argv, topic) => {
    const run = await runCli(argv);
    expect(run).toMatchObject({ code: 0, stdout: COMMAND_HELP[topic] });
  });

  it("prints the usage on stderr and exits 2 for an unknown command", async () => {
    const run = await runCli(["deploy"]);
    expect(run.code).toBe(2);
    expect(run.stdout).toBe("");
    expect(run.stderr).toBe(`sternway: unknown command "deploy"\n\n${USAGE}`);
  });
});
