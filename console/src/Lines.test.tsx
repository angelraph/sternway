// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConsoleData, Run } from "../../scripts/console-data.js";
import { Lines } from "./Lines.js";
import { reducedMotion, sample } from "./sample.js";

vi.mock("motion/mini", () => ({ animate: vi.fn(() => ({ cancel: vi.fn() })) }));

const { data, run } = sample();
const table = () => within(screen.getByRole("table", { name: "Release health" }));
const row = (line: string) => within(table().getByRole("rowheader", { name: new RegExp(line.replace(".", String.raw`\.`)) }).closest("tr") as HTMLElement);
// An older night where 5.x was further behind, so the sparkline has a trend.
const older: Run = { ...run, date: "2026-12-20", events: run.events.filter(entry => entry.cell === "sw-7287-5.x" || entry.data.newCells !== undefined)
  .map(entry => ({ ...entry, night: "2026-12-20" })) };

beforeEach(() => vi.stubGlobal("matchMedia", () => reducedMotion(true)));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Lines", () => {
  it("shows one row per line with gate, behind main, drafts and the last night that touched it", () => {
    render(<Lines data={data} runs={[run]} selected={null} />);
    expect(table().getAllByRole("columnheader").map(cell => cell.textContent)).toEqual(
      ["Line", "SonarQube gate", "Behind main", "Trend", "Open drafts", "Last touched"]);
    expect(table().getAllByRole("rowheader").map(cell => cell.textContent)).toEqual(data.lines.map(line => `${line} →`));
    const fourX = row("4.x");
    expect(fourX.getAllByRole("cell")[0]?.textContent).toBe("●Failed");
    expect(fourX.getByRole("link", { name: run.date }).getAttribute("href")).toBe(`#/night/${run.date}`);
    expect(fourX.getByRole("img").getAttribute("aria-label")).toMatch(/^Behind main, oldest first: \d+$/);
    expect(screen.queryByRole("heading", { name: /Nights touching/ })).toBeNull();
  });

  it("shows the gate conditions on hover and draws the trend across nights, oldest first", () => {
    render(<Lines data={data} runs={[run, older]} selected={null} />);
    const gate = row("4.x").getAllByRole("link")[1] as HTMLElement;
    expect(gate.getAttribute("aria-description")).not.toBe("");
    fireEvent.mouseEnter(gate);
    expect(gate.querySelector("code")?.textContent).toBe(gate.getAttribute("aria-description"));
    const trend = row("5.x").getByRole("img");
    expect(trend.querySelectorAll("circle")).toHaveLength(2);
  });

  it("reads passed only for OK, failed only for ERROR, and otherwise says SonarQube had no result", () => {
    const health = (status: string): Run => ({ ...run, events: run.events.map(entry => (entry.event === "line.health"
      ? { ...entry, data: { ...entry.data, status } } : entry)) });
    const cell = () => row("5.x").getAllByRole("cell")[0]?.textContent;
    const { rerender } = render(<Lines data={data} runs={[health("OK")]} selected={null} />);
    expect(cell()).toBe("●Passed");
    rerender(<Lines data={data} runs={[health("ERROR")]} selected={null} />);
    expect(cell()).toBe("●Failed");
    rerender(<Lines data={data} runs={[health("unknown")]} selected={null} />);
    expect(cell()).toBe("⬚SonarQube had no result for 5.x");
  });

  it("takes the gate and the cells from the newest run that has them", () => {
    const newer: Run = { ...run, date: "2026-12-22", events: [] };
    render(<Lines data={data} runs={[newer, run]} selected={null} />);
    expect(row("4.x").getAllByRole("cell")[0]?.textContent).toBe("●Failed");
    expect(row("4.x").getByRole("link", { name: "2026-12-22" })).toBeTruthy();
    expect(row("4.x").getByRole("img").querySelectorAll("circle")).toHaveLength(2);
  });

  it("lists the nights touching a selected line and marks it", () => {
    render(<Lines data={data} runs={[run]} selected="5.x" />);
    expect(row("5.x").getAllByRole("link")[0]?.getAttribute("aria-current")).toBe("location");
    expect(screen.getByRole("heading", { name: "Nights touching 5.x" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /View night/ }).getAttribute("href")).toBe(`#/night/${run.date}`);
  });

  it("says when no line has been recorded, and never invents figures for a line without a night", () => {
    const empty: ConsoleData = { ...data, lines: [], nights: [] };
    const { rerender } = render(<Lines data={empty} runs={[]} selected={null} />);
    expect(screen.getByText("No release lines recorded.")).toBeTruthy();
    rerender(<Lines data={{ ...data, lines: ["6.x"] }} runs={[]} selected={null} />);
    expect(row("6.x").getAllByRole("cell").map(cell => cell.textContent)).toEqual(["⬚Unknown", "Not recorded", "", "Not recorded", ""]);
  });
});
