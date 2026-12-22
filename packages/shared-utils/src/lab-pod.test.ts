import { describe, expect, it } from "vitest";
import { isLabPod, LAB_POD_LINE, LAB_POD_REASON } from "./lab-pod.js";

describe("isLabPod", () => {
  it("is true only for SYNAP_LAB_POD=1", () => {
    expect(isLabPod({ SYNAP_LAB_POD: "1" })).toBe(true);
  });
  it("is false when absent, empty or any other value", () => {
    for (const v of [undefined, "", "0", "true", "yes", " 1", "1 "]) {
      expect(isLabPod({ SYNAP_LAB_POD: v })).toBe(false);
    }
    expect(isLabPod({})).toBe(false);
  });
  it("reads process.env by default", () => {
    const before = process.env.SYNAP_LAB_POD;
    try {
      delete process.env.SYNAP_LAB_POD;
      expect(isLabPod()).toBe(false);
      process.env.SYNAP_LAB_POD = "1";
      expect(isLabPod()).toBe(true);
    } finally {
      if (before === undefined) delete process.env.SYNAP_LAB_POD;
      else process.env.SYNAP_LAB_POD = before;
    }
  });
  it("names the audit reason and one short line", () => {
    expect(LAB_POD_REASON).toBe("lab-pod");
    expect(LAB_POD_LINE.length).toBeLessThan(160);
  });
});
