import { afterEach, describe, expect, it, vi } from "vitest";
import { LAB_POD_LINE } from "@synap/shared-utils";
import {
  composeInstructions,
  INSTRUCTIONS_BUDGET_BYTES,
  reflexProseWithScope,
} from "./index.js";

afterEach(() => vi.unstubAllEnvs());

describe("MCP instructions on a lab pod (UI loop D1)", () => {
  it("a non-lab pod's instructions are unchanged: no lab line", () => {
    vi.stubEnv("SYNAP_LAB_POD", "");
    for (const profile of ["full", "entry"] as const) {
      expect(composeInstructions(undefined, profile)).not.toContain(
        LAB_POD_LINE
      );
      expect(composeInstructions("g", profile, "A scope line.")).not.toContain(
        "lab pod"
      );
    }
  });

  it("a lab pod says it once, and the whole still fits the budget", () => {
    vi.stubEnv("SYNAP_LAB_POD", "1");
    for (const profile of ["full", "entry"] as const) {
      const text = composeInstructions(undefined, profile);
      expect(text.split(LAB_POD_LINE).length).toBe(2);
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(
        INSTRUCTIONS_BUDGET_BYTES
      );
    }
    expect(reflexProseWithScope("full", "This is a team pod.")).toContain(
      LAB_POD_LINE
    );
  });
});
