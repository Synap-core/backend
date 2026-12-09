/**
 * A choose that opts into `presentation: "recommendation"`: the parse takes
 * it, `chooseRecommendation` honours it only where it fits (exactly one
 * recommended option, opening no follow-up), and the card's answers carry
 * each option's caution so a host can mark a risky one.
 *
 * Each row rules a candidate rule out: a list with NO recommendation (the
 * parse allows it) must not lead with anything; a recommended option that
 * opens a follow-up cannot be a one-tap answer; an ask that does not opt in
 * keeps the list even with one recommended option.
 */
import { describe, expect, it } from "vitest";
import {
  AskSchema,
  ASK_COPY,
  askCardView,
  askCopy,
  chooseRecommendation,
  type Ask,
} from "./index.js";

const ask = (a: unknown): Ask => AskSchema.parse(a);

const OPTIONS = [
  {
    label: "Apply the safe change",
    value: "safe",
    recommended: true,
    description: "Nothing stored is touched",
  },
  {
    label: "Apply the bigger change",
    value: "bigger",
    caution: "Needs a sign-in",
  },
  { label: "Ask someone else", value: "other-person" },
];

describe("choose presentation: the contract", () => {
  it("parses `presentation: recommendation` and keeps it on the ask", () => {
    const parsed = ask({
      mode: "choose",
      presentation: "recommendation",
      options: OPTIONS,
    });
    expect(parsed.mode === "choose" && parsed.presentation).toBe(
      "recommendation"
    );
  });

  it("refuses a presentation it does not know", () => {
    expect(
      AskSchema.safeParse({
        mode: "choose",
        presentation: "carousel",
        options: OPTIONS,
      }).success
    ).toBe(false);
  });

  it("is optional: a choose without it parses as before", () => {
    const parsed = ask({ mode: "choose", options: OPTIONS });
    expect(parsed.mode === "choose" && parsed.presentation).toBeUndefined();
  });
});

describe("chooseRecommendation", () => {
  it("leads with the one recommended option and folds the rest, in order", () => {
    const view = chooseRecommendation(
      ask({ mode: "choose", presentation: "recommendation", options: OPTIONS })
    );
    expect(view?.lead).toMatchObject({
      value: "safe",
      label: "Apply the safe change",
      description: "Nothing stored is touched",
      recommended: true,
    });
    expect(view?.others.map((o) => o.value)).toEqual([
      "bigger",
      "other-person",
    ]);
    expect(view?.others[0]?.caution).toBe("Needs a sign-in");
  });

  it("keeps the list when the ask does not opt in", () => {
    expect(
      chooseRecommendation(ask({ mode: "choose", options: OPTIONS }))
    ).toBe(null);
  });

  it("keeps the list when no option is recommended", () => {
    expect(
      chooseRecommendation(
        ask({
          mode: "choose",
          presentation: "recommendation",
          options: OPTIONS.map(({ recommended: _r, ...o }) => o),
        })
      )
    ).toBe(null);
  });

  it("keeps the list when the recommended option opens a follow-up", () => {
    expect(
      chooseRecommendation(
        ask({
          mode: "choose",
          presentation: "recommendation",
          options: [
            {
              ...OPTIONS[0],
              followUp: {
                prompt: "Which one?",
                options: [{ label: "A" }, { label: "B" }],
              },
            },
            OPTIONS[1],
          ],
        })
      )
    ).toBe(null);
  });

  it("is null for any other mode", () => {
    expect(chooseRecommendation(ask({ mode: "confirm" }))).toBe(null);
    expect(chooseRecommendation(null)).toBe(null);
  });
});

describe("the card carries each option's caution", () => {
  it("a risky option's caution reaches the card's answer, trimmed", () => {
    const view = askCardView(
      {
        label: "Pick a change",
        owner: "human",
        ask: ask({
          mode: "choose",
          options: [
            OPTIONS[0],
            { label: "Apply the bigger change", caution: "  Needs a sign-in " },
          ],
        }),
      },
      { now: Date.parse("2026-12-07T12:00:00.000Z") }
    );
    expect(view.answers.map((a) => a.caution)).toEqual([
      undefined,
      "Needs a sign-in",
    ]);
  });
});

describe("the presentation's words", () => {
  it("counts the folded options, in English and French", () => {
    expect(askCopy("en").otherOptions(2)).toBe("Other options (2)");
    expect(askCopy("en").otherOptions(1)).toBe("Other option (1)");
    expect(askCopy("fr").otherOptions(2)).toBe("Autres options (2)");
    expect(askCopy("fr").notNow).toBe("Pas maintenant");
    expect(ASK_COPY.notNow).toBe("Not now");
  });
});
