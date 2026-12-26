/**
 * Round 29, field defects. Made-up notes with the shape of the reviewed ones:
 * a reworded `statement` beside a claim whatever the kind's field list says,
 * a decision whose stated reason sits in the paragraph before its passage
 * (blank-line separated, no closing full stop), and the reason wording of a
 * field left out because the record says it already.
 */
import { describe, it, expect } from "vitest";
import { importChangeWhy } from "@synap-core/types/imports";
import {
  reviewExtractedRecord,
  sourceText,
  statedReason,
  type KindShape,
} from "../extracted-records.js";

const KNOWLEDGE: KindShape = {
  slug: "knowledge",
  fields: [{ slug: "ek_claim", valueType: "string", required: true }],
};
const DECISION: KindShape = {
  slug: "decision",
  fields: [
    { slug: "summary", valueType: "string" },
    { slug: "rationale", valueType: "string" },
  ],
};
const SLUGS = new Set(["note", "knowledge", "decision"]);

describe("a statement beside a claim, declared or not", () => {
  const meeting = `Date: 01/02/2023

1. Fees
- Orders need to be settled, so a broker is needed
- Possible options: we pay, a prepaid token, a third party

2. Outlook
- Feeling good about it
`;
  const passage =
    "- Orders need to be settled, so a broker is needed\n- Possible options: we pay, a prepaid token, a third party";
  const properties = {
    ek_claim:
      "Orders must be settled, so a broker is needed. Options: we pay, a prepaid token, or a third party.",
    statement: "Orders need to be settled, so a broker is needed",
  };
  const review = (kinds?: Map<string, KindShape>) =>
    reviewExtractedRecord(
      {
        slug: "knowledge",
        title: "Orders need a broker to be settled",
        excerpt: passage,
        properties: { ...properties },
      },
      sourceText(meeting),
      SLUGS,
      kinds ? { kinds } : {}
    );

  it("is dropped when the pod's kinds did not reach the check", () => {
    const v = review();
    expect(Object.keys(v.properties)).toEqual(["ek_claim"]);
    expect(v.repeatedFields).toEqual(["statement"]);
  });

  it("is dropped when the kind declares it", () => {
    const declared: KindShape = {
      ...KNOWLEDGE,
      fields: [...KNOWLEDGE.fields, { slug: "statement" }],
    };
    const v = review(new Map([["knowledge", declared]]));
    expect(Object.keys(v.properties)).toEqual(["ek_claim"]);
    expect(v.repeatedFields).toEqual(["statement"]);
  });
});

describe("a decision keeps the reason its note states beside it", () => {
  const review = (note: string, passage: string, extra = {}) =>
    reviewExtractedRecord(
      {
        slug: "decision",
        title: "Seal files where the address is made",
        excerpt: passage,
        properties: { summary: "Seal the file at the address.", ...extra },
      },
      sourceText(note),
      SLUGS,
      { kinds: new Map([[DECISION.slug, DECISION]]) }
    );
  const PASSAGE = "Solution: change where sealing is made (ADDR)";

  it("takes the problem paragraph before it", () => {
    const note = `## Ideas

+ How to keep the code

The problem is that the sealing is on the file. If the file is shared, the code should also be shared

${PASSAGE}

If not shared, we can:

- let the user keep it
`;
    const v = review(note, PASSAGE);
    expect(v.properties.rationale).toBe(
      "The problem is that the sealing is on the file. If the file is shared, the code should also be shared"
    );
  });

  it("takes a French cue after it", () => {
    const note = `${PASSAGE}

Afin de partager le fichier, le code doit suivre. Les autres cas restent ouverts.
`;
    expect(review(note, PASSAGE).properties.rationale).toBe(
      "Afin de partager le fichier, le code doit suivre. Les autres cas restent ouverts."
    );
  });

  it("invents none when no sentence beside it states one", () => {
    const note = `## Ideas

How to keep the code

Some options are listed below

${PASSAGE}

If not shared, we can:
`;
    expect(review(note, PASSAGE).properties).not.toHaveProperty("rationale");
    expect(statedReason(PASSAGE, sourceText(note))).toBeUndefined();
  });

  it("never takes a time word or a noun as the reason", () => {
    const note = `The car is parked since the last meeting. It stays there

${PASSAGE}
`;
    expect(statedReason(PASSAGE, sourceText(note))).toBeUndefined();
  });

  it("never reads a heading as the reason", () => {
    const note = `## Because of the files

${PASSAGE}
`;
    expect(statedReason(PASSAGE, sourceText(note))).toBeUndefined();
  });

  it("replaces a reason of the model.s the note does not state", () => {
    const note = `The problem is that the sealing is on the file.

${PASSAGE}
`;
    const v = review(note, PASSAGE, { rationale: "ignored" });
    expect(v.properties.rationale).toBeDefined();
  });
});

describe("the wording of a field left out as already said", () => {
  it("says the record says it, not that the note does not", () => {
    const why = importChangeWhy("repeated-fields-dropped", {
      fields: ["statement"],
    });
    expect(why).toContain("already says it");
    expect(why).not.toContain("the note does not state it");
    expect(
      importChangeWhy("invented-fields-dropped", { fields: ["x"] })
    ).toContain("the note does not state it");
  });
});
