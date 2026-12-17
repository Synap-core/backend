/**
 * The deep (AI) import path applies the drawn-out record contract
 * (`extracted-records.ts`), sends the vault guidance's lead line, reads
 * frontmatter aliases, and names each record's own source file. Dogfood
 * audit 9b1fb0bb (15 Dec 2026).
 */
import { describe, it, expect, vi } from "vitest";
import {
  deepStructureImportItems,
  type StructureCapableClient,
} from "../import-deep.js";
import type { ImportItem } from "../import-items.js";

const deps = { logger: { warn: () => {} } };

const item = (over: Partial<ImportItem> & { title: string }): ImportItem => ({
  path: [],
  metadata: {},
  body: "body text",
  links: [],
  labels: [],
  ...over,
});

type Answer = Awaited<ReturnType<StructureCapableClient["structure"]>>;

/** A client answering per note, by a marker its text carries. */
const clientBy = (
  answers: Record<string, NonNullable<Answer>>
): StructureCapableClient & { structure: ReturnType<typeof vi.fn> } =>
  ({
    structure: vi.fn(async ({ text }: { text: string }) => {
      for (const [marker, answer] of Object.entries(answers)) {
        if (text.includes(marker)) return answer;
      }
      return { entities: [], relations: [] };
    }),
  }) as never;

const creates = (ops: Array<{ op: string }>) =>
  ops.filter((o) => o.op === "create_entity") as Array<{
    op: "create_entity";
    ref: string;
    title: string;
    profileSlug: string;
    content?: string;
  }>;

const SLUGS = new Set([
  "note",
  "person",
  "bookmark",
  "website",
  "item",
  "task",
]);

describe("the vault guidance reaches the model", () => {
  it("the context's first line is the lead, then the note's frontmatter", async () => {
    const client = clientBy({});
    await deepStructureImportItems(
      [
        item({
          title: "Cours",
          body: "Le contenu du cours.",
          sourceFile: "Eco/Cours.md",
          metadata: { tags: ["eco"] },
        }),
      ],
      client,
      { validSlugs: SLUGS, contextLead: "Markdown note from a vault" },
      deps
    );
    const context = client.structure.mock.calls[0]![0].context as string;
    expect(context.split("\n")[0]).toBe(
      "Markdown note from a vault: Eco/Cours.md"
    );
    // What the intelligence service matches its markdown guidance on.
    expect(/^(Markdown|Notes and documents)/i.test(context)).toBe(true);
    expect(context).toContain("Frontmatter");
  });
});

