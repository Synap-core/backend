/**
 * Round 25 of the import dogfood (document 244eda02): a question and its
 * solution had no link, notes of someone's talk were typed research, and the
 * reason said in a decision's own sentence was dropped. (The fourth finding,
 * a link made by name alone, is in `vault-structure.test.ts`.)
 */
import { describe, it, expect } from "vitest";
import {
  deepStructureImportItems,
  type StructureCapableClient,
} from "../import-deep.js";
import type { ImportItem } from "../import-items.js";
import { reviewExtractedRecord, sourceText } from "../extracted-records.js";

const QUESTION = [
  "+ How to water the seedlings",
  "",
  "The trouble is that the greenhouse dries out at noon. When nobody is there, the trays go dry too.",
].join("\n");
const SOLUTION = "Solution: change where the water tank sits (roof)";
const FAR =
  "For the autumn market we decided to wait until the new stall has been painted and has dried.";
const BODY = [
  "Problems:",
  "",
  QUESTION,
  "",
  SOLUTION,
  "",
  "The greenhouse holds the trays of every bed and the labels of each sowing of the season.",
  "Volunteers open the vents in the morning and close them again before the evening gets cold.",
  "Compost is turned every second week, and the leaves are kept apart from the kitchen scraps.",
  "A shelf near the door holds the tools, the twine, the gloves and the two watering cans.",
  "A board by the entrance lists who comes on which day and what each person looks after.",
  "",
  FAR,
].join("\n");

const client: StructureCapableClient = {
  async structure() {
    return {
      entities: [
        {
          tempId: "q",
          profileSlug: "question",
          title: "How to water the seedlings at noon?",
          excerpt: QUESTION,
          confidence: 1,
        },
        {
          tempId: "d",
          profileSlug: "decision",
          title: "Move the water tank to the roof",
          excerpt: SOLUTION,
          confidence: 1,
        },
        {
          tempId: "r",
          profileSlug: "decision",
          title: "Wait for the stall before the market",
          excerpt: FAR,
          confidence: 1,
        },
      ],
      relations: [
        { sourceTempId: "d", targetTempId: "q", relationType: "resolves" },
        { sourceTempId: "r", targetTempId: "q", relationType: "resolves" },
      ],
    };
  },
};

describe("a typed link the note bears out is filed", () => {
  it("keeps question and solution, not two records further apart", async () => {
    const item: ImportItem = {
      title: "Garden",
      path: [],
      metadata: {},
      body: BODY,
      links: [],
      labels: [],
    };
    const { operations, stats } = await deepStructureImportItems(
      [item],
      client,
      {
        validSlugs: new Set(["note", "question", "decision", "knowledge"]),
        availableRelationTypes: [{ slug: "resolves", displayName: "Resolves" }],
      },
      { logger: { warn: () => {} } }
    );
    const titles = new Map(
      operations.flatMap((o) =>
        o.op === "create_entity" ? [[o.ref, o.title] as const] : []
      )
    );
    expect([...titles.values()]).toHaveLength(4);
    const edges = operations.flatMap((o) =>
      o.op === "create_relation" && o.type !== "derived_from"
        ? [`${titles.get(o.sourceRef)} ${o.type} ${titles.get(o.targetRef)}`]
        : []
    );
    expect(edges).toEqual([
      "Move the water tank to the roof resolves How to water the seedlings at noon?",
    ]);
    expect(stats.aiLinksDropped).toBe(1);
  });
});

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
        title: "Use a closed composter",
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
        title: "Use a closed composter",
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
