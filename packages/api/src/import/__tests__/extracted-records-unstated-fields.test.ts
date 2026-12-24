/**
 * Rule 8 of the drawn-out record contract (`extracted-records.ts`): a field
 * value is kept only when the note states it. Cases are from a review of a
 * vault import: a French "06/09/2023" read as 9 June, companies given an
 * industry their notes never say, made-up tags, an empty `content`.
 */
import { describe, it, expect } from "vitest";
import {
  reviewExtractedRecord,
  sourceText,
  statedDates,
  type KindShape,
} from "../extracted-records.js";

const QUESTION: KindShape = {
  slug: "question",
  fields: [
    { slug: "content", valueType: "string" },
    { slug: "askedAt", valueType: "date" },
    { slug: "priority", valueType: "string", options: ["low", "high"] },
  ],
};
const COMPANY: KindShape = {
  slug: "company",
  fields: [{ slug: "industry", valueType: "string" }],
};
const KINDS = new Map([QUESTION, COMPANY].map((k) => [k.slug, k]));

const review = (
  slug: string,
  body: string,
  properties: Record<string, unknown>,
  noteHeader?: string,
  noteTags?: string[]
) =>
  reviewExtractedRecord(
    { slug, title: "Cilkoa", description: "About it.", properties },
    sourceText(body),
    new Set(["question", "company", "note"]),
    {
      kinds: KINDS,
      linkedToPerson: true,
      ...(noteHeader ? { noteHeader } : {}),
      ...(noteTags ? { noteTags } : {}),
    }
  );

describe("a date is kept only when the note states it without doubt", () => {
  const ask = (body: string, askedAt: string, header?: string) =>
    review("question", body, { askedAt }, header);

  it("drops a date read from an ambiguous numeric one", () => {
    const v = ask("Date: 06/09/2023", "2023-06-09");
    expect(v.properties).not.toHaveProperty("askedAt");
    expect(v.inventedFields).toEqual(["askedAt"]);
    expect(ask("Date: 06/09/2023", "2023-09-06").properties).toEqual({});
  });

  it("keeps a numeric date with a day over 12, only as that day", () => {
    expect(ask("Date: 23/09/2023", "2023-09-23").properties).toEqual({
      askedAt: "2023-09-23",
    });
    expect(ask("Date: 23/09/2023", "2023-09-22").properties).toEqual({});
  });

  it("keeps an ISO date, a month in words, and a date of the frontmatter", () => {
    for (const body of [
      "Asked 2023-09-06.",
      "Posée le 6 septembre 2023.",
      "Asked on September 6th, 2023.",
    ])
      expect(ask(body, "2023-09-06").properties).toHaveProperty("askedAt");
    expect(
      ask("Why?", "2023-09-06", '{"date":"2023-09-06"}').properties
    ).toHaveProperty("askedAt");
  });

  it("a month with no day, or no year, states no date", () => {
    expect(statedDates("September 2023, then 6 septembre")).toEqual([]);
  });
});

describe("a pick is kept when the note says it, a tag when the note declares it", () => {
  const body = "Cilkoa makes cellulose packaging. High priority.";

  it("drops a guessed industry", () => {
    const v = review("company", body, { industry: "Manufacturing" });
    expect(v.properties).not.toHaveProperty("industry");
    expect(v.inventedFields).toEqual(["industry"]);
  });

  it("keeps a stated industry, anywhere in the note", () => {
    expect(
      review("company", body, { industry: "Packaging" }).properties
    ).toEqual({ industry: "Packaging" });
  });

  it("an option field follows the same rule", () => {
    expect(review("question", body, { priority: "high" }).properties).toEqual({
      priority: "high",
    });
    expect(review("question", body, { priority: "low" }).properties).toEqual(
      {}
    );
  });

  it("keeps only the note's own tags, in the note's spelling", () => {
    // "cellulose" is a word of the note, not a tag of it.
    const v = review(
      "company",
      body,
      { tags: ["2nd brain", "cellulose", "greentech"] },
      undefined,
      ["2nd_Brain", "Physic"]
    );
    expect(v.properties).toEqual({ tags: ["2nd_Brain"] });
    expect(v.inventedFields).toEqual(["tags"]);
  });

  it("drops an empty string", () => {
    const v = review("company", body, { industry: "" });
    expect(v.properties).not.toHaveProperty("industry");
    expect(v.inventedFields).toEqual(["industry"]);
  });
});