describe("a record drawn out of a note meets the contract", () => {
  const body = [
    "# Physique",
    "## The strong force",
    "- Holds the nucleus together, stronger than electromagnetism.",
    "- Carried by gluons between quarks.",
  ].join("\n");

  it("a note copying a section is not made; its links land on the source note, never on itself", async () => {
    const res = await deepStructureImportItems(
      [item({ title: "Physique", body, sourceFile: "Physique.md" })],
      clientBy({
        Physique: {
          entities: [
            {
              tempId: "copy",
              profileSlug: "note",
              title: "The strong force",
              content:
                "- Holds the nucleus together, stronger than electromagnetism.\n- Carried by gluons between quarks.",
              confidence: 1,
            },
            {
              tempId: "who",
              profileSlug: "person",
              title: "Murray Gell-Mann",
              confidence: 1,
            },
          ],
          relations: [
            {
              sourceTempId: "who",
              targetTempId: "copy",
              relationType: "mentions",
            },
          ],
        },
      }),
      { validSlugs: SLUGS },
      deps
    );
    const made = creates(res.operations);
    expect(made.map((o) => o.title).sort()).toEqual([
      "Murray Gell-Mann",
      "Physique",
    ]);
    expect(res.stats.extractedDropped["section-copy"]).toBe(1);
    const rels = res.operations.filter(
      (o) => o.op === "create_relation"
    ) as Array<{
      sourceRef: string;
      targetRef: string;
      type: string;
    }>;
    // The person's link to the dropped copy now points at the source note.
    expect(rels).toContainEqual(
      expect.objectContaining({
        sourceRef: "e0",
        targetRef: "src0",
        type: "mentions",
      })
    );
    expect(rels.some((r) => r.sourceRef === r.targetRef)).toBe(false);
  });

  it("one link spread over website, item and bookmark in two notes is ONE bookmark", async () => {
    const res = await deepStructureImportItems(
      [
        item({ title: "Watch A", body: "MARK_A videos", sourceFile: "A.md" }),
        item({ title: "Watch B", body: "MARK_B videos", sourceFile: "B.md" }),
      ],
      clientBy({
        MARK_A: {
          entities: [
            {
              tempId: "v",
              profileSlug: "website",
              title: "Europe's climate in 2050",
              properties: {
                url: "https://www.youtube.com/watch?v=n9Ej5E47TNI",
              },
              confidence: 1,
            },
          ],
          relations: [],
        },
        MARK_B: {
          entities: [
            {
              tempId: "v",
              profileSlug: "item",
              title: "Climate 2050 (video)",
              properties: { url: "https://youtu.be/n9Ej5E47TNI?t=130" },
              confidence: 1,
            },
          ],
          relations: [],
        },
      }),
      { validSlugs: SLUGS },
      deps
    );
    const links = creates(res.operations).filter(
      (o) => !o.ref.startsWith("src")
    );
    expect(links).toHaveLength(1);
    expect(links[0]!.profileSlug).toBe("bookmark");
    expect(res.stats.kindCorrected).toEqual({
      "website>bookmark": 1,
      "item>bookmark": 1,
    });
    // One record, derived from both notes it was drawn out of.
    const refs = res.operations.filter(
      (o) =>
        o.op === "create_relation" &&
        (o as { type: string }).type === "derived_from" &&
        (o as { sourceRef: string }).sourceRef === links[0]!.ref
    );
    expect(refs).toHaveLength(2);
  });

  it("each record names the file of the note it was drawn from (the first one)", async () => {
    const res = await deepStructureImportItems(
      [
        item({ title: "One", body: "MARK_1", sourceFile: "one.md" }),
        item({ title: "Two", body: "MARK_2", sourceFile: "two.md" }),
      ],
      clientBy({
        MARK_1: {
          entities: [
            {
              tempId: "p",
              profileSlug: "person",
              title: "Ada Lovelace",
              confidence: 1,
            },
          ],
          relations: [],
        },
        MARK_2: {
          entities: [
            {
              tempId: "p",
              profileSlug: "person",
              title: "Ada Lovelace",
              confidence: 1,
            },
            {
              tempId: "t",
              profileSlug: "task",
              title: "Read the notes on the engine",
              confidence: 1,
            },
          ],
          relations: [],
        },
      }),
      { validSlugs: SLUGS },
      deps
    );
    const byTitle = new Map(
      creates(res.operations).map((o) => [o.title, o.ref])
    );
    expect(res.recordSourceFileByRef.get(byTitle.get("Ada Lovelace")!)).toBe(
      "one.md"
    );
    expect(
      res.recordSourceFileByRef.get(
        byTitle.get("Read the notes on the engine")!
      )
    ).toBe("two.md");
  });
});

describe("frontmatter aliases", () => {
  it("a record drawn out under an alias is the note's subject, and [[alias]] links to the note", async () => {
    const res = await deepStructureImportItems(
      [
        item({
          title: "Marie Dupont",
          body: "MARK_M about her",
          sourceFile: "People/Marie Dupont.md",
          metadata: { aliases: ["Marie"] },
        }),
        item({
          title: "Meeting",
          body: "MARK_X with [[Marie]]",
          sourceFile: "Meeting.md",
          links: [{ targetName: "Marie" }],
        }),
      ],
      clientBy({
        MARK_M: {
          entities: [
            {
              tempId: "p",
              profileSlug: "person",
              title: "Marie Dupont",
              confidence: 1,
            },
          ],
          relations: [],
        },
        MARK_X: {
          entities: [
            {
              tempId: "p",
              profileSlug: "person",
              title: "Marie",
              confidence: 1,
            },
          ],
          relations: [],
        },
      }),
      { validSlugs: SLUGS },
      deps
    );
    const people = creates(res.operations).filter(
      (o) => o.profileSlug === "person"
    );
    expect(people.map((o) => o.title)).toEqual(["Marie Dupont"]);
    expect(res.stats.duplicatesMerged).toBe(1);
    expect(res.operations).toContainEqual(
      expect.objectContaining({
        op: "create_relation",
        sourceRef: "src1",
        targetRef: "src0",
      })
    );
    expect(res.stats.wikilinkLinksResolved).toBe(1);
  });
});
