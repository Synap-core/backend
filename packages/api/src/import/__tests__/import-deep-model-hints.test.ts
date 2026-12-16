/**
 * What the structuring model is told about a vault note (finding 122ebfc3
 * and its links): the note is already kept as its own record (IS rule 11c,
 * so the model never proposes the note again), and the relation types a
 * write in the run's space accepts (so a link says what it is instead of
 * the generic `references`; before, the import sent none and the model saw
 * only the IS defaults).
 */
import { describe, it, expect } from "vitest";
import {
  deepStructureImportItems,
  type StructureCapableClient,
} from "../import-deep.js";
import type { ImportItem } from "../import-items.js";

const note = (title: string, body: string): ImportItem => ({
  title,
  path: [],
  metadata: {},
  body,
  links: [],
  labels: [],
});

function recordingClient(): {
  client: StructureCapableClient;
  hints: Array<Record<string, unknown>>;
} {
  const hints: Array<Record<string, unknown>> = [];
  return {
    hints,
    client: {
      async structure({ hints: h }) {
        hints.push((h ?? {}) as Record<string, unknown>);
        return { entities: [], relations: [] };
      },
    },
  };
}

const RELATION_TYPES = [
  { slug: "created_by", displayName: "Created by", description: "Authored by" },
  {
    slug: "part_of",
    displayName: "Part of",
    description: "Belongs to a whole",
  },
  { slug: "references", displayName: "References", description: "Cites" },
];

describe("deepStructureImportItems: what the model is told", () => {
  it("names the note as already kept (rule 11c)", async () => {
    const { client, hints } = recordingClient();
    await deepStructureImportItems(
      [note("La République Numérique", "Un essai sur le vote direct.")],
      client,
      { validSlugs: new Set(["note"]) },
      { logger: { warn: () => {} } }
    );
    expect(hints[0].sourceNote).toEqual({
      profileSlug: "note",
      title: "La République Numérique",
    });
  });

  it("does not, when the note itself is not kept (provenance off)", async () => {
    const { client, hints } = recordingClient();
    await deepStructureImportItems(
      [note("Plan", "Ship on Monday.")],
      client,
      { validSlugs: new Set(["note"]), includeProvenance: false },
      { logger: { warn: () => {} } }
    );
    expect(hints[0]).not.toHaveProperty("sourceNote");
  });

  it("offers the pod's relation types for the run's space", async () => {
    const { client, hints } = recordingClient();
    await deepStructureImportItems(
      [note("IA", "Un essai.")],
      client,
      {
        validSlugs: new Set(["note"]),
        availableRelationTypes: RELATION_TYPES,
      },
      { logger: { warn: () => {} } }
    );
    expect(hints[0].availableRelationTypes).toEqual(RELATION_TYPES);
  });
});
