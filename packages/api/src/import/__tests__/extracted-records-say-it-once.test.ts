/**
 * A drawn record says a thing once, and keeps a description its note states.
 * Made-up notes shaped like a reviewed import: a reworded `statement` sat
 * beside the claim, and short notes lost a description to its framing words.
 */
import { describe, it, expect } from "vitest";
import {
  reviewExtractedRecord,
  sourceText,
  type KindShape,
} from "../extracted-records.js";

const KNOWLEDGE: KindShape = {
  slug: "knowledge",
  fields: [{ slug: "ek_claim", valueType: "string", required: true }],
};
const COMPANY: KindShape = {
  slug: "company",
  fields: [{ slug: "description", valueType: "string" }],
};
const KINDS = new Map([KNOWLEDGE, COMPANY].map((k) => [k.slug, k]));

const review = (
  slug: string,
  title: string,
  passage: string,
  properties: Record<string, unknown>
) =>
  reviewExtractedRecord(
    { slug, title, excerpt: passage, properties },
    // The passage is one entry of a longer list of contacts.
    sourceText(
      `## Met at the fair\n\n### ${passage}\n\n### Someone else\nAsk about the booth next week.`
    ),
    new Set(["note", "knowledge", "company"]),
    { kinds: KINDS, linkedToPerson: true }
  );

describe("a statement beside a claim is not kept", () => {
  const body = "- the first key is never stored, it is made when needed";
  const ek_claim = "The first key is derived on demand and never stored.";
  const statement =
    "Key one is generated at storage or retrieval time and is not saved.";

  it("drops a reworded statement and says so", () => {
    const v = review("knowledge", "Keys are not stored", body, {
      ek_claim,
      statement,
    });
    expect(v.properties).toEqual({ ek_claim });
    expect(v.repeatedFields).toEqual(["statement"]);
    expect(v.inventedFields).toEqual([]);
  });

  it("keeps a statement when there is no claim", () => {
    const v = review("company", "Volta Greenlab", body, { statement });
    expect(v.properties).toEqual({ statement });
  });
});

describe("a description the note states, with words framing it", () => {
  it.each([
    [
      "Nordwave",
      "Nordwave\nGlass and metal sorting => endless reuse",
      "A company working on glass and metal sorting for their endless reuse.",
    ],
    [
      "Volta Greenlab",
      "Volta Greenlab\nhydrogen",
      "A company working on hydrogen.",
    ],
  ])("%s keeps it", (title, body, description) => {
    const v = review("company", title, body, { description });
    expect(v.properties).toEqual({ description });
    expect(v.inventedFields).toEqual([]);
  });

  it("has a body of its own, so the description is extra", () => {
    const v = review(
      "company",
      "Volta Greenlab",
      "Volta Greenlab\nhydrogen",
      {}
    );
    expect(v.content).toBe("Volta Greenlab\nhydrogen");
  });

  it.each([
    "A company working on hydrogen fuel cells for heavy trucks.",
    "A company working on solar panels.",
    "A software company.",
  ])("still drops what the note does not state: %s", (description) => {
    const v = review("company", "Volta Greenlab", "Volta Greenlab\nhydrogen", {
      description,
    });
    expect(v.properties).not.toHaveProperty("description");
    expect(v.inventedFields).toEqual(["description"]);
  });
});
