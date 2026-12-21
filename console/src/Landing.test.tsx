// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConsoleData } from "../../scripts/console-data.js";
import { clock } from "./evidence.js";
import { Landing } from "./Landing.js";
import { cellStep, HeroWindow, LandingMore, say } from "./LandingMore.js";
import { reducedMotion, sample, screenMedia } from "./sample.js";

const { data, runs, run } = sample();
const empty: ConsoleData = { nights: [], fixes: [], lines: [], bench: [], audit: null, meta: { sample: false } };
const href = (name: string | RegExp) => screen.getByRole("link", { name }).getAttribute("href");
const matrix = () => within(screen.getByRole("table", { name: "Exposure matrix of the latest night" }));
const events = () => within(screen.getByRole("list", { name: "The final events of the latest night" })).getAllByRole("listitem");

// Reduced motion unless a test says otherwise, so every figure is final at once.
beforeEach(() => vi.stubGlobal("matchMedia", screenMedia(reducedMotion(true))));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Landing", () => {
  it("paints the announcement, the statement and both buttons first, then the latest night in a window", async () => {
    render(<Landing data={data} runs={runs} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Every fix reaches every release line that needs it. By morning, with proof.");
    const announcement = await screen.findByRole("link", { name: /Read the morning report/ });
    expect(announcement.textContent).toBe("Night of 2026-12-21: 3 fixes traced, 4 lines proven.Read the morning report →");
    expect(announcement.getAttribute("href")).toBe("#/morning");
    expect(href("Open the console")).toBe("#/morning");
    expect(href("How it works")).toBe("#/how");
    const window = await screen.findByRole("figure", { name: "The latest night" });
    expect(within(window).getByText("2026-12-21")).toBeTruthy();
  });

  it("uses the latest night's real data for the hero matrix", () => {
    render(<HeroWindow data={data} run={run} />);
    expect(matrix().getAllByRole("row").map(row => row.textContent)).toEqual([
      "Fix5.x4.x",
      "#7343◧Backported□Unaffected",
      "#7287■Affected⊘Refused",
      "#7380⬚Unknown□Unaffected",
    ]);
    expect(matrix().getByRole("link", { name: /Backported/ }).getAttribute("aria-description"))
      .toBe("npx tap test/http2.test.js · exit 1 · 87b11c2");
    expect(matrix().getByRole("link", { name: "#7287" }).getAttribute("href")).toBe("#/fix/7287");
  });

  it("totals the proof line across committed nights", () => {
    render(<LandingMore data={data} runs={runs} />);
    const proof = within(screen.getByRole("list", { name: "Totals across committed nights" }));
    expect(proof.getAllByRole("listitem").map(item => item.textContent)).toEqual([
      "3 fixes traced", "4 lines proven", "1 backport drafted", "6.2 hours unattended", "1 SonarQube gate passed"]);
    cleanup();
    // A second night adds to every total except the fixes, which are counted once.
    const second = { ...run, date: "2026-12-20" };
    render(<LandingMore data={data} runs={[run, second]} />);
    expect(within(screen.getByRole("list", { name: "Totals across committed nights" })).getAllByRole("listitem")
      .map(item => item.textContent)).toEqual([
      "3 fixes traced", "8 lines proven", "2 backports drafted", "12.4 hours unattended", "2 SonarQube gates passed"]);
  });

  it("lists the final eight events of the latest night in order, each linking to its timeline", () => {
    render(<LandingMore data={data} runs={runs} />);
    const last = run.events.slice(-8);
    const items = events();
    expect(items.map(item => item.querySelector("time")?.textContent)).toEqual(last.map(row => clock(row.ts)));
    expect(items.map(item => item.querySelector("span")?.textContent)).toEqual(last.map(say));
    expect(items.at(-1)?.textContent).toBe("05:14:00SternwayThe night ended.");
    expect(items.find(item => item.textContent.includes("pull request"))?.textContent)
      .toBe("04:05:00RegistrarOpened a draft pull request #101 for #7343 on 5.x.");
    for (const item of items) expect(within(item).getByRole("link").getAttribute("href")).toBe("#/night/2026-12-21");
  });

  it("sends every link to the right route", () => {
    render(<LandingMore data={data} runs={runs} />);
    const flow = within(screen.getByRole("heading", { name: "How a night works" }).nextElementSibling as HTMLElement);
    expect(flow.getAllByRole("link").map(link => [link.textContent, link.getAttribute("href")])).toEqual([
      ["01TraceFind the commit that introduced the bug.", "#/how?s=trace"],
      ["02ProveRun the fix's test on every line.", "#/how?s=prove"],
      ["03BackportTirion writes the change.", "#/how?s=backport"],
      ["04GateSonarQube checks it on the target line.", "#/how?s=gate"],
    ]);
    expect(screen.getByRole("region", { name: "Command" }).textContent).toBe("npx github:angelraph/sternway verify");
    const checks = within(screen.getByRole("list", { name: "The six checks" })).getAllByRole("link");
    expect(checks).toHaveLength(6);
    for (const link of checks) expect(link.getAttribute("href")).toBe("#/verify");
    expect(href(/See the backport debt/)).toBe("#/debt");
    expect(screen.getByRole("link", { name: /See the backport debt/ }).textContent).toMatch(/^\d+ fix(es)? reached main but never/);
    expect(href(/Source on GitHub/)).toBe("https://github.com/angelraph/sternway");
    expect(href("FAQ")).toBe("#/faq");
    expect(screen.getByText("Built with Tirion, runs on Omega, gated by SonarQube.")).toBeTruthy();
  });

  it("copies the verify command", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(<LandingMore data={data} runs={runs} />);
    await act(async () => screen.getByRole("button", { name: "Copy" }).click());
    expect(writeText).toHaveBeenCalledWith("npx github:angelraph/sternway verify");
    expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
  });

  it("renders every cell and event final once, revealing them in event order with CSS delays only", () => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", screenMedia(reducedMotion(false)));
    render(<><HeroWindow data={data} run={run} /><LandingMore data={data} runs={runs} /></>);
    // No timer is left to re-render anything.
    expect(vi.getTimerCount()).toBe(0);
    const cells = matrix().getAllByRole("link").filter(link => link.getAttribute("aria-description"));
    expect(cells.map(cell => cell.textContent).sort((a, b) => a.localeCompare(b))).toEqual(
      ["■Affected", "□Unaffected", "□Unaffected", "◧Backported", "⬚Unknown", "⊘Refused"].sort((a, b) => a.localeCompare(b)));
    const delays = cells.map(cell => ({ href: cell.getAttribute("href"), text: cell.textContent,
      delay: (cell.firstElementChild as HTMLElement).style.getPropertyValue("--delay") }))
      .sort((a, b) => Number.parseInt(a.delay) - Number.parseInt(b.delay));
    expect(cellStep(6)).toBe(240);
    expect(delays.map(item => item.delay)).toEqual(["0ms", "240ms", "480ms", "720ms", "960ms", "1200ms"]);
    // 7343 on 4.x is proved unaffected first, and the last cell settles within 2.5 seconds.
    expect(delays[0]).toMatchObject({ href: "#/fix/7343", text: "□Unaffected" });
    expect(Number.parseInt(delays.at(-1)?.delay ?? "") + 240).toBeLessThan(2500);
    expect(events().map(item => item.style.getPropertyValue("--delay")))
      .toEqual(["0ms", "180ms", "360ms", "540ms", "720ms", "900ms", "1080ms", "1260ms"]);
  });

  it("keeps the last cell within 2.5 seconds on a large night", () => {
    expect(cellStep(40) * 39 + 240).toBeLessThanOrEqual(2500);
  });

  it("shows everything at once under reduced motion, with no animation", () => {
    render(<><HeroWindow data={data} run={run} /><LandingMore data={data} runs={runs} /></>);
    for (const cell of matrix().getAllByRole("link").filter(link => link.getAttribute("aria-description"))) {
      expect((cell.firstElementChild as HTMLElement).getAttribute("style")).toBeNull();
    }
    for (const item of events()) expect(item.getAttribute("style")).toBeNull();
  });

  it("never invents a number when no night has been recorded", async () => {
    render(<Landing data={empty} runs={[]} />);
    expect(await screen.findByText(/No nights recorded yet/)).toBeTruthy();
    expect(await screen.findByText("The first committed night will appear here.")).toBeTruthy();
    await screen.findByRole("heading", { name: "How a night works" });
    expect(screen.queryByRole("list", { name: "Totals across committed nights" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Last night, as it happened" })).toBeNull();
    expect(screen.queryByRole("link", { name: /morning report/ })).toBeNull();
  });

  it("paints the statement before the data arrives, holding the space for the rest", () => {
    render(<Landing data={undefined} runs={[]} />);
    expect(screen.getByRole("heading", { level: 1 })).toBeTruthy();
    expect(screen.queryByRole("figure")).toBeNull();
    expect(href("Open the console")).toBe("#/morning");
  });
});
