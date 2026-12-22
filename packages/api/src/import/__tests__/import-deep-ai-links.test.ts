/**
 * The links of a vault import are the ones it states (decision 7bb56f4d): each
 * record's `derived_from` its note, and the notes' own wikilinks. A link the
 * model draws between records is counted, never filed.
 */
import { describe, it, expect } from "vitest";
import {
  deepStructureImportItems,
  type StructureCapableClient,
} from "../import-deep.js";
import type { ImportItem } from "../import-items.js";

const note = (title: string, links: ImportItem["links"]): ImportItem => ({
  title,
  path: [],
  metadata: {},
  body: `Notes of ${title}.`,
  links,
  labels: [],
});

const task = (tempId: string, title: string) => ({
  tempId,
  profileSlug: "task",
  title,
  description: "Agreed at the kickoff, the founder owns it.",
  confidence: 1,
});

const client: StructureCapableClient = {
  async structure({ text }) {
    if (!text.includes("Launch")) return { entities: [], relations: [] };
    return {
      entities: [task("t1", "Hire a designer"), task("t2", "Rent an office")],
      relations: [
        { sourceTempId: "t1", targetTempId: "t2", relationType: "relates_to" },
        { sourceTempId: "t2", targetTempId: "t1", relationType: "part_of" },
      ],
    };
  },
};

describe("deepStructureImportItems: only stated links", () => {
  it("files derived_from and the wikilink, not the model's links", async () => {
    const { operations, stats } = await deepStructureImportItems(
      [
        note("Launch", [{ targetName: "Budget" }] as ImportItem["links"]),
        note("Budget", []),
      ],
      client,
      { validSlugs: new Set(["task", "note"]) },
      { logger: { warn: () => {} } }
    );
    const titles = new Map(
      operations.flatMap((o) =>
        o.op === "create_entity" ? [[o.ref, o.title] as const] : []
      )
    );
    const edges = operations.flatMap((o) =>
      o.op === "create_relation"
        ? [`${titles.get(o.sourceRef)} ${o.type} ${titles.get(o.targetRef)}`]
        : []
    );
    expect(edges.sort()).toEqual([
      "Hire a designer derived_from Launch",
      "Launch references Budget",
      "Rent an office derived_from Launch",
    ]);
    // One pair, however many links the model drew between it.
    expect(stats.aiLinksDropped).toBe(1);
  });
});
