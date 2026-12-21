// Spawns a TypeScript fixture with plain node and kills it hard (SIGKILL / TerminateProcess).
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// --import takes a URL; a bare Windows path (C:\...) would be read as a URL scheme.
const hooks = new URL("./ts-hooks.mjs", import.meta.url).href;

export function fixturePath(name: string): string {
  return fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));
}

export async function makeTempDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), `sternway-${prefix}-`));
}

export async function removeTempDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

export interface ChildRun {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs a TypeScript file with plain node (the same hooks as the fixtures) to the end; a non-zero exit is a result, not an error. */
export function runTypeScript(path: string, args: readonly string[], timeoutMs = 20_000): Promise<ChildRun> {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, ["--no-warnings", "--import", hooks, path, ...args], { timeout: timeoutMs, encoding: "utf8" }, (error, stdout, stderr) => {
      if (error !== null && typeof error.code !== "number") {
        reject(error);
        return;
      }
      resolve({ code: error === null ? 0 : (error.code as number), stdout, stderr });
    });
  });
}

/** Starts the fixture and resolves once its stdout contains `marker`. */
export function spawnUntil(fixture: string, args: string[], marker: string): Promise<ChildProcess> {
  const child = spawn(process.execPath, ["--no-warnings", "--import", hooks, fixturePath(fixture), ...args], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  return new Promise((resolve, reject) => {
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk: Buffer) => {
      out += chunk.toString();
      if (out.includes(marker)) resolve(child);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      err += chunk.toString();
    });
    child.on("error", reject);
    child.on("exit", (code) => reject(new Error(`fixture ${fixture} exited (${code}) before "${marker}": ${err}`)));
  });
}

/** Kills the child with SIGKILL (no cleanup, no flush) and waits until it is gone. */
export function killHard(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    child.once("exit", () => resolve());
    child.kill("SIGKILL");
  });
}
