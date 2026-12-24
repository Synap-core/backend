/**
 * The base of a governed edit (`edit-base.ts`): an approval writes only what
 * the edit changed, onto the CURRENT object, and only if what it changes
 * still holds the value it was proposed on (lost updates, findings 3e98af1b,
 * 4f3db0c9; retrospective P8). Pure: no database.
 */
import { describe, expect, it } from "vitest";
import {
  bagEditBase,
  editBaseOf,
  fieldsChangedSinceBase,
  mergeBagOnBase,
  mergeStagesOnBase,
  splitBase,
  stagesEditBase,
} from "./edit-base.js";

const s = (key: string, name = key) => ({ key, name });

describe("editBaseOf / fieldsChangedSinceBase", () => {
  it("names only the touched fields that moved", () => {
    const base = editBaseOf({ body: "v1", name: "n", metadata: { a: 1 } }, [
      "body",
      "metadata.a",
    ]);
    expect(
      fieldsChangedSinceBase(
        { body: "v1", name: "other", metadata: { a: 1, b: 2 } },
        base
      )
    ).toEqual([]);
    expect(
      fieldsChangedSinceBase({ body: "v2", metadata: { a: 3 } }, base)
    ).toEqual(["body", "metadata.a"]);
  });
});

describe("mergeStagesOnBase", () => {
  const base = stagesEditBase([s("a"), s("b"), s("c")]);

  it("applies the edited stage onto the current list, keeping a stage edited meanwhile", () => {
    const current = [s("a", "A by someone"), s("b"), s("c")];
    const proposed = [s("a"), s("b", "B by me"), s("c")];
    expect(mergeStagesOnBase(current, proposed, base)).toEqual({
      ok: true,
      stages: [s("a", "A by someone"), s("b", "B by me"), s("c")],
    });
  });

  it("refuses when the stage it edits changed since", () => {
    const current = [s("a"), s("b", "B by someone"), s("c")];
    const proposed = [s("a"), s("b", "B by me"), s("c")];
    expect(mergeStagesOnBase(current, proposed, base)).toEqual({
      ok: false,
      changed: ["stages.b"],
    });
  });

  it("removes a stage only if it still holds its base", () => {
    expect(
      mergeStagesOnBase([s("a"), s("b"), s("c")], [s("a"), s("c")], base)
    ).toEqual({ ok: true, stages: [s("a"), s("c")] });
    expect(
      mergeStagesOnBase(
        [s("a"), s("b", "edited"), s("c")],
        [s("a"), s("c")],
        base
      )
    ).toEqual({ ok: false, changed: ["stages.b"] });
  });

  it("inserts an added stage after the one it follows; a stage added meanwhile stays", () => {
    const current = [s("a"), s("b"), s("c"), s("z")];
    const proposed = [s("a"), s("new"), s("b"), s("c")];
    expect(mergeStagesOnBase(current, proposed, base)).toEqual({
      ok: true,
      stages: [s("a"), s("new"), s("b"), s("c"), s("z")],
    });
  });

  it("refuses an added key somebody else added meanwhile", () => {
    expect(
      mergeStagesOnBase(
        [s("a"), s("b"), s("c"), s("new", "theirs")],
        [s("a"), s("b"), s("c"), s("new", "mine")],
        base
      )
    ).toEqual({ ok: false, changed: ["stages.new"] });
  });

  it("a reorder applies only onto an unchanged order", () => {
    expect(
      mergeStagesOnBase(
        [s("a", "A2"), s("b"), s("c")],
        [s("c"), s("a"), s("b")],
        base
      )
    ).toEqual({ ok: true, stages: [s("c"), s("a", "A2"), s("b")] });
    expect(
      mergeStagesOnBase(
        [s("a"), s("b"), s("c"), s("z")],
        [s("c"), s("a"), s("b")],
        base
      )
    ).toEqual({ ok: false, changed: ["stages order"] });
  });

  it("refuses rather than drop a stage with no key", () => {
    expect(
      mergeStagesOnBase([s("a"), { name: "no key" }], [s("a")], base)
    ).toEqual({ ok: false, changed: ["stages"] });
  });
});

describe("mergeBagOnBase (workspace settings)", () => {
  const stored = { theme: "dark", lang: "fr", beta: true };
  const base = bagEditBase("settings", stored, [
    ...Object.keys(stored),
    "newKey",
  ]);

  it("writes only the keys the edit changed, onto the current bag", () => {
    // The edit (built on `stored`) changes `lang`; meanwhile `theme` moved
    // and `added` appeared: both stay.
    const current = { theme: "light", lang: "fr", beta: true, added: 1 };
    const proposed = { theme: "dark", lang: "en", beta: true };
    expect(mergeBagOnBase("settings", current, proposed, base)).toEqual({
      ok: true,
      bag: { theme: "light", lang: "en", beta: true, added: 1 },
    });
  });

  it("removes a key the edit dropped, adds one it set", () => {
    const proposed = { theme: "dark", lang: "fr", newKey: 7 };
    expect(mergeBagOnBase("settings", stored, proposed, base)).toEqual({
      ok: true,
      bag: { theme: "dark", lang: "fr", newKey: 7 },
    });
  });

  it("refuses when a key it changes moved since", () => {
    const current = { ...stored, lang: "de" };
    const proposed = { ...stored, lang: "en" };
    expect(mergeBagOnBase("settings", current, proposed, base)).toEqual({
      ok: false,
      changed: ["settings.lang"],
    });
  });

  it("splitBase separates the bag from the other fields", () => {
    expect(
      splitBase({ "settings.a": "1", "space.name": "2" }, "settings")
    ).toEqual({ bag: { "settings.a": "1" }, rest: { "space.name": "2" } });
  });
});
