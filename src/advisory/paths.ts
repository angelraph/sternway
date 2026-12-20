// Where the Herald writes a fix's advisory draft: runs/<night>/advisories/<pr>.osv.json and <pr>.md.
import { basename, join } from "node:path";

export const ADVISORIES_DIR = "advisories";

export interface AdvisoryPaths {
  osv: string;
  md: string;
}

/** The two files of a fix's advisory draft under runs/<night> (`runDir`). */
export function advisoryPaths(runDir: string, pr: number): AdvisoryPaths {
  const dir = join(runDir, ADVISORIES_DIR);
  return { osv: join(dir, `${pr}.osv.json`), md: join(dir, `${pr}.md`) };
}

/** The .osv.json path as the PR body cites it: runs/<night>/advisories/<pr>.osv.json, with forward slashes. */
export function advisoryRelativePath(runDir: string, pr: number): string {
  return ["runs", basename(runDir), ADVISORIES_DIR, `${pr}.osv.json`].join("/");
}
