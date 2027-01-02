import { describe, expect, it } from "vitest";
import {
  APP_DECIDES_GROUPS,
  APP_DECIDES_GROUP_OF_KIND,
  normalizeAppDecides,
} from "./index.js";

describe("what may be approved inside a trusted app", () => {
  it("is three groups", () => {
    expect(APP_DECIDES_GROUPS).toEqual(["changes", "followups", "imports"]);
  });

  it("each kind of request maps to one of them", () => {
    expect(APP_DECIDES_GROUP_OF_KIND).toEqual({
      records: "changes",
      documents: "changes",
      runs: "followups",
      steps: "followups",
      imports: "imports",
    });
  });

  it("a list is known groups, each once, in one order", () => {
    expect(
      normalizeAppDecides(["imports", "changes", "imports", "all", null, {}])
    ).toEqual(["changes", "imports"]);
    expect(normalizeAppDecides([])).toEqual([]);
  });
});
