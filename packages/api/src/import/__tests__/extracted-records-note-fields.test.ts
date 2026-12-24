/**
 * A record's fields are what its note says (`extracted-records.ts`, rule 8).
 * Cases are from a vault import: copies of the record's own keys filed as
 * fields, reasons the note never gives, a Knowledge field left on a record
 * made a note, and a tag starting with a digit lost.
 */
import { describe, it, expect } from "vitest";
import {
  reviewExtractedRecord,
  sourceText,
  type KindShape,
} from "../extracted-records.js";
import { extractInlineTags } from "../import-adapters.js";

const KNOWLEDGE: KindShape = {
  slug: "knowledge",
  fields: [
    {
      slug: "knowledgeForm",
      valueType: "string",
      options: ["fact", "caution", "convention"],
    },
    { slug: "ek_claim", valueType: "string" },
    { slug: "ek_why", valueType: "string" },
  ],
};
// A pod's note can declare a loose field of the same name (round 24).
const NOTE: KindShape = {
  slug: "note",
  fields: [{ slug: "knowledgeform", valueType: "string" }],
};
const KINDS = new Map([KNOWLEDGE, NOTE].map((k) => [k.slug, k]));
const SLUGS = new Set(["knowledge", "note"]);

const body =
  "Fermions: matter. The standard model lists particles. We split the key so no server holds it.";

const review = (
  properties: Record<string, unknown>,
  kinds: ReadonlyMap<string, KindShape> = KINDS
) =>
  reviewExtractedRecord(
    { slug: "knowledge", title: "Twelve fermions", properties },
    sourceText(body),
    SLUGS,
    { kinds, noteHeader: "The standard model" }
  );

describe("the record's own keys are not fields", () => {
  it("strips them without counting them as invented", () => {
    const v = review({
      title: "Twelve fermions",
      projectId: "40c8eae1-9612-4ea1-906a-e9dcdd32f099",
      workspaceId: "w",
      profileSlug: "knowledge",
      id: "x",
      ek_claim: "Matter is made of fermions",
    });
    expect(v.properties).toEqual({ ek_claim: "Matter is made of fermions" });
    expect(v.inventedFields).toEqual([]);
  });

  it("takes a body filed as `content` as the record's body", () => {
    const v = review({ content: "Twelve of them, in three generations." });
    expect(v.content).toBe("Twelve of them, in three generations.");
    expect(v.properties).not.toHaveProperty("content");
  });
});

describe("an explanation is kept only when the note states it", () => {
  it("drops a reason made from the subject's words", () => {
    const why = "Basic structure of the Standard Model of particle physics.";
    const v = review({ ek_claim: "Fermions are matter", ek_why: why });
    expect(v.properties).not.toHaveProperty("ek_why");
    expect(v.inventedFields).toEqual(["ek_why"]);
  });

  it("keeps a reason the note gives, and leaves the claim alone", () => {
    const properties = {
      ek_claim: "An invented paraphrase of something else entirely",
      ek_why: "So that no server holds the key.",
    };
    expect(review(properties).properties).toEqual(properties);
  });
});

describe("a description beside a body", () => {
  const description = "A reference video saved for later viewing.";
  // A claim of its own, so the record stays a Knowledge.
  const ek_claim = "Matter is made of fermions";

  it("is dropped when the note does not state it", () => {
    const v = review({ content: "Twelve of them.", ek_claim, description });
    expect(v.properties).not.toHaveProperty("description");
    expect(v.inventedFields).toEqual(["description"]);
  });

  it("is dropped the same when a retype lifts it off the fields", () => {
    // No claim: the record becomes a note, which declares no `description`.
    const v = review({ content: "Twelve of them.", description });
    expect(v.retypedFrom).toBe("knowledge");
    expect(v.description).toBeUndefined();
    expect(v.inventedFields).toEqual(["description"]);
  });

  it("stays when it is all the record says", () => {
    expect(review({ ek_claim, description }).properties).toEqual({
      ek_claim,
      description,
    });
  });
});

describe("a corrected kind keeps none of the old kind's choices", () => {
  it("drops knowledgeForm from a record made a note", () => {
    const made: KindShape = {
      ...KNOWLEDGE,
      // Made of lists it does not fill: the record becomes a note.
      description: "A sheet with stages and gates",
      fields: [
        ...KNOWLEDGE.fields,
        { slug: "stages", valueType: "array" },
        { slug: "gates", valueType: "array" },
      ],
    };
    const v = review(
      { knowledgeForm: "fact" },
      new Map([
        [made.slug, made],
        [NOTE.slug, NOTE],
      ])
    );
    expect(v.retypedFrom).toBe("knowledge");
    expect(v.properties).not.toHaveProperty("knowledgeForm");
  });
});

describe("inline tags", () => {
  it("reads a tag that starts with a digit or holds an accent, not a number", () => {
    expect(
      extractInlineTags("#2nd_Brain #Physic #Pensée issue #1\n# Heading")
    ).toEqual(["2nd_Brain", "Physic", "Pensée"]);
  });
});
