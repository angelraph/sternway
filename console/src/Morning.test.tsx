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
    expect(title.textContent).toBe("Night of 21 Dec · 23:02 → 05:14 · 6h 12m unattended · ● 1 crash · ● 1 step resumedReplay →");
    expect(within(title).getByRole("link").getAttribute("href")).toBe(`#/night/${run.date}`);
    expect([figure("Fixes checked"), figure("Cells affected"), figure("Draft PRs"), figure("Needs you")]).toEqual(["3", "2", "1", "2"]);
    const rows = matrix().getAllByRole("row").map(row => row.textContent);
    expect(rows).toEqual([
      "Fix5.x4.x",
      "#7343 →⬚◧Draft PR⬚□Unaffected",
      "#7287 →⬚■Affected⬚⊘Refused",
      "#7380 →⬚⬚Unknown⬚□Unaffected",
    ]);
    expect(matrix().getAllByRole("columnheader")).toHaveLength(3);
    const incidents = screen.getAllByRole("listitem").map(item => item.textContent);
    expect(incidents).toEqual([
      "● The process was killed 1 time.03:12:07",
      "● Refused 1 cell: FEATURE_ABSENT, the line does not have the code the fix changes.sw-7287-4.x",
      "● Refused 1 cell: EXPOSURE_UNKNOWN, the fix's test gave no clear answer on this line.sw-7380-5.x",
      "● The SonarQube gate failed on 4.x.05:04:15",
    ]);
    const decision = screen.getByRole("link", { name: "Inspect evidence →" });
    expect(decision.parentElement?.textContent).toContain("Review draft PR #101: #7343 on 5.x.");
    expect(decision.getAttribute("href")).toBe("#/fix/7343");
    expect(screen.getByRole("link", { name: "#101" }).getAttribute("href")).toBe("https://github.com/acme/patient/pull/101");
    expect(screen.queryByText(/unresolved change/)).toBeNull();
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
    expect([figure("Fixes checked"), figure("Cells affected"), figure("Draft PRs"), figure("Needs you")]).toEqual(["3", "2", "1", "2"]);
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
    expect(order.at(-1)?.text).toBe("◧Draft PR");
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
    const cell = matrix().getByRole("link", { name: /Draft PR/ });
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
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("● 2 crashes · ● 2 restarts");
    const decision = screen.getByRole("link", { name: "Inspect evidence →" });
    expect(decision.parentElement?.textContent).toContain("Review draft PR #12: #9 on 5.x.");
    expect(decision.getAttribute("href")).toBe("#/fix/9");
    expect(matrix().getAllByText("Not scanned")).toHaveLength(2);
    expect(screen.queryByText(/not affected/)).toBeNull();
    // Two restarts, no cell: the incidents say so in a sentence, with the times, newest first.
    expect(screen.getAllByRole("listitem").map(item => item.textContent)).toContain(
      "● Restarted 2 times (kill -9 or deploy); each resumed from its checkpoint.23:11:0023:01:00");
  });

  it("counts restarts apart from steps resumed in flight, each part only above zero, with singulars", () => {
    const resumes = (restarts: number, steps: number) => [
      at("2026-12-21T23:00:00Z", "night.start"),
      ...Array.from({ length: restarts }, (_, index) => at(`2026-12-21T23:0${index + 1}:00Z`, "process.resumed", { data: { night: run.date } as never })),
      ...Array.from({ length: steps }, (_, index) => at(`2026-12-21T23:1${index}:00Z`, "process.resumed",
        { cell: "sw-9-5.x", data: { cell: "sw-9-5.x", fromStep: "verify" } })),
    ];
    const title = (restarts: number, steps: number) => {
      const { unmount } = render(<Morning run={night(resumes(restarts, steps))} />);
      const text = screen.getByRole("heading", { level: 1 }).textContent;
      unmount();
      return text;
    };
    expect(title(5, 3)).toContain("● 5 restarts, 3 steps resumed");
    expect(title(1, 1)).toContain("● 1 restart, 1 step resumed");
    expect(title(2, 0)).toMatch(/● 2 restarts(?!,)/);
    expect(title(0, 1)).toMatch(/● 1 step resumed/);
    expect(title(0, 1)).not.toContain("restart");
    expect(title(0, 0)).not.toContain("●");
  });

  it("counts affected cells, not release lines", () => {
    const events = [
      at("2026-12-21T23:00:00Z", "step.done", { cell: "sw-9-5.x", data: { exposure: "affected" } }),
      at("2026-12-21T23:10:00Z", "step.done", { cell: "sw-10-5.x", data: { exposure: "affected" } }),
      at("2026-12-21T23:20:00Z", "step.done", { cell: "sw-11-5.x", data: { exposure: "not_affected" } }),
    ];
    render(<Morning run={night(events, [9, 10, 11], ["5.x"])} />);
    expect(figure("Cells affected")).toBe("2");
    expect(screen.queryByText("Lines affected")).toBeNull();
    expect(figure("Fixes checked")).toBe("3");
  });

  it("groups what went wrong by kind, in plain sentences, and never shows an event name", async () => {
    // The shapes the real night logs: the Tracer's code on a step.done without a cell, refusals twice (the Pilot and the
    // step), cell errors with a cell, and late passes with their delay.
    const trace = (pr: number, code: string, minute: number) =>
      at(`2026-12-21T23:${String(minute).padStart(2, "0")}:00Z`, "step.done", { agent: "Tracer", step: "bounds", data: { pr, code, origin: "unknown" } });
    const refuse = (cell: string, code: string, minute: number) => [
      at(`2026-12-22T01:${String(minute).padStart(2, "0")}:00Z`, code === "PICK_EMPTY" ? "pilot.refuse" : "step.refused", { cell, data: { code } }),
      at(`2026-12-22T01:${String(minute).padStart(2, "0")}:30Z`, "step.done", { cell, data: { code } }),
    ];
    const failures = (cell: string, count: number) => Array.from({ length: count }, (_, index) =>
      at(`2026-12-22T00:${String(index).padStart(2, "0")}:00Z`, "cell.error", { cell }));
    const events = [
      at("2026-12-21T23:00:00Z", "night.start"),
      trace(6929, "NO_GOOD_TAG", 1), trace(6953, "NO_GOOD_TAG", 2), trace(6965, "NO_GOOD_TAG", 3), trace(7270, "TEST_NOT_RED_AT_PARENT", 4),
      ...failures("sw-6965-5.x", 10), ...failures("sw-7054-5.x", 1),
      ...refuse("sw-6929-4.x", "FEATURE_ABSENT", 10), ...refuse("sw-7089-4.x", "FEATURE_ABSENT", 20), ...refuse("sw-7118-4.x", "FEATURE_ABSENT", 30),
      ...refuse("sw-6965-5.x", "PICK_EMPTY", 40), ...refuse("sw-7054-5.x", "PICK_EMPTY", 41), ...refuse("sw-7001-4.x", "GATE_FAILED_TWICE", 42),
      ...refuse("sw-6953-4.x", "TIRION_FAILED", 43), ...refuse("sw-7124-4.x", "SOMETHING_NEW", 44),
      at("2026-12-22T02:04:59Z", "pass.late", { data: { lateByMs: 8_010_282 } }),
      at("2026-12-22T03:41:34Z", "pass.late", { data: { lateByMs: 1_805_920 } }),
      at("2026-12-22T06:49:45Z", "pass.late", { data: { lateByMs: 425_449 } }),
      at("2026-12-22T05:00:00Z", "pass.error"),
    ];
    const fixes = [6929, 6953, 6965, 7001, 7054, 7089, 7118, 7124];
    render(<Morning run={night(events, fixes, ["4.x", "5.x"])} />);
    await idle();
    const rows = screen.getAllByRole("listitem").map(item => item.textContent ?? "");
    const row = (start: string) => rows.find(text => text.startsWith(start));
    expect(row("● 3 fixes had no release tag where the test passes (NO_GOOD_TAG), so their origin is unknown.")).toContain("#6929");
    expect(row("● 1 fix had a test that does not fail before the fix (TEST_NOT_RED_AT_PARENT), so its origin is unknown.")).toContain("#7270");
    expect(row("● Refused 3 cells: FEATURE_ABSENT, the line does not have the code the fix changes."))
      .toBe("● Refused 3 cells: FEATURE_ABSENT, the line does not have the code the fix changes.sw-7118-4.xsw-7089-4.xsw-6929-4.x");
    expect(row("● Refused 2 cells: PICK_EMPTY, the fix's change is already on the line, but its test fails there.")).toBeTruthy();
    expect(row("● Refused 1 cell: TIRION_FAILED, Tirion did not produce a usable change.")).toBeTruthy();
    expect(row("● Refused 1 cell: GATE_FAILED_TWICE, ")).toBeTruthy();
    expect(row("● Refused 1 cell: SOMETHING_NEW, something new.")).toBeTruthy();
    expect(row("● sw-6965-5.x failed 10 times before it was refused.")).toBeTruthy();
    expect(row("● sw-7054-5.x failed 1 time before it was refused.")).toBeTruthy();
    expect(row("● 3 passes started late, the latest by 134 min.")).toBeTruthy();
    expect(row("● Hit 1 error outside any single cell.")).toBeTruthy();
    const links = within(screen.getByRole("list", { name: "" })).getAllByRole("link").map(link => link.getAttribute("href"));
    expect(links).toContain("#/fix/6929");
    // One row per kind: no row shows an event name.
    for (const text of rows) expect(text).not.toMatch(/\b(?:pass|step|cell|pilot|process|line|purser)\.[a-z]+/);
    expect(screen.queryByText("No incidents recorded.")).toBeNull();
  });

  it("decides on the oldest registered draft PR, and says why when only refusals are left", async () => {
    const pr = (cell: string, ts: string, number: number) => at(ts, "step.pr", { cell, agent: "Registrar", data: { number, draft: true, url: `https://github.com/acme/fork/pull/${number}` } });
    const refused = at("2026-12-21T23:05:00Z", "pilot.refuse", { cell: "sw-6929-4.x", data: { code: "FEATURE_ABSENT" } });
    const drafts = [pr("sw-6929-5.x", "2026-12-21T23:20:00Z", 2), pr("sw-7001-5.x", "2026-12-21T23:10:00Z", 1)];
    const { unmount } = render(<Morning run={night([refused, ...drafts], [6929, 7001], ["4.x", "5.x"])} />);
    await idle();
    const review = screen.getByRole("link", { name: "Inspect evidence →" });
    expect(review.parentElement?.textContent).toContain("Review draft PR #1: #7001 on 5.x.");
    expect(review.getAttribute("href")).toBe("#/fix/7001");
    expect(screen.getByRole("link", { name: "#1" }).getAttribute("href")).toBe("https://github.com/acme/fork/pull/1");
    unmount();
    render(<Morning run={night([refused], [6929], ["4.x", "5.x"])} />);
    await idle();
    const inspect = screen.getByRole("link", { name: "Inspect the evidence →" });
    expect(inspect.parentElement?.textContent).toContain("#6929 on 4.x was refused: the line does not have the code the fix changes.");
    expect(inspect.getAttribute("href")).toBe("#/fix/6929");
    expect(screen.queryByText(/unresolved change/)).toBeNull();
  });
});
