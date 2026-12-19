// Minimal path globs for repo-relative, '/'-separated paths: `**` spans folders, `*` and `?` do not.

const cache = new Map<string, RegExp>();

function escapeChar(char: string): string {
  return /[\\^$.+()[\]{}|]/.test(char) ? `\\${char}` : char;
}

/** Translates a glob into an anchored RegExp. `dir/**` matches everything below `dir`. */
export function globToRegExp(glob: string): RegExp {
  const cached = cache.get(glob);
  if (cached !== undefined) return cached;
  let source = "";
  for (let i = 0; i < glob.length; i++) {
    const char = glob.charAt(i);
    if (char === "*" && glob.charAt(i + 1) === "*") {
      const slashAfter = glob.charAt(i + 2) === "/";
      source += slashAfter ? "(?:.*/)?" : ".*";
      i += slashAfter ? 2 : 1;
    } else if (char === "*") {
      source += "[^/]*";
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += escapeChar(char);
    }
  }
  const regex = new RegExp(`^${source}$`);
  cache.set(glob, regex);
  return regex;
}

/** True when the path (backslashes are read as '/') matches at least one glob. */
export function matchesAnyGlob(path: string, globs: readonly string[]): boolean {
  const normalized = path.replaceAll("\\", "/");
  return globs.some((glob) => globToRegExp(glob).test(normalized));
}
