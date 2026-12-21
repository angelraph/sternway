// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { headline, scoreCase, traceHeadline } from "../../src/bench/score.js";
import { Bench } from "./Bench.js";

const date = "2026-12-20";
const replay = {
  kind: "hand", split: "report", sourcePr: 2, line: "5.x", costUsd: 0, minutes: 0,
  gate: { status: "not_checked", reason: "off" },
} as const;
const cases = [
  scoreCase({ ...replay, id: "b-10", sourcePr: 10, status: "error" }),
  scoreCase({ ...replay, id: "b-2", status: "ran", costUsd: 0.2, gate: { status: "ERROR" },
    sternway: { exposure: "affected", result: "backported", testsGreen: true } }),
  scoreCase({ ...replay, id: "b-3", sourcePr: 3, status: "ran", split: "dev", costUsd: 0.11,
    sternway: { result: "refused" } }),
];
const backports = { date, track: "bench", cases, headline: headline(cases) };
const fix = { fixPr: 33, fixCommit: "0123456789ab", lines: [] };
const control = { ...fix, id: "c-33", kind: "control", status: "not_run" } as const;
const traces = [
  control,
  { ...fix, id: "a-37", kind: "advisory", status: "ran", verdict: "range_exact", advisoryId: "GHSA-37" } as const,
  { ...fix, id: "a-39", kind: "advisory", status: "ran", verdict: "unknown" } as const,
];
const trace = { date, track: "tracebench", cases: traces, headline: traceHeadline(traces) };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("distinguishes an empty index, an empty run and cases saved without a final summary", () => {
  const { rerender } = render(<Bench bench={[]} />);
  expect(screen.getByText(/No benchmark results/)).toBeTruthy();
  rerender(<Bench bench={[{ ...trace, cases: [], headline: null }, { ...backports, headline: null }]} />);
  expect(screen.getByText("TraceBench")).toBeTruthy();
  expect(screen.getByText("BackportBench")).toBeTruthy();
  expect(screen.getByText(/No cases recorded/)).toBeTruthy();
  expect(screen.getByText(/No final summary/).textContent).toContain("3 cases recorded");
  expect(screen.getByRole("table", { name: /BackportBench/ })).toBeTruthy();
});

it("shows published metrics, dev cases and failures immediately with reduced motion", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  render(<Bench bench={[trace, backports]} />);
  expect(screen.getByText(/exposure agreement/).textContent).toContain("1 / 2");
  expect(screen.getByText(/advisory ranges/).textContent).toContain("1 / 2");
  const backport = within(screen.getByRole("table", { name: `BackportBench ${date}` }));
  expect(backport.getAllByRole("row")).toHaveLength(4);
  expect(backport.getByRole("row", { name: /b-10 Error/ })).toBeTruthy();
  expect(backport.getByRole("row", { name: /dev.*Refused Disagrees/ })).toBeTruthy();
  expect(backport.getByRole("row", { name: /Backported Agrees Passed Not checked Failed/ })).toBeTruthy();
  const table = within(screen.getByRole("table", { name: /TraceBench/ }));
  expect(table.getByRole("row", { name: /c-33 Not run/ })).toBeTruthy();
  expect(table.getByRole("row", { name: /GHSA-37 Exact/ })).toBeTruthy();
  expect(table.getByRole("cell", { name: "Unknown" })).toBeTruthy();
});

it("reports controls separately when there are no advisories", () => {
  const controls = [{ ...control, status: "ran" as const, controlPassed: false }];
  render(<Bench bench={[{ ...trace, cases: controls, headline: traceHeadline(controls) }]} />);
  expect(screen.getByText(/controls passed/).textContent).toContain("0 / 1");
  expect(screen.getByRole("cell", { name: "Failed" })).toBeTruthy();
});

it("sorts each table independently by natural case ID or numeric cost using native buttons", async () => {
  const user = userEvent.setup();
  render(<Bench bench={[trace, backports]} />);
  const table = within(screen.getByRole("table", { name: /BackportBench/ }));
  const ids = () => table.getAllByRole("row").slice(1).map(row => row.firstElementChild?.textContent);
  expect(ids()).toEqual(["b-2", "b-3", "b-10"]);
  const cost = table.getByRole("button", { name: /Cost/ });
  await user.click(cost);
  expect(ids()).toEqual(["b-10", "b-3", "b-2"]);
  expect(table.getByRole("columnheader", { name: "Case" }).hasAttribute("aria-sort")).toBe(false);
  await user.keyboard("{Enter}");
  expect(ids()).toEqual(["b-2", "b-3", "b-10"]);
  expect(table.getByRole("columnheader", { name: /Cost/ }).getAttribute("aria-sort")).toBe("descending");
  const other = within(screen.getByRole("table", { name: /TraceBench/ }));
  expect(other.getByRole("columnheader", { name: "Case" }).getAttribute("aria-sort")).toBe("ascending");
});
