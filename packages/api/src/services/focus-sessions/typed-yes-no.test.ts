import { describe, expect, it } from "vitest";
import { typedYesNo } from "./typed-yes-no.js";

describe("typedYesNo", () => {
  it.each(["yes", "Yes!", "  OK. ", "oui", "Accept", "d'accord"])(
    "%j is a yes",
    (text) => expect(typedYesNo(text)).toBe(true)
  );
  it.each(["no", "No.", "NON !", "reject", "nope"])("%j is a no", (text) =>
    expect(typedYesNo(text)).toBe(false)
  );
  it.each([
    "yes, but only for EU",
    "yes please do it",
    "not sure",
    "",
    "okay then go",
  ])("%j is words", (text) => expect(typedYesNo(text)).toBeNull());
});
