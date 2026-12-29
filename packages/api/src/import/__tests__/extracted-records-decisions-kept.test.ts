/**
 * Rule 9, round 30: a passage that states a choice keeps the decision kind
 * (the round-29 import made both of its decisions knowledge), and a passage
 * that only opens a comparison of options is a question. Fixtures keep the
 * real notes' shape: a numbered outline with bullets and no blank line, a
 * "Solution:" line after a problem paragraph, a topic line over "+ PROS" and
 * "+ CONS" bullets separated by blank lines.
 */
import { describe, it, expect } from "vitest";
import {
  reviewExtractedRecord,
  sourceText,
  weighsOptions,
} from "../extracted-records.js";

const SLUGS = new Set(["note", "knowledge", "decision", "task", "question"]);

// Over ATOMIC_NOTE_MAX_CHARS: a shorter note folds its knowledge records.
const FILLER =
  "Filler about rooms, lamps and chairs, so the note is not atomic. ".repeat(
    10
  );

const OUTLINE = [
  "3. Good mood",
  "- Feeling good about the work",
  "4. Size of the work",
  "- The work is large",
  "- Need to find ways to cover the hard parts",
  "5. Keeping a public paper",
  "- Strategy of keeping a public paper for inner work",
  "",
  " 1. Fast machines",
  "- Talk about fast machines coming in some years",
  "",
  FILLER,
].join("\n");

const OUTLINE_WITH_REASON = [
  "5. Keeping a public paper",
  "- We keep it open because partners ask to read it before they join.",
  "- Strategy of keeping a public paper for inner work",
  "",
  " 1. Fast machines",
  "- Talk about fast machines coming in some years",
  "",
  FILLER,
].join("\n");

const SOLUTION = [
  "## Uploads",
  "",
  "The problem is that uploads stop on slow links. People lose their work.",
  "",
  "Solution: split each upload into small parts and resume the missing ones.",
  "",
  FILLER,
].join("\n");

const COMPARISON = [
  "The box decides who can open it",
  "",
  "+ Storage:",
  "",
  "1. Making vouchers:",
  "",
  "+ PROS",
  "",
  "- It can be sent and copied very easily + very clear",
  "",
  "- Simpler than the other kind for copies",
  "",
  "+ CONS",
  "",
  "- How to keep the key in it ?",
  "",
  "-",
  "",
  "+ FACT",
  "",
  "1. Table between people and files",
  "",
  "+ PROS",
  "",
  "-",
  "",
  "+ CONS",
  "",
  "- Not having the pros of vouchers",
  "",
  FILLER,
].join("\n");

const FRENCH = [
  "## Registre",
  "",
  "- Stratégie de garder un registre public pour le travail interne",
  "- La stratégie de croissance reste ouverte pour le moment",
  "",
  FILLER,
].join("\n");

const review = (
  note: string,
  excerpt: string,
  title: string,
  slugs: ReadonlySet<string> = SLUGS
) => {
  const v = reviewExtractedRecord(
    { slug: "decision", title, excerpt, properties: { ek_claim: title } },
    sourceText(note),
    slugs
  );
  expect(v.keep).toBe(true);
  expect(v.excerpt).toBeDefined();
  return v;
};

describe("rule 9: a stated choice stays a decision", () => {
  it("keeps a strategy of doing something under a numbered point", () => {
    const v = review(
      OUTLINE,
      "Strategy of keeping a public paper for inner work",
      "Keep a public paper for inner work"
    );
    expect(v.slug).toBe("decision");
  });

  it("takes the reason the note states beside a strategy kept so", () => {
    const v = review(
      OUTLINE_WITH_REASON,
      "Strategy of keeping a public paper for inner work",
      "Keep a public paper for inner work"
    );
    expect(v.slug).toBe("decision");
    expect(v.properties.rationale).toBe(
      "We keep it open because partners ask to read it before they join."
    );
  });

  it("keeps a Solution line, its reason the problem paragraph before it", () => {
    const v = review(
      SOLUTION,
      "Solution: split each upload into small parts and resume the missing ones.",
      "Split uploads into small parts"
    );
    expect(v.slug).toBe("decision");
    expect(v.properties.rationale).toBe(
      "The problem is that uploads stop on slow links. People lose their work."
    );
  });

  it("keeps a French strategy of doing something, not one named by a noun", () => {
    expect(
      review(
        FRENCH,
        "Stratégie de garder un registre public pour le travail interne",
        "Garder un registre public"
      ).slug
    ).toBe("decision");
    expect(
      review(
        FRENCH,
        "La stratégie de croissance reste ouverte pour le moment",
        "Stratégie de croissance"
      ).slug
    ).toBe("knowledge");
  });
});

describe("rule 9: a comparison of options is an open question", () => {
  it("makes a topic line over pros and cons a question", () => {
    const v = review(
      COMPARISON,
      "Making vouchers:",
      "Use vouchers for storage, with a table between people and files"
    );
    expect(v.slug).toBe("question");
  });

  it("is knowledge when the pod has no question kind", () => {
    const v = review(
      COMPARISON,
      "Making vouchers:",
      "Use vouchers for storage, with a table between people and files",
      new Set(["note", "knowledge", "decision"])
    );
    expect(v.slug).toBe("knowledge");
  });

  it("reads the pros label in the passage or on the note's next line", () => {
    const src = sourceText(COMPARISON);
    expect(weighsOptions("Making vouchers:", src)).toBe(true);
    expect(weighsOptions("Making vouchers:\n\n+ PROS", src)).toBe(true);
    expect(weighsOptions("The box decides who can open it", src)).toBe(false);
  });
});
