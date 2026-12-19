// A minimal valid Cell for durability tests.
import type { Cell } from "../../src/types.js";

export function makeCell(overrides: Partial<Cell> = {}): Cell {
  return {
    id: "sw-7343-5.x",
    fix: {
      pr: 7343,
      mergeSha: "0123456789abcdef0123456789abcdef01234567",
      title: "fix: reject bad header",
      body: "",
      labels: ["backport"],
      files: ["lib/headers.js"],
      testFiles: ["test/headers.test.js"],
      additions: 4,
      deletions: 1,
      mergedAt: "2026-12-18T10:00:00Z",
    },
    line: "5.x",
    baseSha: "fedcba9876543210fedcba9876543210fedcba98",
    status: "running",
    evidenceDir: "state/evidence/sw-7343-5.x",
    updatedAt: "2026-12-19T20:00:00.000Z",
    ...overrides,
  };
}
