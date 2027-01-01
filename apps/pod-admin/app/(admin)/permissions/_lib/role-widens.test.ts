import { describe, expect, it } from "vitest";
import { setAreaLevel } from "@synap-core/types/grants";
import { roleWidens } from "./role-widens";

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
