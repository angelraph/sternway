// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Advisories } from "./Advisories.js";
import { Debt } from "./Debt.js";
import { FixPage } from "./Fix.js";
import { FixLink, fixTarget } from "./fixLink.js";
import { reducedMotion, sample } from "./sample.js";

vi.mock("motion/mini", () => ({ animate: vi.fn(() => ({ cancel: vi.fn(), stop: vi.fn() })) }));

const commit = "https://github.com/acme/patient/commit/5c081d4b7237f0eb2db9f1204dc6400e3aa1325e";
const links = { "7343": { url: commit, reason: "GitHub no longer serves PR #7343; this is its fix commit." } };
const { data, runs } = sample();

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => reducedMotion(true));
  HTMLElement.prototype.animate = vi.fn();
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLElement.prototype, "animate");
  vi.unstubAllGlobals();
});

describe("fixTarget", () => {
  it("uses the override and its reason as the title, else the plain PR link", () => {
    expect(fixTarget(links, "acme/patient", 7343)).toEqual({ href: commit, title: links["7343"].reason });
    expect(fixTarget(links, "acme/patient", 7344)).toEqual({ href: "https://github.com/acme/patient/pull/7344", title: undefined });
    expect(fixTarget(undefined, "acme/patient", 7343)).toEqual({ href: "https://github.com/acme/patient/pull/7343", title: undefined });
  });

  it("uses an override even when no repository is known, and has no target otherwise", () => {
    expect(fixTarget(links, undefined, 7343)?.href).toBe(commit);
    expect(fixTarget(links, undefined, 1)).toBeUndefined();
  });
});

describe("FixLink", () => {
  it("renders the number as a link with the reason as its title", () => {
    render(<><FixLink links={links} repo="acme/patient" number={7343} /><FixLink links={links} repo="acme/patient" number={5} /></>);
    const replaced = screen.getByRole("link", { name: "#7343" });
    expect(replaced.getAttribute("href")).toBe(commit);
    expect(replaced.getAttribute("title")).toBe(links["7343"].reason);
    const plain = screen.getByRole("link", { name: "#5" });
    expect(plain.getAttribute("href")).toBe("https://github.com/acme/patient/pull/5");
    expect(plain.hasAttribute("title")).toBe(false);
  });

  it("shows the number as text when nothing is known, and drops a labelled link", () => {
    render(<><FixLink links={{}} repo={undefined} number={9} /><FixLink links={{}} repo={undefined} number={9}>Merged fix</FixLink></>);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getAllByText("#9")).toHaveLength(1);
    expect(screen.queryByText("Merged fix")).toBeNull();
  });
});

describe("fix links on the screens", () => {
  it("replaces the PR link on the Backport debt page", () => {
    const link = () => within(screen.getByRole("table", { name: "Backport debt by fix and line" })).getByRole("link", { name: "#7343" });
    const { rerender } = render(<Debt audit={data.audit} links={links} />);
    expect(link().getAttribute("href")).toBe(commit);
    expect(link().getAttribute("title")).toBe(links["7343"].reason);
    rerender(<Debt audit={data.audit} links={{}} />);
    expect(link().getAttribute("href")).toBe("https://github.com/acme/patient/pull/7343");
  });

  it("links the merged fix on the fix page, with the override when there is one", () => {
    const { rerender } = render(<FixPage data={{ ...data, links }} runs={runs} fix={7343} />);
    expect(screen.getByRole("link", { name: "Merged fix on GitHub" }).getAttribute("href")).toBe(commit);
    rerender(<FixPage data={{ ...data, links: {} }} runs={runs} fix={7343} />);
    expect(screen.getByRole("link", { name: "Merged fix on GitHub" }).getAttribute("href")).toBe("https://github.com/acme/patient/pull/7343");
  });

  it("links the merged fix on the advisories page, with the override when there is one", () => {
    const { rerender } = render(<Advisories data={{ ...data, links }} runs={runs} />);
    expect(screen.getAllByRole("link", { name: "Merged fix on GitHub" }).map(link => link.getAttribute("href"))).toContain(commit);
    rerender(<Advisories data={{ ...data, links: {} }} runs={runs} />);
    expect(screen.getAllByRole("link", { name: "Merged fix on GitHub" }).map(link => link.getAttribute("href")))
      .toContain("https://github.com/acme/patient/pull/7343");
  });
});
