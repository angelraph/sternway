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
vi.mock("motion", () => ({ animate: motion.animate }));
vi.mock("motion/mini", () => ({ animate: motion.animate }));

const { run } = sample();
let media = reducedMotion(true);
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
  it("leads with the night, then figures, matrix, incidents and one decision, all final under reduced motion", () => {
    render(<Morning run={run} />);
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

  it("counts figures up once and resolves cells in the order their events happened", () => {
    media.matches = false;
    const { unmount } = render(<Morning run={run} />);
    const count = motion.animate.mock.calls.find(([from, to]) => from === 0 && to === 3);
    expect(count?.[2]).toMatchObject({ duration: 0.6, ease: "easeOut" });
    expect(figure("Fixes checked")).toBe("0");
    act(() => (count?.[2] as { onUpdate: (value: number) => void }).onUpdate(1.6));
    expect(figure("Fixes checked")).toBe("2");
    const cells = motion.animate.mock.calls.filter(([, keys]) => (keys as { opacity?: number[] }).opacity?.[0] === 0);
    expect(cells).toHaveLength(6);
    const order = cells.map(([node, , options]) => ({ text: (node as HTMLElement).textContent, ...options as { delay: number } }))
      .sort((a, b) => a.delay - b.delay);
    // 7343 on 4.x is proved unaffected first; its 5.x draft PR is the last event of the night.
    expect(order[0]).toEqual({ text: "□Unaffected", delay: 0, duration: 0.18 });
    expect(order.at(-1)?.text).toBe("◧Backported");
    expect(order.at(-1)?.delay).toBeCloseTo(5 * 0.024);
    expect((order.at(-1)?.delay ?? 2) + 0.18).toBeLessThan(1.2);
    unmount();
    expect(motion.stop).toHaveBeenCalledTimes(4);
    expect(motion.cancel).toHaveBeenCalledTimes(12);
  });

  it("shows the evidence card after hover or focus without moving the layout, and hides it again", () => {
    media.matches = false;
    render(<Morning run={run} />);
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

  it("states quiet nights plainly instead of hiding sections", () => {
    render(<Morning run={night([at("2026-12-21T23:00:00Z", "night.start")])} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Night of 21 Dec · 23:00 → 23:00 · 0m 0s unattendedReplay →");
    expect(screen.getByText("No fixes recorded this night.")).toBeTruthy();
    expect(screen.getByText("No incidents recorded.")).toBeTruthy();
    expect(screen.getByText("No decisions pending.")).toBeTruthy();
    expect(figure("Needs you")).toBe("0");
  });

  it("asks for a draft review when nothing needs a decision, and counts repeated crashes", () => {
    const events = [
      at("2026-12-21T23:00:00Z", "process.killed"), at("2026-12-21T23:01:00Z", "process.resumed"),
      at("2026-12-21T23:10:00Z", "process.killed"), at("2026-12-21T23:11:00Z", "process.resumed"),
      at("2026-12-21T23:20:00Z", "step.pr", { cell: "sw-9-5.x", data: { number: 12, draft: true } }),
      at("2026-12-21T23:30:00Z", "step.done", { cell: "sw-9-6.x", data: { code: "NOT_AFFECTED", exposure: "not_affected" } }),
    ];
    render(<Morning run={night(events, [9, 10], ["5.x", "6.x"])} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("● 2 crashes · ● Resumed 2");
    const decision = screen.getByRole("link", { name: "Inspect evidence →" });
    expect(decision.parentElement?.textContent).toContain("Review the draft backport for#9 on 5.x.");
    expect(decision.getAttribute("href")).toBe("#/fix/9");
    expect(matrix().getAllByText("Not scanned")).toHaveLength(2);
    expect(screen.queryByText(/not affected/)).toBeNull();
  });
});
