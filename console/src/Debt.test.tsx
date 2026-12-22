// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { backportLabel, Debt } from "./Debt.js";
import { sample } from "./sample.js";

const audit = sample().data.audit;
const table = () => within(screen.getByRole("table", { name: "Backport debt by fix and line" }));
const rows = () => table().getAllByRole("row").map(row => row.textContent);

afterEach(cleanup);

describe("Backport debt", () => {
  it("leads with the affected, never backported count, then one fix by line table", () => {
    expect(audit).not.toBeNull();
    render(<Debt audit={audit} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Backport debt");
    const lead = screen.getByText(/affected, never backported/);
    expect(lead.textContent).toBe("3 affected, never backportedfix and line pairs, across 2 fixes, proved by their own tests");
    expect(screen.getByText(/fixes merged since/).textContent).toBe("acme/patient · fixes merged since v5.0.0 · audited 2026-12-21 19:40 UTC");
    expect(rows()).toEqual([
      "Fix5.x4.x",
      "#7343http2: close the stream on reset■Affected, not backported□Not affected",
      "#7380stream: honour highWaterMark on reply⬚Unknown□Not affected",
      "#7390router: reject duplicate slashes◧Backportedc4d5e6f□Not affected",
      "#7401http2: free the session on GOAWAY■Affected, not backported■Affected, not backported",
    ]);
    expect(table().getAllByRole("columnheader")).toHaveLength(3);
    expect(table().getByRole("link", { name: "#7343" }).getAttribute("href")).toBe("https://github.com/acme/patient/pull/7343");
  });

  it("links fixes to the upstream repository when the audit names one", () => {
    render(<Debt audit={audit && { ...audit, upstream: "fastify/fastify" }} />);
    expect(table().getByRole("link", { name: "#7343" }).getAttribute("href")).toBe("https://github.com/fastify/fastify/pull/7343");
    expect(screen.getByText(/fixes merged since/).textContent).toContain("acme/patient");
  });

  it("links every cell to its evidence file in the published audit folder", () => {
    render(<Debt audit={audit} />);
    const evidence = table().getAllByRole("link", { name: /Affected|Backported|Unknown|Not affected/ }).map(link => link.getAttribute("href"));
    expect(evidence).toHaveLength(8);
    expect(evidence[0]).toBe("https://github.com/angelraph/sternway/blob/main/console/fixtures/runs/audit-2026-12-21/evidence/sw-7343-5.x/expose.json");
    expect(evidence).toContain("https://github.com/angelraph/sternway/blob/main/console/fixtures/runs/audit-2026-12-21/evidence/sw-7390-5.x/backport.json");
    expect(evidence).toContain("https://github.com/angelraph/sternway/blob/main/console/fixtures/runs/audit-2026-12-21/evidence/sw-7380-5.x/no-test.json");
  });

  it("filters by status with counts, and says when nothing matches", () => {
    render(<Debt audit={audit} />);
    const filters = within(screen.getByRole("group", { name: "Filter by status" }));
    expect(filters.getAllByRole("radio").map(radio => radio.closest("label")?.textContent)).toEqual([
      "All8", "■Affected, not backported3", "◧Backported1", "□Not affected3", "⬚Unknown1"]);
    fireEvent.click(filters.getByRole("radio", { name: /Backported/ }));
    expect(rows()).toEqual(["Fix5.x4.x", "#7390router: reject duplicate slashes◧Backportedc4d5e6fFiltered out"]);
    fireEvent.click(filters.getByRole("radio", { name: /Affected, not backported/ }));
    expect(rows()).toHaveLength(3);
    if (!audit) return;
    cleanup();
    render(<Debt audit={{ ...audit, fixes: audit.fixes.filter(pair => pair.status !== "unknown") }} />);
    fireEvent.click(within(screen.getByRole("group")).getByRole("radio", { name: /Unknown/ }));
    expect(screen.getByText("No fix and line pair has this status.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("marks pairs the audit did not cover, and an audit with no fixes", () => {
    if (!audit) throw new Error("fixture audit missing");
    render(<Debt audit={{ ...audit, lines: [...audit.lines, "3.x"] }} />);
    expect(table().getAllByText("Not audited")).toHaveLength(4);
    cleanup();
    render(<Debt audit={{ ...audit, fixes: [] }} />);
    expect(screen.getByText(/affected, never backported/).textContent).toMatch(/^0 affected, never backported.*across 0 fixes/);
    expect(screen.getByText("The audit found no merged fixes since", { exact: false })).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("explains how to run an audit when none has been published", () => {
    render(<Debt audit={null} />);
    expect(screen.getByText(/No audit has been published yet/).textContent).toContain("Run sternway audit in the project, commit its runs/audit-<date>/ folder");
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("shortens a backport commit to seven characters and a backport PR to its number", () => {
    expect(backportLabel("c4d5e6f7a8b9c0d1e2f3")).toBe("c4d5e6f");
    expect(backportLabel("https://github.com/acme/patient/pull/412")).toBe("#412");
  });
});
