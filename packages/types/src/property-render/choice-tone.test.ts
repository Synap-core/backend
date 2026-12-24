/**
 * A choice option's declared tone (founder decision 2a): the ONE door every
 * chip reads, and the refusal every write door uses.
 */
import { describe, expect, it } from "vitest";
import { UNIT_TONES } from "../units/state.js";
import {
  CHOICE_OPTION_TONES,
  choiceOptionTone,
  choiceOptionToneRefusal,
  isChoiceOptionTone,
} from "./choice-tone.js";

const constraints = {
  enum: ["design", "product", "ops"],
  enumOptions: [
    { key: "design", tone: "info" },
    { key: "product", tone: "success" },
    { key: "ops" },
  ],
};

describe("choiceOptionTone", () => {
  it("is the option's declared tone", () => {
    expect(choiceOptionTone(constraints, "design")).toBe("info");
    expect(choiceOptionTone(constraints, "product")).toBe("success");
  });

  it("is quiet (null) when nothing is declared: no option, no tone, no closed set", () => {
    expect(choiceOptionTone(constraints, "ops")).toBeNull();
    expect(choiceOptionTone(constraints, "unknown")).toBeNull();
    expect(choiceOptionTone({ enum: ["won"] }, "won")).toBeNull();
    expect(choiceOptionTone(undefined, "won")).toBeNull();
  });

  it("never guesses from the words: a 'won' or 'rejected' option with no tone stays quiet", () => {
    const deal = { enumOptions: [{ key: "won" }, { key: "rejected" }] };
    expect(choiceOptionTone(deal, "won")).toBeNull();
    expect(choiceOptionTone(deal, "rejected")).toBeNull();
  });

  it("ignores a declared word that is not a choice tone (an old row), and `ai`", () => {
    const old = {
      enumOptions: [
        { key: "a", tone: "purple" },
        { key: "b", tone: "ai" },
      ],
    };
    expect(choiceOptionTone(old, "a")).toBeNull();
    expect(choiceOptionTone(old, "b")).toBeNull();
  });
});

describe("the choice tones", () => {
  it("are every palette tone but ai, derived from the units table", () => {
    expect(CHOICE_OPTION_TONES).toEqual(UNIT_TONES.filter((t) => t !== "ai"));
    expect(CHOICE_OPTION_TONES.length).toBe(UNIT_TONES.length - 1);
    expect(isChoiceOptionTone("ai")).toBe(false);
    expect(isChoiceOptionTone("warning")).toBe(true);
  });
});

describe("choiceOptionToneRefusal", () => {
  it("accepts declared choice tones and options with no tone", () => {
    expect(choiceOptionToneRefusal(constraints)).toBeNull();
    expect(choiceOptionToneRefusal({ enum: ["x"] })).toBeNull();
    expect(choiceOptionToneRefusal(undefined)).toBeNull();
  });

  it("refuses a tone no surface can draw, naming the option and the allowed tones", () => {
    const why = choiceOptionToneRefusal({
      enumOptions: [
        { key: "vip", tone: "purple" },
        { key: "x", tone: "ai" },
      ],
    });
    expect(why).toMatch(/'vip' declares tone 'purple'/);
    expect(why).toMatch(/'x' declares tone 'ai'/);
    for (const tone of CHOICE_OPTION_TONES) expect(why).toContain(tone);
  });
});
