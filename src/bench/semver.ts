// A small, pure semver helper for TraceBench: versions, comparisons and the range forms GitHub advisories use
// (">= 4.0.0, < 4.29.1", ">=4.0.0 <4.29.1", "<= 3.29.4", "= 1.2.3", alternatives joined by "||").
// Parsed by scanning characters, not with regexes, so no pattern with ambiguous repetition is involved (S5852).

export interface Version {
  major: number;
  minor: number;
  patch: number;
  /** Prerelease identifiers ("rc", "1" for 1.0.0-rc.1); empty for a release. */
  pre: string[];
}

export type Operator = "<" | "<=" | ">" | ">=" | "=";

export interface Comparator {
  op: Operator;
  version: Version;
}

/** Alternatives (||) of comparator sets that must all hold. */
export type Range = Comparator[][];

const OPERATORS: ReadonlySet<string> = new Set(["<", "<=", ">", ">=", "=", "=="]);

function isDigits(text: string): boolean {
  if (text === "") return false;
  for (const char of text) if (char < "0" || char > "9") return false;
  return true;
}

/** "1.2.3", "v1.2.3", "1.2.3-rc.1" or "1.2.3+build"; undefined for anything else (wildcards included). */
export function parseVersion(text: string): Version | undefined {
  let rest = text.trim();
  if (rest.startsWith("v") || rest.startsWith("V")) rest = rest.slice(1);
  const plus = rest.indexOf("+");
  if (plus !== -1) rest = rest.slice(0, plus);
  const dash = rest.indexOf("-");
  const core = dash === -1 ? rest : rest.slice(0, dash);
  const pre = dash === -1 ? [] : rest.slice(dash + 1).split(".");
  const parts = core.split(".");
  if (parts.length !== 3 || !parts.every(isDigits) || pre.some((id) => id === "")) return undefined;
  const [major = 0, minor = 0, patch = 0] = parts.map(Number);
  return { major, minor, patch, pre };
}

export function formatVersion(version: Version): string {
  const core = `${version.major}.${version.minor}.${version.patch}`;
  return version.pre.length === 0 ? core : `${core}-${version.pre.join(".")}`;
}

function compareIdentifiers(a: string, b: string): number {
  const numeric = isDigits(a) && isDigits(b);
  if (numeric) return Number(a) - Number(b);
  if (isDigits(a)) return -1;
  if (isDigits(b)) return 1;
  return a.localeCompare(b);
}

function comparePre(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return b.length - a.length; // a release sorts after its prereleases
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const order = compareIdentifiers(a[i] ?? "", b[i] ?? "");
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

/** Negative, zero or positive, as a compare function for sort(). */
export function compareVersions(a: Version, b: Version): number {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch || comparePre(a.pre, b.pre);
}

function holds(comparator: Comparator, version: Version): boolean {
  const order = compareVersions(version, comparator.version);
  switch (comparator.op) {
    case "<":
      return order < 0;
    case "<=":
      return order <= 0;
    case ">":
      return order > 0;
    case ">=":
      return order >= 0;
    default:
      return order === 0;
  }
}

function isOperatorChar(char: string): boolean {
  return char === "<" || char === ">" || char === "=";
}

function isSeparator(char: string): boolean {
  return char === " " || char === "," || char === "\t";
}

/** The index of the first character from `from` on that `accept` refuses (or the end). */
function scanWhile(text: string, from: number, accept: (char: string) => boolean): number {
  let i = from;
  while (i < text.length && accept(text.charAt(i))) i++;
  return i;
}

function isVersionChar(char: string): boolean {
  return !isSeparator(char) && !isOperatorChar(char);
}

function toComparator(op: string, token: string): Comparator | undefined {
  const version = parseVersion(token);
  const normalized = op === "" || op === "==" ? "=" : op;
  if (version === undefined || !OPERATORS.has(normalized)) return undefined;
  return { op: normalized as Operator, version };
}

/** The comparators of one alternative; undefined when a token is not `<op>?<version>`. */
function parseComparators(text: string): Comparator[] | undefined {
  const comparators: Comparator[] = [];
  let i = scanWhile(text, 0, isSeparator);
  while (i < text.length) {
    const opEnd = scanWhile(text, i, isOperatorChar);
    const versionStart = scanWhile(text, opEnd, (char) => char === " ");
    const versionEnd = scanWhile(text, versionStart, isVersionChar);
    const comparator = toComparator(text.slice(i, opEnd), text.slice(versionStart, versionEnd));
    if (comparator === undefined) return undefined;
    comparators.push(comparator);
    i = scanWhile(text, versionEnd, isSeparator);
  }
  return comparators.length === 0 ? undefined : comparators;
}

/** Parses an advisory range; undefined when any part is not understood (it is never guessed). */
export function parseRange(text: string): Range | undefined {
  const alternatives = text.split("||").map(parseComparators);
  if (alternatives.length === 0 || alternatives.some((set) => set === undefined)) return undefined;
  return alternatives as Range;
}

export function satisfies(version: Version, range: Range): boolean {
  return range.some((set) => set.every((comparator) => holds(comparator, version)));
}

/** True when `version` text is inside the range text; undefined when either does not parse. */
export function inRange(version: string, range: string): boolean | undefined {
  const parsedVersion = parseVersion(version);
  const parsedRange = parseRange(range);
  if (parsedVersion === undefined || parsedRange === undefined) return undefined;
  return satisfies(parsedVersion, parsedRange);
}
