// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { scopedName, staticHero } from "../vite.config.js";
import { Landing } from "./Landing.js";
import { MorningRoute } from "./Morning.js";

const folder = join(import.meta.dirname, "..");
const source = readFileSync(join(folder, "index.html"), "utf8");
const page = new DOMParser().parseFromString(source, "text/html");
const root = page.getElementById("root") as HTMLElement;
const hero = (name: string) => root.querySelector(`[data-hero="${name}"]`);
const script = root.querySelector("script:not([src])")?.textContent ?? "";

/** Runs the inline script for an address and returns the hero it picked. */
function pick(hash: string) {
  const element = { dataset: {} as Record<string, string> };
  new Function("location", "document", script)({ hash }, { documentElement: element });
  return element.dataset.hero;
}

afterEach(cleanup);

describe("static heroes in index.html", () => {
  it("carries the landing hero with the same heading as React, inside #root", () => {
    render(<Landing data={undefined} runs={[]} />);
    const heading = screen.getByRole("heading", { level: 1 }).textContent;
    expect(hero("landing")?.querySelector("h1")?.textContent).toBe(heading);
    expect(hero("landing")?.querySelector("section")?.getAttribute("class")).toBe("{{summary.hero}}");
  });

  it("carries the morning hero with the heading React paints before the data arrives", () => {
    render(<MorningRoute data={undefined} runs={[]} path="#/morning" search={new URLSearchParams()} />);
    const heading = screen.getByRole("heading", { level: 1 }).textContent;
    expect(heading).toBe("Morning report");
    expect(hero("morning")?.querySelector("main h1")?.textContent).toBe(heading);
  });

  it("puts the picking script before both heroes", () => {
    expect(root.firstElementChild?.tagName).toBe("SCRIPT");
    expect(root.querySelectorAll("[data-hero]")).toHaveLength(2);
  });

  it("shows the landing hero on #/, the morning hero on #/morning, and neither on other routes", () => {
    expect(pick("")).toBe("landing");
    expect(pick("#/")).toBe("landing");
    expect(pick("#/morning")).toBe("morning");
    expect(pick("#/morning?x=1")).toBe("morning");
    expect(pick("#/nights")).toBe("");
    expect(pick("#/fix/7343")).toBe("");
    // The stylesheet in the head hides every hero the script did not pick.
    expect(page.head.querySelector("style")?.textContent).toContain("html:not([data-hero=morning]) [data-hero=morning]");
  });

  it("names only classes that exist, and fills them with the build's class names", () => {
    const html = (staticHero().transformIndexHtml as { handler: (html: string) => string }).handler(source);
    expect(html).not.toContain("{{");
    for (const [, file, name] of source.matchAll(/\{\{(\w+)\.(\w+)\}\}/g)) {
      const css = join(folder, "src", `${file}.module.css`);
      expect(readFileSync(css, "utf8")).toMatch(new RegExp(String.raw`\.${name}\b`));
      expect(html).toContain(`class="${scopedName(name as string, css)}"`);
    }
  });
});
