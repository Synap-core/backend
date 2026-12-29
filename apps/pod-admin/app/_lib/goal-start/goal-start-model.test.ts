import { describe, expect, it } from "vitest";
import {
  answersPayload,
  countLine,
  initialAnswers,
  missingAnswers,
} from "./goal-start-model";

const params = [
  { name: "n", label: "Subscribers", type: "number", required: true },
  { name: "days", type: "number", default: 30 },
  { name: "tone", type: "choice", options: ["warm", "blunt"] },
  { name: "loud", type: "boolean", default: true },
];

describe("goal start model", () => {
  it("prefills the template's defaults; a switch always answers", () => {
    expect(initialAnswers(params)).toEqual({
      n: "",
      days: "30",
      tone: "",
      loud: true,
    });
  });

  it("names the required answers still blank", () => {
    expect(
      missingAnswers(params, initialAnswers(params)).map((p) => p.name)
    ).toEqual(["n"]);
    expect(
      missingAnswers(params, { ...initialAnswers(params), n: "5" })
    ).toEqual([]);
  });

  it("sends numbers as numbers and leaves a blank out", () => {
    expect(
      answersPayload(params, { n: " 500 ", days: "30", tone: "", loud: false })
    ).toEqual({ n: 500, days: 30, loud: false });
  });

  it("writes answers into a check; an unanswered one reads as its question", () => {
    const form = initialAnswers(params);
    expect(countLine("{n} subscribers in {days} days", params, form)).toBe(
      "Subscribers subscribers in 30 days"
    );
    expect(
      countLine("{n} subscribers in {days} days", params, { ...form, n: "9" })
    ).toBe("9 subscribers in 30 days");
    expect(countLine("{unknown} stays", params, form)).toBe("{unknown} stays");
  });
});
