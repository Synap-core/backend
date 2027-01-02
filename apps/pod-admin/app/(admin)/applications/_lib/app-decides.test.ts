import { describe, expect, it } from "vitest";
import { APP_DECIDES_GROUPS } from "@synap-core/types/app-decides";
import {
  APP_DECIDES_LEVELS,
  atLevel,
  levelOf,
  restLine,
  toggled,
} from "./app-decides";

describe("the named choices", () => {
  it("name none and every group; some groups are neither", () => {
    expect(levelOf([])).toBe("none");
    expect(levelOf(["imports", "changes", "followups"])).toBe("daily");
    expect(levelOf(["changes"])).toBeNull();
    expect(levelOf(["changes", "imports"])).toBeNull();
  });

  it("each named choice round-trips", () => {
    for (const l of APP_DECIDES_LEVELS) expect(levelOf(atLevel(l))).toBe(l);
    expect(atLevel("daily")).toEqual([...APP_DECIDES_GROUPS]);
    expect(atLevel("none")).toEqual([]);
  });
});

describe("one switch", () => {
  it("turns a group on or off, leaving the others and the order", () => {
    expect(toggled(["changes"], "imports", true)).toEqual([
      "changes",
      "imports",
    ]);
    expect(toggled([...APP_DECIDES_GROUPS], "followups", false)).toEqual([
      "changes",
      "imports",
    ]);
  });
});

describe("the line under the rows", () => {
  it("says everything opens in the pod only when nothing is approved", () => {
    expect(restLine([])).toBe("all");
    expect(restLine(["changes"])).toBe("rest");
  });
});
