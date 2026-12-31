import { describe, expect, it } from "vitest";
import { keyUseLine, type KeyUse } from "./key-use";

const none: KeyUse = {
  repointed: [],
  proposed: [],
  keptFixedKey: [],
  failed: [],
};

describe("keyUseLine", () => {
  it("says nothing when no tool was touched, or the answer is missing", () => {
    expect(keyUseLine(none)).toBeNull();
    expect(keyUseLine({ ...none, keptFixedKey: ["t"] })).toBeNull();
    expect(keyUseLine(undefined)).toBeNull();
  });
  it("says a tool now uses the key", () => {
    expect(keyUseLine({ ...none, repointed: ["t"] })).toBe("repointed");
  });
  it("says a change waits for approval", () => {
    expect(
      keyUseLine({ ...none, proposed: [{ toolId: "t", proposalId: "p" }] })
    ).toBe("proposed");
  });
  it("says a failure first, even next to a success", () => {
    expect(
      keyUseLine({
        ...none,
        repointed: ["a"],
        failed: [{ toolId: "b", reason: "x" }],
      })
    ).toBe("failed");
  });
});
