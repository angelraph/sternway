import { describe, expect, it } from "vitest";
import { compareVersions, formatVersion, inRange, parseRange, parseVersion, satisfies } from "../../src/bench/semver.js";

describe("semver", () => {
  it("parses versions with a v, prereleases and build metadata, and nothing else", () => {
    expect(parseVersion("v4.29.1")).toEqual({ major: 4, minor: 29, patch: 1, pre: [] });
    expect(parseVersion("5.0.0-rc.1+build.7")).toEqual({ major: 5, minor: 0, patch: 0, pre: ["rc", "1"] });
    for (const bad of ["4.x", "4.29", "a.b.c", "1.2.3-", "", "1.2.3.4", "1.2.3-rc..1"]) expect(parseVersion(bad)).toBeUndefined();
    expect(formatVersion({ major: 1, minor: 2, patch: 3, pre: ["beta", "2"] })).toBe("1.2.3-beta.2");
  });

  it("orders versions, prereleases before their release", () => {
    const sorted = ["4.10.0", "4.2.0", "4.2.0-rc.2", "4.2.0-rc.10", "4.2.0-beta", "3.29.4"]
      .map((text) => parseVersion(text) ?? { major: 0, minor: 0, patch: 0, pre: [] })
      .sort(compareVersions)
      .map(formatVersion);
    expect(sorted).toEqual(["3.29.4", "4.2.0-beta", "4.2.0-rc.2", "4.2.0-rc.10", "4.2.0", "4.10.0"]);
    expect(compareVersions(parseVersion("1.0.0-1") ?? ({} as never), parseVersion("1.0.0-alpha") ?? ({} as never))).toBeLessThan(0);
    expect(compareVersions(parseVersion("1.0.0-alpha.1") ?? ({} as never), parseVersion("1.0.0-alpha") ?? ({} as never))).toBeGreaterThan(0);
  });

  it.each([
    [">=4.0.0 <4.29.1", "4.0.0", true],
    [">=4.0.0 <4.29.1", "4.29.0", true],
    [">=4.0.0 <4.29.1", "4.29.1", false],
    [">=4.0.0 <4.29.1", "3.29.4", false],
    [">= 4.0.0, < 4.29.1", "4.5.0", true],
    ["<= 3.29.4", "3.29.4", true],
    ["> 1.0.0", "1.0.0", false],
    ["= 1.2.3", "1.2.3", true],
    ["1.2.3", "1.2.4", false],
    ["==1.2.3", "1.2.3", true],
    ["<1.0.0 || >=2.0.0 <2.1.0", "2.0.5", true],
    ["<1.0.0 || >=2.0.0 <2.1.0", "1.5.0", false],
  ])("%s contains %s: %s", (range, version, expected) => {
    expect(inRange(version, range)).toBe(expected);
  });

  it("refuses ranges it does not understand instead of guessing", () => {
    for (const bad of ["4.x", ">=", "~1.2.3", "^1.2.3", "", "1.2.3 - 2.0.0", ">=1.0.0 |"]) expect(parseRange(bad)).toBeUndefined();
    expect(inRange("1.0.0", "4.x")).toBeUndefined();
    expect(inRange("v", ">=1.0.0")).toBeUndefined();
    expect(satisfies(parseVersion("1.0.0") ?? ({} as never), parseRange("<2.0.0") ?? [])).toBe(true);
  });
});
