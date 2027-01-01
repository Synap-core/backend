import { describe, expect, it } from "vitest";
import {
  APP_DECIDES_DEFAULT,
  APP_DECIDES_GROUPS,
  groupsOfLevel,
  levelOf,
  opensMore,
} from "./app-decides";
import {
  askKind,
  askedFor,
  atLevel,
  drawnGroups,
  drawnLevels,
  restLine,
  shownLevel,
  toggled,
} from "./app-decides-model";

const THREE = ["changes", "followups", "imports"] as const;

describe("levelOf", () => {
  it("names none, the everyday default, almost everything, and the rest custom", () => {
    expect(levelOf([])).toBe("none");
    expect(levelOf(APP_DECIDES_DEFAULT)).toBe("daily");
    expect(levelOf(["imports", "changes", "followups"])).toBe("daily");
    expect(levelOf(["changes", "followups", "imports", "sends"])).toBe(
      "custom"
    );
    expect(levelOf(["changes"])).toBe("custom");
    expect(levelOf([...APP_DECIDES_GROUPS])).toBe("almost");
  });

  it("each named level round-trips", () => {
    for (const l of ["none", "daily", "almost"] as const)
      expect(levelOf(groupsOfLevel(l))).toBe(l);
  });
});

describe("opensMore", () => {
  it("is true only when the next list adds a group", () => {
    expect(opensMore(["changes"], ["changes", "sends"])).toBe(true);
    expect(opensMore(["changes", "sends"], ["changes"])).toBe(false);
    expect(opensMore(["changes"], ["changes"])).toBe(false);
    expect(opensMore([], ["imports"])).toBe(true);
  });
});

describe("what is drawn", () => {
  it("draws only the groups the pod can open, in the contract's order", () => {
    expect(drawnGroups(THREE)).toEqual([...THREE]);
    expect(drawnGroups(["deletions", "changes"])).toEqual([
      "changes",
      "deletions",
    ]);
  });

  it("offers the third choice only when every group can be opened", () => {
    expect(drawnLevels(THREE)).toEqual(["none", "daily"]);
    expect(drawnLevels([...THREE, "sends"])).toEqual(["none", "daily"]);
    expect(drawnLevels(APP_DECIDES_GROUPS)).toEqual([
      "none",
      "daily",
      "almost",
    ]);
  });

  it("a level is kept to what the pod can open", () => {
    expect(atLevel("almost", THREE)).toEqual([...THREE]);
    expect(atLevel("none", THREE)).toEqual([]);
    expect(atLevel("almost", APP_DECIDES_GROUPS)).toEqual([
      ...APP_DECIDES_GROUPS,
    ]);
  });

  it("shows a level only when it is one of the choices", () => {
    expect(shownLevel([...THREE], THREE)).toBe("daily");
    expect(shownLevel([], THREE)).toBe("none");
    expect(shownLevel(["changes"], THREE)).toBeNull();
    expect(
      shownLevel(["changes", "followups", "imports", "sends"], THREE)
    ).toBeNull();
  });
});

describe("one switch", () => {
  it("turns a group on or off, leaving the others and the order", () => {
    expect(toggled(["changes"], "imports", true, THREE)).toEqual([
      "changes",
      "imports",
    ]);
    expect(toggled([...THREE], "followups", false, THREE)).toEqual([
      "changes",
      "imports",
    ]);
  });
});

describe("what opening asks first", () => {
  it("names only the asked groups that are newly added", () => {
    expect(askedFor(["changes"], ["changes", "sends"])).toEqual(["sends"]);
    expect(askedFor(["sends"], ["sends", "deletions"])).toEqual(["deletions"]);
    expect(askedFor([], ["sends", "deletions"])).toEqual([
      "sends",
      "deletions",
    ]);
    expect(askedFor(["sends"], ["changes"])).toEqual([]);
    expect(askedFor([], [...THREE])).toEqual([]);
  });

  it("picks one of the three wordings", () => {
    expect(askKind(["sends"])).toBe("sends");
    expect(askKind(["deletions"])).toBe("deletions");
    expect(askKind(["sends", "deletions"])).toBe("both");
    expect(askKind([])).toBeNull();
  });
});

describe("the line under the rows", () => {
  it("says everything opens in the pod only when nothing is approved", () => {
    expect(restLine([])).toBe("all");
    expect(restLine(["changes"])).toBe("rest");
  });
});
