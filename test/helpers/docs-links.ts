// Offline link checks for the files a reader can click through: no network, no git. Each failure names the file and the link.
import { globSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { nights, readTrust, readUpstreamLinks } from "../../scripts/console-data.js";

/** The Markdown files whose relative links and images must resolve (globs, relative to the repository root). */
export const LINKED_DOCS = ["README.md", "AUDIT.md", "SUBMISSION.md", "AGENTS.md", "docs/*.md", "video/README.md",
  "runs/*/morning-report.md", "runs/*/advisories/*.md"];

const posix = (name: string) => name.replaceAll("\\", "/");

/** The line without its inline code spans, so a link that is shown as code is not checked. */
function withoutCode(line: string) {
  let kept = "";
  let at = 0;
  while (at < line.length) {
    if (line[at] !== "`") {
      kept += line[at];
      at += 1;
      continue;
    }
    let ticks = 1;
    while (line[at + ticks] === "`") ticks += 1;
    const end = line.indexOf("`".repeat(ticks), at + ticks);
    if (end < 0) return kept + line.slice(at);
    at = end + ticks;
  }
  return kept;
}

/** The bare target of `[text](target "title")` and `[text](<target>)`. */
function bare(raw: string) {
  const text = raw.trim();
  if (text.startsWith("<")) return text.slice(1, Math.max(1, text.indexOf(">")));
  const space = text.search(/\s/);
  return space < 0 ? text : text.slice(0, space);
}

function inlineTargets(line: string) {
  const found: string[] = [];
  let from = 0;
  for (;;) {
    const open = line.indexOf("](", from);
    if (open < 0) return found;
    let depth = 1;
    let end = open + 2;
    while (end < line.length && depth > 0) {
      if (line[end] === "(") depth += 1;
      else if (line[end] === ")") depth -= 1;
      end += 1;
    }
    if (depth === 0) found.push(bare(line.slice(open + 2, end - 1)));
    from = open + 2;
  }
}

function attributeTargets(line: string) {
  const found: string[] = [];
  for (const attribute of ['src="', 'href="']) {
    let from = 0;
    for (;;) {
      const open = line.indexOf(attribute, from);
      if (open < 0) break;
      const start = open + attribute.length;
      const end = line.indexOf('"', start);
      if (end < 0) break;
      found.push(line.slice(start, end));
      from = end;
    }
  }
  return found;
}

/** Every link and image target in a Markdown file: inline, reference definitions and HTML `src` and `href`. Code is skipped. */
export function linkTargets(markdown: string) {
  const found: string[] = [];
  let fenced = false;
  for (const raw of markdown.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const line = withoutCode(raw);
    found.push(...inlineTargets(line), ...attributeTargets(line));
    const definition = trimmed.indexOf("]:");
    if (trimmed.startsWith("[") && !trimmed.startsWith("[^") && definition > 0) found.push(bare(trimmed.slice(definition + 2)));
  }
  return found;
}

/** The file a relative link names, or undefined when GitHub would not read it as a path in this repository. */
function localPath(target: string) {
  const colon = target.indexOf(":");
  const slash = target.indexOf("/");
  const scheme = colon > 0 && (slash < 0 || colon < slash);
  if (!target || scheme || target.startsWith("//") || target.startsWith("#") || target.includes("{{")) return undefined;
  const end = [target.indexOf("#"), target.indexOf("?")].filter(at => at >= 0).sort((a, b) => a - b)[0] ?? target.length;
  const path = target.slice(0, end);
  try {
    return path ? decodeURIComponent(path) : undefined;
  } catch {
    return path;
  }
}

/** Every relative link and image in the documents, resolved against the file that holds it. */
export function relativeLinkFailures(root: string) {
  const failures: string[] = [];
  const files = LINKED_DOCS.flatMap(pattern => globSync(pattern, { cwd: root })).map(posix)
    .filter((name, index, all) => all.indexOf(name) === index).sort((a, b) => a.localeCompare(b));
  for (const file of files) {
    for (const target of linkTargets(readFileSync(join(root, file), "utf8"))) {
      const path = localPath(target);
      if (path === undefined) continue;
      const found = path.startsWith("/") ? resolve(root, `.${path}`) : resolve(root, dirname(file), path);
      const inside = relative(root, found);
      if (inside.startsWith("..") || isAbsolute(inside)) failures.push(`${file}: ${target} leaves the repository`);
      else if (!exists(found)) failures.push(`${file}: ${target} does not exist`);
    }
  }
  return failures;
}

function exists(path: string) {
  try {
    return statSync(path).isFile() || statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isFile(path: string) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Every place in docs/TRUST.md that the Trust page turns into a file link, parsed by the console's own reader. */
export function trustFailures(root: string) {
  const failures: string[] = [];
  for (const rule of readTrust(root)) {
    for (const { file } of [...rule.code, ...rule.tests]) {
      if (file && !isFile(join(root, file))) failures.push(`docs/TRUST.md: ${file} is not a file (rule: ${rule.rule.slice(0, 50)})`);
    }
  }
  return failures;
}

const PULL = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g;

/**
 * In each night, a link to a PR whose number is one of the night's fixes must use the night's upstream, and must not be
 * there at all when runs/upstream-links.json replaces that fix's link. A link to the fork's own draft PR is not a fix link.
 */
export function fixLinkFailures(root: string) {
  const failures: string[] = [];
  const overrides = readUpstreamLinks(root);
  for (const night of nights(root)) {
    const fixes = new Set(night.fixes);
    const dir = `runs/${night.date}`;
    const files = ["*.md", "advisories/*.md", "advisories/*.osv.json"].flatMap(pattern => globSync(pattern, { cwd: join(root, dir) }))
      .map(name => `${dir}/${posix(name)}`).sort((a, b) => a.localeCompare(b));
    for (const file of files) {
      for (const [link, repo = "", number = ""] of readFileSync(join(root, file), "utf8").matchAll(PULL)) {
        const fix = Number(number);
        const override = overrides[number];
        if (!fixes.has(fix)) continue;
        if (override) failures.push(`${file}: ${link} is a PR link, but runs/upstream-links.json replaces it with ${override.url}`);
        else if (night.upstream && repo !== night.upstream) failures.push(`${file}: ${link} links fix #${fix} on ${repo}, not on the upstream ${night.upstream}`);
      }
    }
  }
  return failures;
}
