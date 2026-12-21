// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ConsoleData } from "../../scripts/console-data.js";
import { Landing } from "./Landing.js";
import { sample } from "./sample.js";

const { data, runs } = sample();
const empty: ConsoleData = { nights: [], fixes: [], lines: [], bench: [], audit: null, meta: { sample: false } };
const figures = () => within(document.querySelector("dl[aria-label='Latest figures']") as HTMLElement);
const value = (label: string) => figures().getByText(label).nextElementSibling?.textContent;

afterEach(cleanup);

describe("Landing", () => {
  it("states the promise, then figures from the latest night, the three steps and the crew in order", async () => {
    render(<Landing data={data} runs={runs} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "When a fix lands, Sternway proves which release lines still ship the bug, then backports it overnight, gated by SonarQube.");
    expect(value("Latest night")).toBe("2026-12-21");
    expect(value("Fixes checked")).toBe(String(data.nights[0]?.fixes.length));
    expect(value("Lines affected")).toMatch(/^\d+$/);
    expect(value("Lines backported")).toMatch(/^\d+$/);
    // Below the fold is its own chunk, so it arrives after the figures.
    const steps = within((await screen.findByRole("heading", { name: "How a night works" })).nextElementSibling as HTMLElement);
    expect(steps.getAllByRole("listitem").map(item => item.querySelector("b")?.textContent)).toEqual(["Prove.", "Port.", "Report."]);
    const crew = screen.getByRole("list", { name: /The crew/ });
    expect(within(crew).getAllByRole("listitem").map(item => item.querySelector("b")?.textContent)).toEqual([
      "Harbormaster", "Tracer", "Surveyor", "Pilot", "Wright (Tirion)", "Assayer", "Registrar", "Herald", "Purser"]);
    expect(crew.querySelectorAll("i")).toHaveLength(8);
    expect(screen.getByRole("link", { name: /Latest night/ }).getAttribute("href")).toBe("#/night/2026-12-21");
    expect(screen.getByRole("link", { name: /Benchmark results/ }).getAttribute("href")).toBe("#/bench");
    expect(screen.getByRole("link", { name: /Source on GitHub/ }).getAttribute("href")).toBe("https://github.com/angelraph/sternway");
  });

  it("shows bench agreement only when a headline records it", () => {
    const headline = { cases: 25, exposureAgreed: 21, handMade: 20, behaviourMatched: 18, medianSizeRatio: 1, medianCostUsd: 0.1 };
    const bench = [{ track: "bench", date: "2026-12-21", headline, cases: [] }];
    render(<Landing data={{ ...data, bench }} runs={runs} />);
    expect(value("Bench agreement")).toBe("21 / 25");
    cleanup();
    render(<Landing data={{ ...data, bench: [{ ...bench[0], headline: null }] as ConsoleData["bench"] }} runs={runs} />);
    expect(value("Bench agreement")).toBe("Not recorded yet");
  });

  it("never invents a number when no night has been recorded", async () => {
    render(<Landing data={empty} runs={[]} />);
    await screen.findByRole("heading", { name: "How a night works" });
    for (const label of ["Latest night", "Fixes checked", "Lines affected", "Lines backported", "Bench agreement"]) {
      expect(value(label)).toBe("Not recorded yet");
    }
    expect(screen.getByText(/No nights recorded yet/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Latest night/ })).toBeNull();
    expect(screen.queryByText(/\d/, { selector: "dd code" })).toBeNull();
  });
});
