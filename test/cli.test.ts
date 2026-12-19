import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { USAGE, UsageError, isEntryPoint, main, parseCommand } from "../src/cli.js";

describe("parseCommand", () => {
  it.each(["night", "bench", "report", "admit"] as const)("parses %s", (name) => {
    expect(parseCommand([name])).toEqual({ kind: name });
  });

  it.each([[[]], [["help"]], [["--help"]], [["-h"]]])("treats %j as help", (argv) => {
    expect(parseCommand(argv)).toEqual({ kind: "help" });
  });

  it("parses once --pr N", () => {
    expect(parseCommand(["once", "--pr", "7343"])).toEqual({ kind: "once", pr: 7343 });
  });

  it("parses once --pr N --line L, including the = form", () => {
    expect(parseCommand(["once", "--pr=7343", "--line", "5.x"])).toEqual({ kind: "once", pr: 7343, line: "5.x" });
  });

  it.each([
    [["once"], "--pr is required"],
    [["once", "--line", "5.x"], "--pr is required"],
    [["once", "--pr", "0"], "positive integer"],
    [["once", "--pr", "-3"], ""],
    [["once", "--pr", "12a"], "positive integer"],
    [["once", "--pr", "1.5"], "positive integer"],
    [["once", "--pr", "1", "--line", " "], "--line must not be empty"],
    [["once", "--pr", "1", "--force"], "once:"],
    [["once", "--pr", "1", "extra"], "once:"],
    [["once", "--pr"], "once:"],
    [["night", "--pr", "1"], "night:"],
    [["bench", "extra"], "bench:"],
    [["deploy"], 'unknown command "deploy"'],
  ])("rejects %j", (argv, message) => {
    expect(() => parseCommand(argv)).toThrow(UsageError);
    expect(() => parseCommand(argv)).toThrow(message);
  });
});

function captureIo() {
  const io = { out: vi.fn<(text: string) => void>(), err: vi.fn<(text: string) => void>() };
  return io;
}

describe("main", () => {
  it("prints usage and exits 0 for help", async () => {
    const io = captureIo();
    await expect(main([], {}, io)).resolves.toBe(0);
    expect(io.out).toHaveBeenCalledWith(USAGE);
  });

  it("exits 2 with usage on a usage error", async () => {
    const io = captureIo();
    await expect(main(["once"], {}, io)).resolves.toBe(2);
    expect(io.err.mock.calls[0]?.[0]).toContain("--pr is required");
    expect(io.err.mock.calls[0]?.[0]).toContain(USAGE);
  });

  it("exits 1 when the command has no handler yet", async () => {
    const io = captureIo();
    await expect(main(["night"], {}, io)).resolves.toBe(1);
    expect(io.err).toHaveBeenCalledWith('sternway: "night" is not implemented yet\n');
  });

  it("dispatches the parsed command to its handler", async () => {
    const once = vi.fn(async () => 0);
    await expect(main(["once", "--pr", "9", "--line", "4.x"], { once }, captureIo())).resolves.toBe(0);
    expect(once).toHaveBeenCalledWith({ kind: "once", pr: 9, line: "4.x" });
  });

  it("writes to process stdout and stderr by default", async () => {
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      await expect(main(["--help"])).resolves.toBe(0);
      await expect(main(["bench"])).resolves.toBe(1);
      expect(stdout).toHaveBeenCalledWith(USAGE);
      expect(stderr).toHaveBeenCalledWith('sternway: "bench" is not implemented yet\n');
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
    }
  });

  it("rethrows unexpected errors", async () => {
    const boom = new Error("boom");
    const report = vi.fn(async () => {
      throw boom;
    });
    await expect(main(["report"], { report }, captureIo())).rejects.toBe(boom);
  });
});

describe("isEntryPoint", () => {
  const here = fileURLToPath(import.meta.url);

  it("is true when the script path is this module", () => {
    expect(isEntryPoint(pathToFileURL(here).href, here)).toBe(true);
  });

  it("is false for another module or no script", () => {
    expect(isEntryPoint("file:///elsewhere/cli.js", here)).toBe(false);
    expect(isEntryPoint(import.meta.url, undefined)).toBe(false);
  });
});
