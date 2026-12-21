// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ConsoleData } from "../../scripts/console-data.js";
import { App } from "./App.js";
import { reducedMotion, sample } from "./sample.js";

const motion = vi.hoisted(() => ({ animate: vi.fn<(...args: unknown[]) => { cancel: () => void }>(() => ({ cancel: () => undefined })) }));
vi.mock("motion/mini", () => ({ animate: motion.animate }));

const today = "2026-12-21";
const yesterday = "2026-12-20";
const data: ConsoleData = {
  nights: [
    { date: today, fixes: [73, 42], lines: ["5.x"], events: 16, resumes: 1 },
    { date: yesterday, fixes: [], lines: ["release/4.x"], events: 2, resumes: 0 },
  ],
  fixes: [73, 42], lines: ["5.x", "release/4.x"],
  bench: ["bench", "tracebench"].map(track => ({ track, date: today, headline: null, cases: [] })),
  audit: null, meta: { sample: false },
};
const empty: ConsoleData = { nights: [], fixes: [], lines: [], bench: [], audit: null, meta: { sample: false } };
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
    // "/" is the landing page now; the night screen holds the fix list.
    history.replaceState(null, "", `#/night/${today}`);
    const user = userEvent.setup();
    render(<App data={data} />);
    await user.keyboard("jjk{Enter}");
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

describe("Night console routes", () => {
  const fixtures = sample();
  const nav = () => within(screen.getByRole("navigation", { name: "Console" }));

  it("opens on the landing page, and moves the morning report to #/morning", async () => {
    render(<App data={fixtures.data} runs={fixtures.runs} />);
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toMatch(/^When a fix lands, Sternway proves/);
    expect(nav().getByRole("link", { name: "Overview" }).getAttribute("aria-current")).toBe("page");
    const user = userEvent.setup();
    await user.click(nav().getByRole("link", { name: "Morning" }));
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toMatch(/^Night of 21 Dec/);
    expect(screen.getByRole("table", { name: "Exposure matrix" })).toBeTruthy();
    expect(nav().getByRole("link", { name: "Morning" }).getAttribute("aria-current")).toBe("page");
  });

  it("reaches the backport debt screen from the sidebar and from the command menu", async () => {
    const user = userEvent.setup();
    render(<App data={fixtures.data} runs={fixtures.runs} />);
    await user.click(nav().getByRole("link", { name: "Backport debt" }));
    await heading("Backport debt");
    expect(location.hash).toBe("#/debt");
    expect(screen.getByRole("table", { name: "Backport debt by fix and line" })).toBeTruthy();
    await user.click(nav().getByRole("link", { name: "Overview" }));
    await user.keyboard("{Control>}k{/Control}debt{Enter}");
    await heading("Backport debt");
    history.replaceState(null, "", "/");
    cleanup();
    history.replaceState(null, "", "#/debt");
    render(<App data={empty} />);
    expect(await screen.findByText(/No audit has been published yet/)).toBeTruthy();
  });

  it("shows the sample data banner on every screen built from fixtures, and never on real data", async () => {
    const user = userEvent.setup();
    render(<App data={fixtures.data} runs={fixtures.runs} />);
    for (const name of ["Overview", "Morning", "Lines", "Backport debt", "Bench"]) {
      await user.click(nav().getByRole("link", { name }));
      expect(screen.getByRole("note").textContent).toContain("Sample data, not a real night.");
    }
    cleanup();
    render(<App data={{ ...fixtures.data, meta: { sample: false } }} runs={fixtures.runs} />);
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("cross-fades pages in 160ms and rises 4px, and not at all under reduced motion", async () => {
    const animate = motion.animate;
    animate.mockClear();
    const media = reducedMotion(false);
    vi.stubGlobal("matchMedia", () => media);
    HTMLElement.prototype.animate = vi.fn();
    try {
      const { unmount } = render(<App data={empty} />);
      expect(animate).toHaveBeenCalledWith(screen.getByRole("main"),
        { opacity: [0, 1], transform: ["translateY(4px)", "translateY(0)"] }, { duration: 0.16, ease: [0.2, 0, 0, 1] });
      unmount();
      animate.mockClear();
      media.matches = true;
      render(<App data={empty} />);
      expect(animate).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, "animate");
      vi.unstubAllGlobals();
    }
  });
});
