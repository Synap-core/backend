import { describe, expect, it } from "vitest";
import { setAreaLevel } from "@synap-core/types/grants";
import { actsWiden, roleWidens } from "./role-widens";

const SEE = setAreaLevel([], "records", "see");
const CHANGE = setAreaLevel([], "records", "change");

describe("roleWidens", () => {
  it("is true when the new list gives something the old one did not", () => {
    expect(roleWidens(SEE, CHANGE)).toBe(true);
    expect(roleWidens(["entity.read"], ["*"])).toBe(true);
  });

  it("is false for the same list or a narrower one", () => {
    expect(roleWidens(CHANGE, CHANGE)).toBe(false);
    expect(roleWidens(CHANGE, SEE)).toBe(false);
    expect(roleWidens(["*"], CHANGE)).toBe(false);
  });
});

describe("actsWiden", () => {
  it("is true when an act goes from asking first to going ahead", () => {
    expect(
      actsWiden(
        "editor",
        { "record.delete": "asks_first" },
        { "record.delete": "goes_ahead" }
      )
    ).toBe(true);
    // The Editor row's own default asks first: stating nothing is that answer.
    expect(actsWiden("editor", {}, { "record.delete": "goes_ahead" })).toBe(
      true
    );
  });

  it("is true for an act that goes from never to asking first", () => {
    expect(
      actsWiden(
        "editor",
        { "record.delete": "never" },
        { "record.delete": "asks_first" }
      )
    ).toBe(true);
  });

  it("is false for the same answers, a stricter one, or words that change nothing", () => {
    expect(
      actsWiden(
        "editor",
        { "record.delete": "asks_first" },
        { "record.delete": "never" }
      )
    ).toBe(false);
    expect(actsWiden("editor", {}, { "record.delete": "asks_first" })).toBe(
      false
    );
    // A viewer base never approves, whatever is stored: nothing is given.
    expect(actsWiden("viewer", {}, { "proposal.approve": "goes_ahead" })).toBe(
      false
    );
  });
});
