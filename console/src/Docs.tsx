import { COMMAND_HELP, USAGE, type HelpTopic } from "../../src/cli-help.js";
import p from "./pages.module.css";

/** One CLI command from src/cli-help.ts: its usage line, what it does, and its exit codes. Built with the site. */
export function command(topic: HelpTopic, help = COMMAND_HELP[topic]) {
  const lines = help.split("\n");
  const usage = (lines[0] ?? "").replace("Usage: ", "");
  const blank = lines.findIndex(line => !line.trim());
  const end = lines.findIndex((line, index) => index > blank && !line.trim());
  const about = lines.slice(blank + 1, end < 0 ? undefined : end).map(line => line.trim()).join(" ");
  const start = lines.findIndex(line => line.startsWith("Exit codes:"));
  const exits = [];
  for (const line of start < 0 ? [] : lines.slice(start + 1)) {
    const text = line.trim();
    if (!text) break;
    const gap = text.indexOf("  ");
    exits.push({ code: text.slice(0, gap), meaning: text.slice(gap).trim() });
  }
  return { topic, usage, about, exits };
}

export const commands = (Object.keys(COMMAND_HELP) as HelpTopic[]).map(topic => command(topic));

const quickstart = [
  ["npm ci --ignore-scripts && npm run build", "Install and build from a clone."],
  ["npx sternway admit", "Admit Tirion as an Omega code worker, once."],
  ["npx sternway once --pr 7343 --dry-run", "Trace one fix and try its backport in a scratch clone. Nothing is published."],
  ["npx sternway night", "Run the night shift on the schedule in .sternway.yml."],
  ["npx sternway verify", "Check the newest committed night, offline."],
];

const fields = [
  ["source", "The branch fixes are merged into, usually main."],
  ["lines", "The supported release lines, newest first, for example 5.x and 4.x."],
  ["select", "Which merged pull requests count as fixes: labels and title prefixes."],
  ["since", "The earliest merge date the first night looks at."],
  ["tests", "perCell runs the fix's own test files, suite runs once per line, setup installs before any test, with timeouts."],
  ["lineOverrides", "Per line test commands, merged over tests on that line."],
  ["budget", "maxDiffRatio caps a backport's size against the fix; allowedExtraPaths lists files it may also touch."],
  ["sensitivePaths", "Paths that make the Pilot refuse a conflict for a person to handle."],
  ["trace", "How far the Tracer looks back: maxTags, maxProbes and the release tagPattern."],
  ["package", "The ecosystem and package name used in the OSV advisory."],
  ["sonar", "The SonarQube Cloud organization and project key the Assayer reads the gate from."],
  ["schedule", "passEveryMin between passes, nightHours per night, maxCellsPerPass."],
  ["pilot", "The small model the Pilot may ask when its rules cannot classify a conflict, and its timeout."],
  ["wright", "Tirion's timeout, and passEnv: the provider keys passed into its sandbox."],
  ["report", "issueNumber: the issue that gets one morning comment per night."],
  ["git", "identity: the name and email on Sternway's commits, set per command, never in a git config file."],
];

const environment = [
  ["GITHUB_TOKEN", "Fine-grained token for the repository: contents, pull requests and issues."],
  ["SONAR_TOKEN", "SonarQube Cloud user token. Sternway only reads with it."],
  ["PATIENT_REPO", "The repository as owner/name."],
  ["OMEGA_LIVE_MODEL", "The small model for the Pilot and the Purser."],
  ["TIRION_SETTINGS_PATH", "Absolute path to Tirion's settings with the provider profile. TIRION_HOME also works."],
  ["ANTHROPIC_API_KEY", "A provider key. OPENAI_API_KEY, GEMINI_API_KEY and OPENROUTER_API_KEY work too. Only keys named in wright.passEnv reach Tirion."],
  ["TIRION_PATH, OMEGA_PATH", "Optional absolute paths to the binaries. They are never looked up by bare name."],
  ["STERNWAY_CONFIG", "Optional: a local .sternway.yml instead of the one in the repository."],
  ["STERNWAY_SOURCE_REPO", "Optional: the git URL to clone, when it is not the GitHub URL of PATIENT_REPO."],
  ["STERNWAY_GIT_NAME, STERNWAY_GIT_EMAIL", "Optional: override the commit identity."],
];

function Table({ label, head, rows }: { label: string; head: [string, string]; rows: string[][] }) {
  return <div className={p.table}><table aria-label={label}>
    <thead><tr><th scope="col">{head[0]}</th><th scope="col">{head[1]}</th></tr></thead>
    <tbody>{rows.map(([name, text]) => <tr key={name}><th scope="row"><code>{name}</code></th><td>{text}</td></tr>)}</tbody>
  </table></div>;
}

/** `#/docs`: quickstart, configuration, the CLI with its exit codes, and the environment. */
export function Docs() {
  return <>
    <h1>Docs</h1>
    <nav className={p.toc} aria-label="On this page">
      {[["quickstart", "Quickstart"], ["configuration", "Configuration"], ["cli", "Commands"], ["environment", "Environment"]]
        .map(([id = "", label]) => <button key={id} onClick={() => document.getElementById(id)?.scrollIntoView({ block: "start" })}>{label}</button>)}
    </nav>
    <h2 id="quickstart">Quickstart</h2>
    <ol className={p.checks}>{quickstart.map(([cmd, text]) => <li key={cmd}><code>{cmd}</code> {text}</li>)}</ol>
    <h2 id="configuration">Configuration</h2>
    <p>Sternway reads <code>.sternway.yml</code> from the repository it works on. <code>.sternway.example.yml</code> in
      Sternway's repository has every field with a comment.</p>
    <Table label="Configuration fields" head={["Field", "What it sets"]} rows={fields} />
    <h2 id="cli">Commands</h2>
    <p>Generated from the CLI's own help text. <code>sternway &lt;command&gt; --help</code> prints the same.</p>
    {commands.map(item => <section key={item.topic} className={p.command} aria-label={`sternway ${item.topic}`}>
      <h3><code>sternway {item.topic}</code></h3>
      <pre role="region" aria-label={`Usage of sternway ${item.topic}`}><code>{item.usage}</code></pre>
      <p>{item.about}</p>
      <Table label={`Exit codes of sternway ${item.topic}`} head={["Exit code", "Meaning"]} rows={item.exits.map(({ code, meaning }) => [code, meaning])} />
    </section>)}
    <details className={p.command}><summary>Full usage</summary><pre role="region" aria-label="Full usage"><code>{USAGE}</code></pre></details>
    <h2 id="environment">Environment</h2>
    <Table label="Environment variables" head={["Variable", "What it is for"]} rows={environment} />
  </>;
}
