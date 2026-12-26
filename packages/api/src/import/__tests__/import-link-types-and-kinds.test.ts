/**
 * Round 25 of the import dogfood (document 244eda02): notes of someone's talk
 * were typed research, and the reason said in a decision's own sentence was
 * dropped. (A link made by name alone is in `vault-structure.test.ts`.)
 */
import { describe, it, expect } from "vitest";
import { reviewExtractedRecord, sourceText } from "../extracted-records.js";

const SLUGS = new Set(["note", "research", "knowledge", "decision"]);
const MULCH =
  "Straw mulch versus bark mulch: both keep the soil damp, the roots stay as cool under either one.";

describe("research needs the author's own investigation", () => {
  const review = (title: string, body: string) =>
    reviewExtractedRecord(
      {
        slug: "research",
        title: "Mulch and soil moisture",
        excerpt: MULCH,
      },
      sourceText(body),
      SLUGS,
      { sourceTitle: title }
    ).slug;
  const filler = `\n\n${"Another paragraph of the speaker on pruning and frost. ".repeat(40)}`;

  it("notes of a talk are knowledge", () => {
    expect(
      review("Notes from a talk", `#Research_theme\n\n${MULCH}${filler}`)
    ).toBe("knowledge");
  });

  it.each([
    ["what they did", "Mulch", "We compared both on two beds."],
    ["a part of an investigation", "Mulch", "## Findings"],
    ["its title", "Research on mulch", ""],
  ])("stays research when the note says %s", (_, title, line) => {
    expect(review(title, `${line}\n\n${MULCH}${filler}`)).toBe("research");
  });
});

describe("the reason in a decision's own sentence is kept", () => {
  const chosen = "nous avons opté pour un composteur fermé";
  const reason = "afin de ne pas attirer les rats près de la maison.";
  const note = `Le jardin doit rester propre. C'est pour cela que ${chosen} ${reason}\n\n${"Un autre paragraphe sur les semis. ".repeat(60)}`;

  it("as its body and as its rationale, in the note's words", () => {
    const verdict = reviewExtractedRecord(
      {
        slug: "decision",
        title: "Un composteur fermé au jardin",
        excerpt: chosen,
        properties: {
          rationale: "Rodents stay away from the home.",
        },
      },
      sourceText(note),
      SLUGS,
      { sourceTitle: "Garden rules" }
    );
    expect(verdict.content).toBe(`C'est pour cela que ${chosen} ${reason}`);
    expect(verdict.properties.rationale).toBe(reason);
    expect(verdict.inventedFields).toEqual([]);
  });

  it("gives no rationale where the sentence states none", () => {
    const verdict = reviewExtractedRecord(
      {
        slug: "decision",
        title: "Un composteur fermé au jardin",
        excerpt: chosen,
        properties: {
          rationale: "Rodents stay away from the home.",
        },
      },
      sourceText(`${chosen}.\n\nUn autre paragraphe.`),
      SLUGS
    );
    expect(verdict.properties).toEqual({});
    expect(verdict.inventedFields).toEqual(["rationale"]);
  });
});
