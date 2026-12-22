import { describe, expect, it } from "vitest";
import { refusalReason } from "./refusals.js";

describe("refusalReason", () => {
  it("words NO_CHANGE as a line that already handles the bug, for a person to confirm", () => {
    expect(refusalReason("NO_CHANGE")).toBe("Tirion found the line already handles this and made no change; a person should confirm");
  });
});
