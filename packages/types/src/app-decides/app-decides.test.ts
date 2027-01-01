import { describe, expect, it } from "vitest";
import {
  APP_DECIDES_DEFAULT,
  APP_DECIDES_GROUPS,
  APP_DECIDES_GROUP_OF_KIND,
  normalizeAppDecides,
  opensMore,
} from "./index.js";

describe("what may be approved inside a trusted app", () => {
  it("is five groups, three of them by default", () => {
    expect(APP_DECIDES_GROUPS).toEqual([
      "changes",
      "followups",
      "imports",
      "sends",
      "deletions",
    ]);
    expect(APP_DECIDES_DEFAULT).toEqual(["changes", "followups", "imports"]);
  });

  it("no kind of request maps to sends or deletions", () => {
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

  it("opening more is adding sends or deletions, nothing else", () => {
    expect(opensMore([], ["changes", "followups", "imports"])).toBe(false);
    expect(opensMore(["changes"], ["changes", "sends"])).toBe(true);
    expect(opensMore(["sends"], ["sends", "deletions"])).toBe(true);
    expect(opensMore(["sends", "deletions"], ["sends"])).toBe(false);
    expect(opensMore(["sends"], ["changes", "sends"])).toBe(false);
  });
});
