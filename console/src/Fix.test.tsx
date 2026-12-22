// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Run } from "../../scripts/console-data.js";
import { Fix } from "./Fix.js";
import { reducedMotion, sample } from "./sample.js";

const motion = vi.hoisted(() => {
  const cancel = vi.fn();
  return { animate: vi.fn<(...args: unknown[]) => { cancel: () => void; stop: () => void }>(() => ({ cancel, stop: vi.fn() })), cancel };
});
vi.mock("motion/mini", () => ({ animate: motion.animate }));

const { run, data } = sample();
let media = reducedMotion(true);
const evidence = () => within(screen.getByRole("table", { name: "Release evidence" }));
type Entry = Run["events"][number];
const probe = (minute: number, verdict: string, extra = {}): Entry => ({
  night: run.date, ts: `2026-12-21T23:${String(minute).padStart(2, "0")}:00Z`, pass: 1, event: "tracer.probe",
  data: { pr: 5, verdict, ...extra },
}) as Entry;

beforeEach(() => {
  media = reducedMotion(true);
  vi.stubGlobal("matchMedia", () => media);
  HTMLElement.prototype.animate = vi.fn();
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLElement.prototype, "animate");
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("Fix", () => {
  it("shows the origin card and the final bisect range at once under reduced motion", () => {
    const { container } = render(<Fix run={run} fix={7343} />);
    const card = screen.getByText(/Introduced by/);
    expect(card.textContent).toBe("Nnora Introduced by #6911a1b2c3d · v5.1.0 · 8 probes");
    expect(within(card).getByRole("link").getAttribute("href")).toBe("https://github.com/acme/patient/pull/6911");
    expect(screen.getByText("256 commits · 8 probes")).toBeTruthy();
    const strip = container.querySelector("[aria-hidden='true'][style*='width: 256px']") as HTMLElement;
    expect(strip.querySelectorAll("i")).toHaveLength(8);
    // One commit remains, outlined: the probes at 181 (good) and 182 (bad).
    expect((strip.querySelector("b") as HTMLElement).style).toMatchObject({ left: "181px", width: "1px" });
    expect((strip.querySelector("i") as HTMLElement).style).toMatchObject({ left: "0px", width: "128px", transformOrigin: "left" });
    expect(screen.queryByRole("button", { name: /Replay bisect/ })).toBeNull();
    expect(motion.animate).not.toHaveBeenCalled();
  });

  it("plays each probe in sequence, 220ms apart, and replays on request", () => {
    media.matches = false;
    const { unmount } = render(<Fix run={run} fix={7343} />);
    expect(motion.animate).toHaveBeenCalledTimes(9);
    expect(motion.animate).toHaveBeenNthCalledWith(2, expect.anything(),
      { opacity: [0, 1], transform: ["scaleX(0)", "scaleX(1)"] }, { duration: 0.22, delay: 0.22 });
    fireEvent.click(screen.getByRole("button", { name: "↻ Replay bisect" }));
    expect(motion.cancel).toHaveBeenCalledTimes(9);
    expect(motion.animate).toHaveBeenCalledTimes(18);
    unmount();
    expect(motion.cancel).toHaveBeenCalledTimes(18);
  });

  it("lists exposure, conflict, Tirion run, red to green proof, gate and draft per line", () => {
    render(<Fix run={run} fix={7343} />);
    const [, backported, unaffected] = evidence().getAllByRole("row");
    expect(within(backported as HTMLElement).getAllByRole("cell").map(cell => cell.textContent)).toEqual([
      "npx tap test/http2.test.js · exit 1 · 87b11c2context drift",
      "ses_b2c718m 41s · $0.12",
      "■ Red → ◧ Green9bbe210",
      "●PassedCoverage: OK",
      "#101 →",
    ]);
    expect(within(backported as HTMLElement).getByRole("link").getAttribute("href")).toBe("https://github.com/acme/patient/pull/101");
    expect(within(unaffected as HTMLElement).getAllByRole("cell").map(cell => cell.textContent)).toEqual([
      "npx tap test/http2.test.js · exit 0 · c2de07aNo conflict recorded",
      "No session",
      "⬚ Unverified",
      "⬚UnknownNo conditions recorded",
      "No draft",
    ]);
  });

  it("copies the OSV record and says so, or explains when the clipboard is unavailable", async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(<Fix run={run} fix={7343} />);
    expect(screen.getByText("A stream can write after the HTTP/2 connection closes.")).toBeTruthy();
    // A scrollable region with a name, not a bare focus stop on a non-interactive element (Sonar S6845).
    const json = screen.getByRole("region", { name: "OSV advisory JSON" });
    expect(json.tagName).toBe("PRE");
    expect(json.hasAttribute("tabindex")).toBe(false);
    expect(within(json).getByText(/"schema_version": "1.6.0"/)).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy JSON" })));
    expect(JSON.parse(writeText.mock.lastCall?.[0] ?? "")).toMatchObject({ id: "STERNWAY-patient-7343" });
    expect(screen.getByRole("status").textContent).toBe("✓ Copied");
    writeText.mockRejectedValueOnce(new Error("denied"));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy JSON" })));
    expect(screen.getByRole("status").textContent).toBe("⊘ Copy unavailable. Select the JSON manually.");
  });

  it("says what is missing instead of guessing: no origin, probes, advisory or evidence", () => {
    const { rerender } = render(<Fix run={run} fix={7287} />);
    expect(screen.getByText("⬚ Origin unknown")).toBeTruthy();
    expect(screen.getByText("No probe sequence recorded.")).toBeTruthy();
    expect(screen.getByText("No advisory published.")).toBeTruthy();
    expect(evidence().getAllByRole("row")).toHaveLength(3);
    expect(evidence().getByText("FEATURE_ABSENT")).toBeTruthy();
    rerender(<Fix run={run} fix={999} />);
    expect(screen.getByText("No line evidence recorded.")).toBeTruthy();
  });

  it("takes each line from the newest night that has it, and links every evidence file of the fix from nights and the audit", () => {
    const newer: Run = { ...run, date: "2026-12-23", events: [], fixes: [], proofs: [], advisories: [], evidenceFiles: ["evidence/sw-7343-5.x/verify.json", "evidence/sw-1-5.x/expose.json"] };
    const { container } = render(<Fix run={run} runs={[run, newer]} data={data} fix={7343} />);
    // The newest night has no cell of this fix: the lines still show their state from the older night.
    expect(evidence().getAllByRole("row")).toHaveLength(3);
    expect(evidence().queryByText("No line evidence recorded.")).toBeNull();
    const hrefs = within(screen.getByRole("list", { name: "Evidence files" })).getAllByRole("link").map(link => link.getAttribute("href"));
    const base = "https://github.com/angelraph/sternway/blob/main/console/fixtures/runs";
    expect(hrefs[0]).toBe(`${base}/2026-12-23/evidence/sw-7343-5.x/verify.json`);
    expect(hrefs).toContain(`${base}/${run.date}/evidence/sw-7343-4.x/expose.json`);
    expect(hrefs).toContain(`${base}/${run.date}/evidence/sw-7343-5.x/expose.json`);
    expect(hrefs.some(href => href?.startsWith(`${base}/audit-`) && href.includes("/evidence/sw-7343-"))).toBe(true);
    expect(hrefs.every(href => href?.includes("/sw-7343-"))).toBe(true);
    expect(container.textContent).not.toContain("sw-1-5.x");
  });

  it("says when a fix has no evidence file", () => {
    render(<Fix run={run} fix={999} />);
    expect(screen.getByText("No evidence files recorded.")).toBeTruthy();
  });

  it("draws older logs without commit positions as a schematic range", () => {
    const events = [probe(1, "good"), probe(2, "bad"), probe(3, "skip"), probe(4, "bad"),
      { ...probe(5, "done"), event: "step.done", data: { pr: 5, origin: "unknown" } } as Entry];
    const { container } = render(<Fix run={{ ...run, events, proofs: [], advisories: [] }} fix={5} />);
    expect(screen.getByText("Schematic range · 3 probes")).toBeTruthy();
    expect(screen.getByText("⬚ Origin unknown")).toBeTruthy();
    const strip = container.querySelector("[style*='width: 320px']") as HTMLElement;
    expect([...strip.querySelectorAll("i")].map(part => part.style.width)).toEqual(["160px", "80px", "40px"]);
    expect(strip.querySelector("b")).toBeNull();
  });
});
