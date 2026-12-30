/**
 * A cell the space's template declares as its Home is OFFERED in the picker,
 * tagged as coming with the template: a row of its own (the map keeps its own),
 * only when this pod can draw it, and preselected only for a space with no Home.
 */
import { describe, expect, it } from "vitest";
import {
  DECLARED_KEY,
  MAP_KEY,
  declaredCellRow,
  preselectedCandidate,
  type HomeChoice,
} from "./model";
import { en, fr } from "./copy";

const cell = (cellKey: string): HomeChoice => ({ kind: "cell", cellKey });
const drawable = () => true;

describe("declaredCellRow", () => {
  it("a declared cell other than the map is a row", () => {
    expect(declaredCellRow(cell("cell:acme:cockpit"), null, drawable)).toBe(
      "cell:acme:cockpit"
    );
  });
  it("the map has its own row; a view or nothing has none", () => {
    expect(declaredCellRow(cell("cell:m"), "cell:m", drawable)).toBeNull();
    expect(
      declaredCellRow({ kind: "view", viewId: "v" }, null, drawable)
    ).toBeNull();
    expect(declaredCellRow(null, null, drawable)).toBeNull();
  });
  it("a cell this pod cannot draw is not offered", () => {
    expect(
      declaredCellRow(cell("cell:acme:cockpit"), null, () => false)
    ).toBeNull();
  });
});

describe("preselectedCandidate with a declared cell", () => {
  const base = {
    of: "workspace" as const,
    declared: cell("cell:acme:cockpit"),
    viewIds: [],
    pageIds: [],
    mapCellKey: "cell:m",
    declaredCellKey: "cell:acme:cockpit",
  };
  it("a space with no Home starts on it", () => {
    expect(preselectedCandidate({ ...base, unbound: true })).toBe(DECLARED_KEY);
  });
  it("a space with a Home starts on its own, never on the template's", () => {
    expect(
      preselectedCandidate({ ...base, unbound: false, current: MAP_KEY })
    ).toBe(MAP_KEY);
    expect(preselectedCandidate({ ...base, unbound: false })).toBeNull();
  });
});

describe("the words", () => {
  it("are in English and in French", () => {
    for (const k of [
      "home.pick.fromTemplate",
      "home.pick.fromTemplate.meta",
    ] as const) {
      expect(en[k]).toBeTruthy();
      expect(fr[k]).toBeTruthy();
    }
  });
});
