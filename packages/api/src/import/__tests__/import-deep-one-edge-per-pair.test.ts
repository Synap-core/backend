/**
 * One edge per pair (round 23: nine pairs of a vault import carried both the
 * record's `derived_from` its note and a second link the model drew).
 */
import { describe, it, expect } from "vitest";
import {
  deepStructureImportItems,
  type StructureCapableClient,
} from "../import-deep.js";
import type { ImportItem } from "../import-items.js";

const note: ImportItem = {
  title: "Launch notes",
  path: [],
  metadata: {},
  body: "We hire a designer. We rent an office.",
  links: [],
  labels: [],
};

const task = (tempId: string, title: string) => ({
  tempId,
  profileSlug: "task",
  title,
  description: "Agreed at the kickoff, the founder owns it.",
  confidence: 1,
});

const client: StructureCapableClient = {
  async structure() {
    return {
      entities: [
        task("t1", "Hire a designer"),
        task("t2", "Rent an office"),
        // Restates the note: not made, so its links land on the note.
        { ...task("t3", "Launch notes"), profileSlug: "note" },
      ],
      relations: [
        { sourceTempId: "t1", targetTempId: "t2", relationType: "relates_to" },
        { sourceTempId: "t2", targetTempId: "t1", relationType: "depends_on" },
        { sourceTempId: "t1", targetTempId: "t3", relationType: "references" },
        { sourceTempId: "t2", targetTempId: "t3", relationType: "relates_to" },
      ],
    };
  },
};

describe("deepStructureImportItems: one edge per pair", () => {
  it("keeps the record's derived_from, else the model's first link", async () => {
    const { operations } = await deepStructureImportItems(
      [note],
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
      "Hire a designer derived_from Launch notes",
      "Hire a designer relates_to Rent an office",
      "Rent an office derived_from Launch notes",
    ]);
  });
});
