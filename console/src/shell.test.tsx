// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readSite } from "../../scripts/console-data.js";
import { App } from "./App.js";
import { Morning } from "./Morning.js";
import { match, preloaded } from "./routes.js";
import { reducedMotion, sample, screenMedia } from "./sample.js";
import { primeSite } from "./site.js";

vi.mock("motion/mini", () => ({ animate: vi.fn(() => ({ cancel: vi.fn(), stop: vi.fn() })) }));

const fixtures = sample();

beforeAll(async () => {
  await Promise.all([import("./ConsoleFrame.js"), import("./menus.js"), import("./Night.js"), import("./Lines.js"), import("./Footer.js")]);
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  primeSite(undefined);
  history.replaceState(null, "", "/");
});

describe("routes", () => {
  it("gives every page its own route and layout, and the not found page to anything else", () => {
    for (const path of ["#/", "#/how", "#/trust", "#/verify", "#/faq", "#/docs", "#/changelog"]) {
      expect(match(path)?.layout).toBe("public");
    }
    for (const path of ["#/morning", "#/nights", "#/lines", "#/debt", "#/bench", "#/advisories", "#/night/2026-12-21", "#/fix/7343"]) {
      expect(match(path)?.layout).toBe("console");
    }
    expect(match("#/night/")).toBeUndefined();
    expect(match("#/nowhere")).toBeUndefined();
    expect(match("")?.name).toBe("#/");
  });

  it("warms a route's chunk when its link is hovered or focused, then loads it lazily on the visit", async () => {
    primeSite(readSite(join(import.meta.dirname, "../..")));
    const user = userEvent.setup();
    render(<App data={fixtures.data} runs={fixtures.runs} />);
    const site = within(screen.getByRole("navigation", { name: "Site" }));
    expect(preloaded.has("#/trust")).toBe(false);
    await user.hover(site.getByRole("link", { name: "Trust" }));
    expect(preloaded.has("#/trust")).toBe(true);
    site.getByRole("link", { name: "Docs" }).focus();
    expect(preloaded.has("#/docs")).toBe(true);
    await user.click(site.getByRole("link", { name: "Trust" }));
    expect(await screen.findByRole("heading", { name: "Trust rules" })).toBeTruthy();
    expect(await screen.findAllByRole("heading", { name: "Enforced in" })).not.toHaveLength(0);
  });
});

describe("mobile", () => {
  it("opens the console drawer from the header, keeps focus inside, and closes on Escape and on navigation", async () => {
    history.replaceState(null, "", "#/morning");
    const user = userEvent.setup();
    render(<App data={fixtures.data} runs={fixtures.runs} />);
    const menu = await screen.findByRole("button", { name: "Menu" });
    await user.click(menu);
    const drawer = await screen.findByRole("dialog", { name: "Console menu" });
    const first = within(drawer).getByRole("button", { name: "Close" });
    expect(document.activeElement).toBe(first);
    expect(menu.getAttribute("aria-expanded")).toBe("true");
    // Shift+Tab from the first item wraps to the last, and Tab from the last wraps to the first.
    await user.tab({ shift: true });
    const items = drawer.querySelectorAll<HTMLElement>("a[href], button");
    expect(document.activeElement).toBe(items[items.length - 1]);
    await user.tab();
    expect(document.activeElement).toBe(first);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Console menu" })).toBeNull();
    expect(document.activeElement).toBe(menu);
    await user.click(menu);
    await user.click(within(await screen.findByRole("dialog", { name: "Console menu" })).getByRole("link", { name: "Lines" }));
    await screen.findByRole("heading", { name: "Release lines" });
    expect(screen.queryByRole("dialog", { name: "Console menu" })).toBeNull();
  });

  it("turns the top navigation into a menu sheet on public pages", async () => {
    const user = userEvent.setup();
    render(<App data={fixtures.data} runs={fixtures.runs} />);
    await user.click(screen.getByRole("button", { name: "Menu" }));
    const sheet = within(await screen.findByRole("dialog", { name: "Site menu" }));
    expect(sheet.getAllByRole("link").map(link => link.textContent)).toEqual(
      ["How it works", "Trust", "Verify", "Docs", "FAQ", "Changelog", "Open console"]);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Site menu" })).toBeNull();
  });

  it("shows the exposure matrix as one card per fix, with a chip per line, below 768px", async () => {
    vi.stubGlobal("matchMedia", screenMedia(reducedMotion(true), reducedMotion(true)));
    render(<Morning run={fixtures.run} />);
    // The matrix is the second phase of the morning report.
    const cards = within(await screen.findByRole("list", { name: "Exposure matrix" })).getAllByRole("listitem")
      .filter(item => item.parentElement?.getAttribute("aria-label") === "Exposure matrix");
    expect(screen.queryByRole("table", { name: "Exposure matrix" })).toBeNull();
    expect(cards).toHaveLength(fixtures.run.fixes.length);
    const fix = fixtures.run.fixes[0];
    const chips = within(screen.getByRole("list", { name: `Lines for #${fix}` })).getAllByRole("listitem");
    expect(chips.map(chip => chip.querySelector("code")?.textContent)).toEqual(fixtures.run.lines);
    cleanup();
    vi.stubGlobal("matchMedia", screenMedia(reducedMotion(true)));
    render(<Morning run={fixtures.run} />);
    expect(await screen.findByRole("table", { name: "Exposure matrix" })).toBeTruthy();
  });
});

describe("motion", () => {
  it("turns every animation and transition off when the reader asks for reduced motion", () => {
    const css = readFileSync(join(import.meta.dirname, "frame.module.css"), "utf8");
    const rule = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(rule).toMatch(/animation: none !important; transition: none !important;/);
    expect(css).toMatch(/--hover-time: 120ms/);
    const animate = vi.fn();
    HTMLElement.prototype.animate = animate as unknown as HTMLElement["animate"];
    try {
      vi.stubGlobal("matchMedia", screenMedia(reducedMotion(true)));
      render(<App data={fixtures.data} runs={fixtures.runs} />);
      expect(animate).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, "animate");
    }
  });
});
