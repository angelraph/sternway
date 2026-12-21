// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Run } from "../../scripts/console-data.js";
import { Morning } from "./Morning.js";
import { reducedMotion, sample, screenMedia } from "./sample.js";

const motion = vi.hoisted(() => {
  const cancel = vi.fn();
  const stop = vi.fn();
  return { animate: vi.fn<(...args: unknown[]) => { cancel: () => void; stop: () => void }>(() => ({ cancel, stop })), cancel, stop };
});
vi.mock("motion/mini", () => ({ animate: motion.animate }));

const { run } = sample();
let media = reducedMotion(true);
// The matrix, incidents and decision render in a second phase, once the browser is idle after the first paint.
const idle = () => act(() => new Promise<void>(resolve => { setTimeout(resolve, 0); }));
const figure = (label: string) => screen.getByText(label).nextElementSibling?.textContent;
const matrix = () => within(screen.getByRole("table", { name: "Exposure matrix" }));
type Entry = Run["events"][number];
const at = (ts: string, event: string, extra: Omit<Partial<Entry>, "data"> & { data?: Partial<Entry["data"]> } = {}): Entry =>
  ({ night: run.date, ts, pass: 1, event, data: {}, ...extra }) as Entry;
const night = (events: Entry[], fixes: number[] = [], lines: string[] = []): Run =>
  ({ date: run.date, events, fixes, lines, proofs: [], advisories: [] });

