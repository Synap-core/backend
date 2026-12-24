/** What `?change=<id>` opens on an object's page (`openedChange`). */
import { describe, expect, it } from "vitest";
import { openedChange } from "./proposed-changes-model";

describe("openedChange", () => {
  it("names no change, or the waiting list is still being read: nothing yet", () => {
    expect(openedChange(null, { status: "ok", ids: ["a"] })).toEqual({
      kind: "none",
    });
    expect(openedChange("a", { status: "loading", ids: [] })).toEqual({
      kind: "none",
    });
  });

  it("a change that still waits opens in place", () => {
    expect(openedChange("a", { status: "ok", ids: ["b", "a"] })).toEqual({
      kind: "waiting",
      id: "a",
    });
  });

  it("a change that no longer waits (decided) is drawn above the object", () => {
    expect(openedChange("a", { status: "ok", ids: ["b"] })).toEqual({
      kind: "decided",
      id: "a",
    });
    // A failed list read does not hide a request the address named.
    expect(openedChange("a", { status: "failed", ids: [] })).toEqual({
      kind: "decided",
      id: "a",
    });
  });
});
