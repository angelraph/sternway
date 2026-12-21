// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Run } from "../../scripts/console-data.js";
import { Timeline } from "./Timeline.js";

const motion = vi.hoisted(() => {
  const stop = vi.fn();
  const cancel = vi.fn();
  return { animate: vi.fn(() => ({ stop, cancel })), stop, cancel };
});
vi.mock("motion", () => ({ animate: motion.animate }));

const date = "2026-12-21";
const start = Date.parse(`${date}T23:00:00Z`);
const hour = 3_600_000;
const media = Object.assign(new EventTarget(), { matches: false });
const log = () => screen.getByRole("log").textContent;
const scrub = (hours: number) => fireEvent.change(screen.getByRole("slider"), { target: { value: start + hours * hour } });
const space = () => fireEvent.keyDown(window, { key: " " });

type Entry = Run["events"][number];
function event(hours: number, event: string, extra: Partial<Entry> = {}): Entry {
  return { night: date, ts: new Date(start + hours * hour).toISOString(), event, pass: 1,
    data: { code: undefined, exposure: undefined }, ...extra };
}
function run(...events: Entry[]): Run {
  return { date, events, lines: [], fixes: [], proofs: [], advisories: [] };
}
const full = run(
  event(0, "night.start"), event(1, "step.start", { agent: "Wright", step: "resolve" }),
  event(2, "step.done", { agent: "Wright", step: "resolve" }), event(2, "pass.heartbeat"),
  event(3, "process.killed"), event(3.25, "process.resumed", {
    data: { fromStep: "resolve", sessionId: "ses_sample", code: undefined, exposure: undefined },
  }), event(4, "step.pushed", { agent: "Assayer" }), event(5, "step.pr", { agent: "Registrar" }), event(6, "night.end"),
);

beforeEach(() => {
  media.matches = false;
  vi.stubGlobal("matchMedia", () => media);
  HTMLElement.prototype.animate = vi.fn();
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLElement.prototype, "animate");
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("shows recorded effects, heartbeat and the exact kill and resume times across midnight", () => {
  const { unmount } = render(<Timeline run={full} />);
  expect(screen.getByText("Harbormaster")).toBeTruthy();
  expect(screen.getByText("Purser")).toBeTruthy();
  expect(screen.getByText(/Heartbeats/).textContent).toContain("1");
  expect(parseFloat(screen.getByTitle(/step.start/).style.left)).toBeCloseTo(100 / 6);
  expect(screen.getByTitle(/step.pr/).className).toBe(screen.getByTitle(/step.pushed/).className);
  expect(screen.getByText(/Process killed/).textContent).toContain("02:00:00 ↳ Resumed 02:15:00 · step resolve · Tirion session ses_sample");
  expect(motion.animate).toHaveBeenCalledWith(expect.anything(), { transform: ["scaleY(0)", "scaleY(1)"] }, { duration: 0.24 });
  expect(motion.animate).toHaveBeenCalledWith(expect.anything(), { opacity: [0, 1] }, { delay: 0.24, duration: 0.16 });
  unmount();
  expect(motion.cancel).toHaveBeenCalledTimes(2);
});

it("never claims a kill from a restart or checkpoint alone", () => {
  const restart = run(event(0, "pass.finished"), event(2, "process.started"), event(2, "process.resumed"),
    event(3, "process.resumed", { cell: "sw-31-release" }));
  render(<Timeline run={restart} />);
  expect(screen.getByText(/gap inferred/).textContent).toContain("23:00:00 ↳ Resumed 01:00:00");
  expect(screen.getByText("sw-31-release")).toBeTruthy();
  expect(screen.queryByText(/Process killed/)).toBeNull();
});

it("replays four seconds per hour, pauses, seeks and finishes at the final event", () => {
  render(<Timeline run={full} />);
  expect(log()).toContain("night.end");
  space();
  expect(log()).toContain("night.start");
  expect(log()).not.toContain("step.start");
  expect(motion.animate).toHaveBeenLastCalledWith(start, start + 6 * hour, expect.objectContaining({ duration: 24, ease: "linear" }));
  fireEvent.click(screen.getByRole("button", { name: /Pause/ }));
  expect(motion.stop).toHaveBeenCalledOnce();
  scrub(2);
  expect(log()).toContain("pass.heartbeat");
  expect(log()).not.toContain("process.killed");
  fireEvent.keyDown(screen.getByRole("slider"), { key: " " });
  expect(motion.animate).toHaveBeenLastCalledWith(start + 2 * hour, start + 6 * hour, expect.objectContaining({ duration: 16 }));
  const [, , options] = vi.mocked(motion.animate).mock.lastCall as unknown as [number, number, { onUpdate: (time: number) => void; onComplete: () => void }];
  act(() => { options.onUpdate(start + 6 * hour); options.onComplete(); });
  expect(log()).toContain("night.end");
  expect(screen.getByRole("button", { name: /Replay/ })).toBeTruthy();
});

it("leaves Space on other controls alone and cancels replay when motion is reduced", () => {
  render(<Timeline run={full} />);
  fireEvent.keyDown(screen.getByRole("button"), { key: " " });
  expect(log()).toContain("night.end");
  space();
  media.matches = true;
  act(() => { media.dispatchEvent(new Event("change")); });
  expect(motion.stop).toHaveBeenCalledOnce();
  expect(log()).toContain("night.end");
  expect(screen.queryByRole("button")).toBeNull();
});

it("renders the final state without motion, retaining manual scrubbing", () => {
  media.matches = true;
  render(<Timeline run={full} />);
  space();
  expect(log()).toContain("night.end");
  expect(motion.animate).not.toHaveBeenCalled();
  scrub(1);
  expect(screen.getByRole("slider").getAttribute("aria-valuetext")).toBe("00:00:00");
  expect(log()).not.toContain("step.done");
  fireEvent.keyDown(screen.getByRole("slider"), { key: "ArrowRight" });
  expect(log()).toContain("step.done");
  fireEvent.keyDown(screen.getByRole("slider"), { key: "ArrowLeft" });
  expect(log()).not.toContain("pass.heartbeat");
});

it("handles empty and interrupted single-event nights without inventing a resume", () => {
  const { rerender } = render(<Timeline run={run()} />);
  expect(screen.getByText(/No events/)).toBeTruthy();
  rerender(<Timeline run={run(event(0, "process.killed"))} />);
  expect(screen.getByRole("slider").hasAttribute("disabled")).toBe(true);
  expect(screen.queryByText(/Resumed/)).toBeNull();
});
