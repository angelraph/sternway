// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ConsoleData } from "../../scripts/console-data.js";
import { App } from "./App.js";

const today = "2026-12-21";
const yesterday = "2026-12-20";
const data: ConsoleData = {
  nights: [
    { date: today, fixes: [73, 42], lines: ["5.x"], events: 16, resumes: 1 },
    { date: yesterday, fixes: [], lines: ["release/4.x"], events: 2, resumes: 0 },
  ],
  fixes: [73, 42], lines: ["5.x", "release/4.x"],
  bench: ["bench", "tracebench"].map(track => ({ track, date: today, headline: null, cases: [] })),
};
const empty = { nights: [], fixes: [], lines: [], bench: [] };
const heading = (name: string) => screen.findByRole("heading", { name });

beforeAll(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(() => {
  cleanup();
  history.replaceState(null, "", "/");
});

describe("Night console", () => {
  it("loads the four static indexes relative to the Pages site", async () => {
    const container = document.createElement("div");
    container.id = "root";
    document.body.append(container);
    const fetchData = vi.fn(async (url: string) => Response.json(empty[url.slice(7, -5) as keyof ConsoleData]));
    vi.stubGlobal("fetch", fetchData);
    const { root } = await import("./main.js");
    try {
      expect(await screen.findByText(/No nights recorded/)).toBeTruthy();
      expect(fetchData.mock.calls.flat()).toEqual(Object.keys(empty).map(key => `./data/${key}.json`));
    } finally {
      root.unmount();
      vi.unstubAllGlobals();
      container.remove();
    }
  });

  it("opens deep links, follows real rows, and switches themes", async () => {
    history.replaceState(null, "", `#/night/${today}`);
    const user = userEvent.setup();
    render(<App data={data} />);
    await heading(`Night of ${today}`);
    await user.click(screen.getByRole("link", { name: /#73/ }));
    await heading("Fix #73");
    await user.click(screen.getByRole("link", { name: "Bench" }));
    await heading("Bench");
    expect(screen.getByText("BackportBench")).toBeTruthy();
    expect(screen.getByText("TraceBench")).toBeTruthy();
    await user.click(screen.getByText("Light theme"));
    expect(screen.getByText("Dark theme")).toBeTruthy();
  });

  it("moves with j/k, opens with Enter and changes nights with brackets", async () => {
    const user = userEvent.setup();
    render(<App data={data} />);
    await user.keyboard("jjjk{Enter}");
    await heading("Fix #73");
    await user.keyboard("[[");
    await heading(`Night of ${yesterday}`);
    expect(screen.getByText(/No fixes/)).toBeTruthy();
    await user.keyboard("]");
    await heading(`Night of ${today}`);
  });

  it("filters by fix, night or branch; wraps results and keeps shortcuts out of the search field", async () => {
    const user = userEvent.setup();
    render(<App data={data} />);
    await user.keyboard("{Control>}k{/Control}fix{ArrowDown}{Enter}");
    await heading("Fix #42");
    await user.keyboard("{Meta>}k{/Meta}release/{Enter}");
    await heading("Release lines");
    expect(location.hash).toBe("#/lines?line=release%2F4.x");
    expect(within(screen.getByRole("main")).getByText(yesterday)).toBeTruthy();
    await user.click(screen.getByText("Jump to…"));
    await user.keyboard("jk[[{Enter}");
    expect(screen.getByText(/No matching/)).toBeTruthy();
    await user.clear(screen.getByRole("combobox"));
    await user.keyboard("2026{ArrowUp}{Enter}");
    await heading(`Night of ${yesterday}`);
    await user.keyboard("{Control>}k{/Control}{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("distinguishes missing routes, unrecorded nights, and failed loads", async () => {
    history.replaceState(null, "", "#/fix/999");
    const user = userEvent.setup();
    const { rerender } = render(<App />);
    expect(screen.getByRole("status").textContent).toContain("Loading");
    rerender(<App failed />);
    expect(screen.getByRole("status").textContent).toContain("unavailable");
    rerender(<App data={empty} />);
    await heading("Not found");
    await user.click(screen.getByText(/Return to morning/));
    expect(await screen.findByText(/No nights recorded/)).toBeTruthy();
    await user.click(screen.getByText("Lines"));
    expect(await screen.findByText(/No release lines/)).toBeTruthy();
    await user.keyboard("{Control>}k{/Control}");
    await user.click(screen.getByRole("option", { name: "Bench" }));
    expect(await screen.findByText(/No benchmark results/)).toBeTruthy();
  });
});
