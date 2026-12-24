/**
 * A POD-WIDE record is a valid search document in every collection.
 *
 * Finding 2d40acc3: on 3 Dec 2026 the founder's pod imported 0 of 36 agents
 * ("Field `workspaceId` has been declared in the schema, but is not found in
 * the document."): agents have no space, and the collection REQUIRED one. An
 * untitled entity was refused the same way (`title` required, the column
 * nullable). Typesense refuses such a document per line, without throwing.
 *
 * So: for EVERY collection the IndexingService registers (the set is derived
 * from the service, never listed here), the REAL indexer builds a document
 * from a pod-wide row (no space, every nullable column NULL) and that
 * document must satisfy the REAL schema the CollectionService creates, under
 * Typesense's rules: a non-optional field must be present and non-null, and
 * a present field must have its declared type.
 *
 * Not covered: Typesense's own checks beyond presence and type (a facet on
 * a huge string, an embedding field); a row shape this file does not model
 * (the fixture rows mirror the columns the IndexingService reads, and a new
 * registered collection fails here until it has one).
 */
import { describe, expect, it } from "vitest";
import { IndexingService } from "../services/indexing-service.js";
import { CollectionService } from "../services/collection-service.js";
import type { CollectionCreateSchema } from "../types/index.js";
import type { BaseIndexer } from "../indexers/base-indexer.js";

const AT = new Date("2026-12-03T15:17:00.000Z");

/** One pod-wide row per collection, as the IndexingService reads it. */
const POD_WIDE_ROWS: Record<string, Record<string, unknown>> = {
  entities: {
    id: "e-1",
    title: null,
    content: null,
    preview: null,
    userId: "u-1",
    workspaceId: null,
    homeWorkspaceId: null,
    projectId: null,
    type: "person",
    tags: null,
    status: null,
    properties: null,
    facetSlugs: null,
    facetWorkspaceIds: [],
    createdAt: AT,
    updatedAt: AT,
  },
  documents: {
    id: "d-1",
    title: "Brief",
    content: null,
    userId: "u-1",
    workspaceId: null,
    type: "markdown",
    projectId: null,
    metadata: null,
    createdAt: AT,
    updatedAt: AT,
  },
  views: {
    id: "v-1",
    name: "All people",
    description: null,
    userId: "u-1",
    workspaceId: null,
    type: "table",
    projectId: null,
    createdAt: AT,
    updatedAt: AT,
  },
  channels: {
    id: "c-1",
    title: null,
    userId: "u-1",
    workspaceId: null,
    createdAt: AT,
    updatedAt: AT,
  },
  // A built-in agent: no space ever, and no user of its own.
  agents: {
    id: "a-1",
    name: "Orchestrator",
    slug: null,
    description: null,
    ownerType: "system",
    userId: null,
    active: null,
    createdAt: AT,
    updatedAt: AT,
    actorUserType: null,
    actorCreatedByUserId: null,
  },
  messages: {
    id: "m-1",
    channelId: "c-1",
    workspaceId: null,
    userId: "u-1",
    content: "hello",
    role: null,
    timestamp: AT,
    editedAt: null,
  },
};

/** Typesense's answer for a document the schema refuses, or null. */
function schemaRefusal(
  doc: Record<string, unknown>,
  schema: CollectionCreateSchema
): string | null {
  for (const field of schema.fields ?? []) {
    if (field.name === ".*") continue;
    const value = doc[field.name];
    if (value === undefined || value === null) {
      if (field.optional === true) continue;
      return `Field \`${field.name}\` has been declared in the schema, but is not found in the document.`;
    }
    const ok = (() => {
      switch (field.type) {
        case "string":
          return typeof value === "string";
        case "string[]":
          return (
            Array.isArray(value) && value.every((v) => typeof v === "string")
          );
        case "int32":
        case "int64":
          return typeof value === "number" && Number.isInteger(value);
        case "float":
          return typeof value === "number";
        case "bool":
          return typeof value === "boolean";
        default:
          return true;
      }
    })();
    if (!ok) return `Field \`${field.name}\` must be a ${field.type}.`;
  }
  return null;
}

const indexing = new IndexingService();
const registered = indexing.indexedCollections();
const indexers = (
  indexing as unknown as { indexers: Record<string, BaseIndexer> }
).indexers;
const schemas = new CollectionService().collectionSchemas();

describe("every registered collection accepts a pod-wide record", () => {
  it("the set is derived and not empty (agents among it)", () => {
    expect(registered.length).toBeGreaterThanOrEqual(6);
    expect(registered).toContain("agents");
    expect(registered).toContain("entities");
  });

  it("the check sees a refusal: a required field a document lacks", () => {
    expect(
      schemaRefusal(
        { id: "x" },
        {
          name: "t",
          fields: [
            { name: "id", type: "string" },
            { name: "workspaceId", type: "string" },
          ],
        }
      )
    ).toBe(
      "Field `workspaceId` has been declared in the schema, but is not found in the document."
    );
  });

  for (const collection of registered) {
    it(`${collection}: the real builder's document satisfies the real schema`, async () => {
      const row = POD_WIDE_ROWS[collection];
      expect(row, `no pod-wide fixture row for ${collection}`).toBeDefined();
      const schema = schemas.find((s) => s.name === collection);
      expect(schema, `no schema created for ${collection}`).toBeDefined();
      const doc = (await indexers[collection]!.toSearchDocument(row)) as Record<
        string,
        unknown
      >;
      expect(schemaRefusal(doc, schema!)).toBeNull();
    });
  }

  it("an agent is never given an invented space: the pod-wide marker only", async () => {
    const doc = (await indexers.agents!.toSearchDocument(
      POD_WIDE_ROWS.agents
    )) as Record<string, unknown>;
    expect(doc.workspaceId).toBe("__pod_wide__");
    expect(doc.ownerType).toBe("system");
  });
});
