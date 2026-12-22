// @vitest-environment jsdom
import { join } from "node:path";
import { cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readSite, verifyLatest, type Site } from "../../scripts/console-data.js";
import { COMMAND_HELP, type HelpTopic } from "../../src/cli-help.js";
import { verifyNight } from "../../src/verify/verify.js";
import { Advisories } from "./Advisories.js";
import { App } from "./App.js";
import { Changelog } from "./Changelog.js";
import { Docs } from "./Docs.js";
import { How } from "./How.js";
import { Nights } from "./Nights.js";
import { sample } from "./sample.js";
import { primeSite } from "./site.js";
import { Trust } from "./Trust.js";
import { checks, Verify } from "./Verify.js";

const root = join(import.meta.dirname, "../..");
const fixtures = sample();
let site: Site;

beforeAll(async () => {
  // The site data exactly as the build writes it, with the verify result of the committed fixture night.
  const verified = await verifyLatest(join(root, "console/fixtures"), dir => verifyNight(dir));
  site = readSite(root, verified);
  await Promise.all([import("./Faq.js"), import("./Trust.js"), import("./NotFound.js"), import("./Footer.js")]);
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  primeSite(undefined);
  history.replaceState(null, "", "/");
});

describe("How it works", () => {
  it("hands off from Harbormaster to Purser, names both workflows, and where Tirion and SonarQube act", () => {
    render(<How section={null} />);
    const crew = within(screen.getByRole("list", { name: "The crew, in hand-off order" }));
    expect(crew.getAllByRole("heading", { level: 3 }).map(item => item.textContent?.replace(/(Tirion|SonarQube)$/, ""))).toEqual([
      "Harbormaster", "Tracer", "Surveyor", "Pilot", "Wright", "Assayer", "Registrar", "Herald", "Purser"]);
    expect(crew.getAllByRole("listitem").map(item => item.querySelector("code")?.textContent)).toEqual(
      ["01", "02", "03", "04", "05", "06", "07", "08", "09"]);
    expect(crew.getAllByText(/^Proves:/)).toHaveLength(9);
    expect(screen.getByRole("heading", { name: "Workflow one: trace-fix" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Workflow two: backport-cell" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Where Tirion is called" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Where SonarQube decides" })).toBeTruthy();
    // The diagram is HTML and CSS with a text alternative, not an image file.
    expect(screen.getByRole("img").tagName).toBe("DIV");
  });
});

describe("Trust", () => {
  it("shows every rule from docs/TRUST.md with the code that enforces it and the test that proves it", async () => {
    primeSite(site);
    render(<Trust />);
    expect(site.trust.length).toBeGreaterThanOrEqual(5);
    const rules = within(screen.getAllByRole("list")[0] as HTMLElement).getAllByRole("heading", { level: 2 });
    expect(rules).toHaveLength(site.trust.length);
    expect(rules.map(rule => rule.textContent)).toContainEqual(expect.stringMatching(/sternway\/sw-/));
    const links = screen.getAllByRole("link").map(link => link.getAttribute("href") ?? "");
    expect(links.some(href => href.includes("/blob/main/src/policy/"))).toBe(true);
    expect(links.some(href => href.includes("/blob/main/test/"))).toBe(true);
    expect(screen.getAllByRole("heading", { name: "Enforced in" })).toHaveLength(site.trust.length);
    expect(screen.getAllByRole("heading", { name: "Proven by" })).toHaveLength(site.trust.length);
  });

  it("shows the page's shape while the rules load", () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => undefined)));
    try {
      render(<Trust />);
      expect(screen.getByRole("status").getAttribute("aria-busy")).toBe("true");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("Verify", () => {
  it("lists the six checks from the CLI's help, the one command, and the latest committed result", () => {
    primeSite(site);
    render(<Verify />);
    expect(checks().map(check => check.id)).toEqual(["duration", "unattended", "resume", "idempotence", "gates", "integrity"]);
    expect(screen.getByRole("region", { name: "Command" }).textContent).toBe("npx github:angelraph/sternway verify");
    expect(site.verify?.night).toBe("2026-12-21");
    const table = within(screen.getByRole("table", { name: "Verify result for 2026-12-21" }));
    expect(table.getAllByRole("rowheader").map(cell => cell.textContent?.replace(" (not required)", ""))).toEqual(
      site.verify?.checks.map(check => check.title));
    expect(screen.getByRole("link", { name: "2026-12-21" }).getAttribute("href")).toBe("#/night/2026-12-21");
  });

  it("says so when no night has been committed", () => {
    primeSite({ ...site, verify: null });
    render(<Verify />);
    expect(screen.getByText(/No night has been committed yet/)).toBeTruthy();
  });
});

describe("FAQ", () => {
  it("opens and closes each answer with a real button, and opens one from its deep link", async () => {
    const user = userEvent.setup();
    history.replaceState(null, "", "#/faq?q=crash");
    render(<App />);
    const crash = await screen.findByRole("button", { name: /What happens if it crashes in the night/ });
    expect(crash.getAttribute("aria-expanded")).toBe("true");
    const answer = document.getElementById(crash.getAttribute("aria-controls") ?? "");
    expect(answer?.hidden).toBe(false);
    expect(answer?.textContent).toMatch(/checkpointed/);
    const merge = screen.getByRole("button", { name: /Does it ever merge a pull request/ });
    expect(merge.getAttribute("aria-expanded")).toBe("false");
    await user.click(merge);
    expect(merge.getAttribute("aria-expanded")).toBe("true");
    await user.click(crash);
    expect(crash.getAttribute("aria-expanded")).toBe("false");
    expect(answer?.hidden).toBe(true);
    expect(screen.getByRole("link", { name: "Link to: What does unknown mean?" }).getAttribute("href")).toBe("#/faq?q=unknown");
    expect(within(screen.getByRole("main")).getAllByRole("heading", { level: 2 }).map(item => item.textContent)).toEqual(
      ["Getting started", "Safety", "Results", "Cost"]);
  });
});

describe("Docs", () => {
  it("documents every CLI command from src/cli-help.ts with its exit codes, the config and the environment", () => {
    render(<Docs />);
    for (const topic of Object.keys(COMMAND_HELP) as HelpTopic[]) {
      const section = within(screen.getByRole("region", { name: `sternway ${topic}` }));
      const codes = section.getAllByRole("rowheader").map(cell => cell.textContent);
      expect(codes).toContain("0");
      expect(codes).toContain("2");
      expect(section.getByRole("region", { name: `Usage of sternway ${topic}` }).textContent).toBe(
        COMMAND_HELP[topic].split("\n")[0]?.replace("Usage: ", ""));
    }
    expect(within(screen.getByRole("table", { name: "Configuration fields" })).getByText("lines")).toBeTruthy();
    expect(within(screen.getByRole("table", { name: "Environment variables" })).getByText("GITHUB_TOKEN")).toBeTruthy();
  });
});

describe("Changelog", () => {
  it("has one entry per build prompt, newest first, each with a plain sentence", () => {
    primeSite(site);
    render(<Changelog />);
    const ids = within(screen.getByRole("list", { name: "Build log, newest first" })).getAllByRole("listitem")
      .map(item => item.querySelector("code")?.textContent);
    expect(ids[0]).toBe("P26");
    expect(ids.at(-1)).toBe("P1");
    expect(new Set(ids).size).toBe(ids.length);
    for (const entry of site.changelog) {
      expect(entry.summary).toMatch(/\.$/);
      expect(entry.summary).not.toMatch(/[\u2013\u2014]/);
    }
  });
});

describe("Nights and Advisories", () => {
  it("lists every committed night newest first with its facts, each linking to its night page", () => {
    render(<Nights data={fixtures.data} runs={fixtures.runs} />);
    const rows = within(screen.getByRole("table", { name: "Every night, newest first" })).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(fixtures.data.nights.length);
    const first = within(rows[0] as HTMLElement);
    expect(first.getByRole("link").getAttribute("href")).toBe(`#/night/${fixtures.data.nights[0]?.date}`);
    expect(first.getAllByRole("cell")[2]?.textContent).toBe(String(fixtures.data.nights[0]?.resumes));
    expect(first.getAllByRole("cell")[4]?.textContent).toMatch(/^\d+ passed · \d+ failed$/);
  });

  it("marks a short run next to its date and still lists it", () => {
    const [night] = fixtures.data.nights;
    const nights = [{ ...night, date: "2026-12-22", short: true as const, hours: 1 }, { ...night, date: "2026-12-21", hours: 6 }];
    render(<Nights data={{ ...fixtures.data, nights: nights as typeof fixtures.data.nights }} runs={fixtures.runs} />);
    const rows = within(screen.getByRole("table", { name: "Every night, newest first" })).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[0] as HTMLElement).getByText("short run, 1 h")).toBeTruthy();
    expect(within(rows[1] as HTMLElement).queryByText(/short run/)).toBeNull();
  });

  it("shows every OSV draft with its affected range per line and a link to its JSON", () => {
    render(<Advisories data={fixtures.data} runs={fixtures.runs} />);
    const drafts = fixtures.runs.flatMap(run => run.advisories);
    expect(drafts.length).toBeGreaterThan(0);
    const first = drafts[0];
    const ranges = within(screen.getByRole("table", { name: `Affected ranges in ${first?.record.id}` }));
    expect(ranges.getAllByRole("rowheader").length).toBeGreaterThan(0);
    expect(screen.getAllByRole("link", { name: "OSV JSON" })[0]?.getAttribute("href")).toMatch(
      new RegExp(`/console/fixtures/runs/\\d{4}-\\d\\d-\\d\\d/advisories/${first?.fix}\\.osv\\.json$`));
  });
});

describe("Not found", () => {
  it("is a real page with links back", async () => {
    history.replaceState(null, "", "#/nowhere");
    render(<App data={fixtures.data} runs={fixtures.runs} />);
    await screen.findByRole("heading", { name: "Not found" });
    expect(screen.getByRole("link", { name: /Return to morning/ }).getAttribute("href")).toBe("#/morning");
    expect(screen.getByRole("link", { name: /Overview/ }).getAttribute("href")).toBe("#/");
  });
});
