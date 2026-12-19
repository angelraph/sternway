// .sternway.yml schema (SPEC section 7). The zod schema lands with the config prompt (P2).
import type { LineName } from "./types.js";

export interface SternwayConfig {
  source: LineName;
  lines: LineName[];
  select: { labels: string[]; titlePrefixes: string[] };
  since: string;
  tests: { perCell: string; suite: string; timeoutSec: number };
  budget: { maxDiffRatio: number; allowedExtraPaths: string[] };
  sensitivePaths: string[];
  trace: { maxTags: number; maxProbes: number; tagPattern: string };
  package: { ecosystem: "npm"; name: string };
  sonar: { organization: string; projectKey: string };
  schedule: { passEveryMin: number; nightHours: number };
}