beforeEach(() => {
  media = reducedMotion(true);
  // A wide screen: the motion query answers with `media`, the width query never matches.
  vi.stubGlobal("matchMedia", screenMedia(media));
  HTMLElement.prototype.animate = vi.fn();
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLElement.prototype, "animate");
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("Morning", () => {
  it("paints the night and the figures first, holding the space for the rest until the browser is idle", async () => {
    render(<Morning run={run} />);
    expect(figure("Fixes checked")).toBe("3");
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByRole("status").getAttribute("aria-busy")).toBe("true");
    await idle();
    expect(screen.queryByRole("status")).toBeNull();
    expect(matrix().getAllByRole("row")).toHaveLength(4);
  });

  it("leads with the night, then figures, matrix, incidents and one decision, all final under reduced motion", async () => {
    render(<Morning run={run} />);
    await idle();
    const title = screen.getByRole("heading", { level: 1 });
    expect(title.textContent).toBe("Night of 21 Dec · 23:02 → 05:14 · 6h 12m unattended · ● 1 crash · ● Resumed Replay →");
    expect(within(title).getByRole("link").getAttribute("href")).toBe(`#/night/${run.date}`);
    expect([figure("Fixes checked"), figure("Lines affected"), figure("Draft PRs"), figure("Needs you")]).toEqual(["3", "1", "1", "2"]);
    const rows = matrix().getAllByRole("row").map(row => row.textContent);
    expect(rows).toEqual([
      "Fix5.x4.x",
      "#7343 →⬚◧Backported⬚□Unaffected",
      "#7287 →⬚■Affected⬚⊘Refused",
      "#7380 →⬚⬚Unknown⬚□Unaffected",
    ]);
    expect(matrix().getAllByRole("columnheader")).toHaveLength(3);
    const incidents = screen.getAllByRole("listitem").map(item => item.textContent);
    expect(incidents).toEqual([
      "00:52:00 ● pilot refusesw-7287-4.x feature absent",
      "01:13:02 ● step donesw-7380-5.x exposure unknown",
      "03:12:07 ● process killed ",
      "03:13:01 ● process resumedsw-7343-5.x ",
      "05:04:15 ● line health4.x ERROR",
    ]);
    const decision = screen.getByRole("link", { name: "Open pull request →" });
    expect(decision.parentElement?.textContent).toContain("Review the unresolved change for#7287 on 4.x.");
    expect(decision.getAttribute("href")).toBe("https://github.com/acme/patient/pull/7287");
    expect(motion.animate).not.toHaveBeenCalled();
  });

  it("counts figures up after the first paint, writing the DOM only, and resolves cells in event order with CSS", async () => {
    media.matches = false;
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const step = (now: number) => act(() => { for (const callback of frames.splice(0)) callback(now); });
    const { unmount } = render(<Morning run={run} />);
    await idle();
    expect(figure("Fixes checked")).toBe("0");
    // The first frame is before the first paint: nothing counts yet.
    step(0);
    expect(figure("Fixes checked")).toBe("0");
    step(16);
    step(316);
    expect(Number(figure("Fixes checked"))).toBeGreaterThan(0);
    step(616);
    expect([figure("Fixes checked"), figure("Lines affected"), figure("Draft PRs"), figure("Needs you")]).toEqual(["3", "1", "1", "2"]);
    // Done: no frame is requested after the final value.
    expect(frames).toHaveLength(0);
    const cells = matrix().getAllByRole("link").filter(link => link.getAttribute("href")?.startsWith("#/fix/") && link.querySelector("div"));
    expect(cells).toHaveLength(6);
    const order = cells.map(cell => ({ text: cell.querySelector("div > div")?.textContent,
      delay: (cell.firstElementChild as HTMLElement).style.getPropertyValue("--delay") }))
      .sort((a, b) => Number.parseInt(a.delay) - Number.parseInt(b.delay));
    // 7343 on 4.x is proved unaffected first; its 5.x draft PR is the last event of the night. 24 ms apart.
    expect(order.map(item => item.delay)).toEqual(["0ms", "24ms", "48ms", "72ms", "96ms", "120ms"]);
    expect(order[0]?.text).toBe("□Unaffected");
    expect(order.at(-1)?.text).toBe("◧Backported");
    expect(motion.animate).not.toHaveBeenCalled();
    unmount();
  });

  it("writes the final figures when it unmounts mid count, and sets no CSS delay under reduced motion", async () => {
    media.matches = false;
    vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const { unmount, container } = render(<Morning run={run} />);
    const code = container.querySelector("dd code");
    expect(code?.textContent).toBe("0");
    unmount();
    expect(code?.textContent).toBe("3");
    expect(cancelAnimationFrame).toHaveBeenCalledTimes(4);
    cleanup();
    media.matches = true;
    render(<Morning run={run} />);
    await idle();
    for (const cell of matrix().getAllByRole("link").map(link => link.firstElementChild as HTMLElement).filter(Boolean)) {
      expect(cell.style.getPropertyValue("--delay")).toBe("");
      expect(cell.hasAttribute("data-animate")).toBe(false);
    }
  });

  it("shows the evidence card after hover or focus without moving the layout, and hides it again", async () => {
    media.matches = false;
    render(<Morning run={run} />);
    await idle();
    const cell = matrix().getByRole("link", { name: /Backported/ });
    expect(cell.getAttribute("href")).toBe("#/fix/7343");
    expect(cell.getAttribute("aria-description")).toBe("npx tap test/http2.test.js · exit 1 · 87b11c2");
    fireEvent.mouseEnter(cell);
    expect(within(cell).getByText(/npx tap/).style.top).toMatch(/px$/);
    expect(motion.animate).toHaveBeenLastCalledWith(expect.anything(), { opacity: [0, 1] }, { duration: 0.12, delay: 0.08 });
    fireEvent.keyDown(cell, { key: "Escape" });
    expect(within(cell).queryByText(/npx tap/)).toBeNull();
    fireEvent.focus(cell);
    expect(within(cell).getByText(/npx tap/)).toBeTruthy();
    fireEvent.blur(cell);
    fireEvent.focus(matrix().getByRole("link", { name: /Refused/ }));
    expect(screen.getByText("FEATURE_ABSENT")).toBeTruthy();
    fireEvent.mouseLeave(matrix().getByRole("link", { name: /Refused/ }));
    expect(screen.queryByText("FEATURE_ABSENT")).toBeNull();
  });

  it("states quiet nights plainly instead of hiding sections", async () => {
    render(<Morning run={night([at("2026-12-21T23:00:00Z", "night.start")])} />);
    await idle();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Night of 21 Dec · 23:00 → 23:00 · 0m 0s unattendedReplay →");
    expect(screen.getByText("No fixes recorded this night.")).toBeTruthy();
    expect(screen.getByText("No incidents recorded.")).toBeTruthy();
    expect(screen.getByText("No decisions pending.")).toBeTruthy();
    expect(figure("Needs you")).toBe("0");
  });

  it("asks for a draft review when nothing needs a decision, and counts repeated crashes", async () => {
    const events = [
      at("2026-12-21T23:00:00Z", "process.killed"), at("2026-12-21T23:01:00Z", "process.resumed"),
      at("2026-12-21T23:10:00Z", "process.killed"), at("2026-12-21T23:11:00Z", "process.resumed"),
      at("2026-12-21T23:20:00Z", "step.pr", { cell: "sw-9-5.x", data: { number: 12, draft: true } }),
      at("2026-12-21T23:30:00Z", "step.done", { cell: "sw-9-6.x", data: { code: "NOT_AFFECTED", exposure: "not_affected" } }),
    ];
    render(<Morning run={night(events, [9, 10], ["5.x", "6.x"])} />);
    await idle();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("● 2 crashes · ● Resumed 2");
    const decision = screen.getByRole("link", { name: "Inspect evidence →" });
    expect(decision.parentElement?.textContent).toContain("Review the draft backport for#9 on 5.x.");
    expect(decision.getAttribute("href")).toBe("#/fix/9");
    expect(matrix().getAllByText("Not scanned")).toHaveLength(2);
    expect(screen.queryByText(/not affected/)).toBeNull();
  });
});
