/**
 * A live pod's collections heal on its next update, with no manual step.
 *
 * Finding 2d40acc3: the founder's `agents` collection REQUIRED `workspaceId`
 * and `userId`, which a pod-wide agent lacks, so every agent was refused at
 * import. The code now declares them optional; the boot's
 * `initializeCollections` must bring the LIVE collection there (drop and
 * re-add the field optional, Typesense's way to alter one), and when that
 * alter fails, rebuild the collection and mark it for the catch-up reindex.
 *
 * Real CollectionService and schemas; Typesense and the miss mark are
 * stand-ins at their boundary.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  live: {} as Record<string, { fields: Array<Record<string, unknown>> }>,
  updates: [] as Array<{
    name: string;
    fields: Array<Record<string, unknown>>;
  }>,
  updateError: null as Error | null,
  deleted: [] as string[],
  created: [] as string[],
  marked: [] as string[],
}));

vi.mock("../client.js", () => ({
  getTypesenseAdminClient: () => ({
    collections: (name?: string) => ({
      retrieve: async () => {
        const live = name ? h.live[name] : undefined;
        if (!live)
          throw Object.assign(new Error("Not found"), { httpStatus: 404 });
        return live;
      },
      update: async (body: { fields: Array<Record<string, unknown>> }) => {
        if (h.updateError) throw h.updateError;
        h.updates.push({ name: name!, fields: body.fields });
      },
      delete: async () => {
        h.deleted.push(name!);
      },
      create: async (schema: { name: string }) => {
        h.created.push(schema.name);
      },
    }),
  }),
}));

vi.mock("./index-missed.js", () => ({
  markSearchIndexMissed: async (collection: string) => {
    h.marked.push(collection);
  },
}));

import { CollectionService, planFieldReconcile } from "./collection-service.js";
import { agentsCollectionSchema } from "../collections/agents.js";
import { entitiesCollectionSchema } from "../collections/entities.js";

/** The founder's live `agents` collection before the fix (old schema). */
const LIVE_AGENTS_BEFORE = {
  fields: [
    { name: "name", type: "string" },
    { name: "userId", type: "string", facet: true },
    { name: "workspaceId", type: "string", facet: true },
    { name: "createdAt", type: "int64" },
    { name: "updatedAt", type: "int64" },
    { name: "description", type: "string", optional: true },
    { name: "systemPrompt", type: "string", optional: true },
    { name: "isSystem", type: "bool", facet: true, optional: true },
    { name: "usageCount", type: "int32", optional: true },
    { name: "lastAccessedAt", type: "int64", optional: true },
  ],
};

/** Every other collection already matches its schema. */
function liveAsCode(): Record<
  string,
  { fields: Array<Record<string, unknown>> }
> {
  const out: Record<string, { fields: Array<Record<string, unknown>> }> = {};
  for (const s of new CollectionService().collectionSchemas()) {
    out[s.name] = {
      fields: (s.fields ?? []).filter((f) => f.name !== "id") as Array<
        Record<string, unknown>
      >,
    };
  }
  return out;
}

beforeEach(() => {
  h.live = liveAsCode();
  h.updates = [];
  h.updateError = null;
  h.deleted = [];
  h.created = [];
  h.marked = [];
});

describe("planFieldReconcile", () => {
  it("loosens the agents fields a pod-wide agent lacks and adds the new ones", () => {
    const plan = planFieldReconcile(agentsCollectionSchema, LIVE_AGENTS_BEFORE);
    expect(plan.loosened.sort()).toEqual(["userId", "workspaceId"]);
    expect(plan.added.sort()).toEqual(
      ["active", "ownerType", "ownerUserId", "slug"].sort()
    );
    // A loosened field is dropped and re-added optional in ONE update.
    const ws = plan.fields.filter((f) => f.name === "workspaceId");
    expect(ws).toEqual([
      { name: "workspaceId", drop: true },
      expect.objectContaining({ name: "workspaceId", optional: true }),
    ]);
    // Never a drop of a field the code no longer declares.
    expect(plan.fields.some((f) => f.name === "systemPrompt")).toBe(false);
  });

  it("an untitled entity: a live required title is loosened", () => {
    const live = {
      fields: (entitiesCollectionSchema.fields ?? [])
        .filter((f) => f.name !== "id")
        .map((f) => (f.name === "title" ? { ...f, optional: undefined } : f)),
    };
    expect(planFieldReconcile(entitiesCollectionSchema, live).loosened).toEqual(
      ["title"]
    );
  });

  it("a collection that matches its schema needs nothing", () => {
    const live = {
      fields: (agentsCollectionSchema.fields ?? []).filter(
        (f) => f.name !== "id"
      ),
    };
    expect(planFieldReconcile(agentsCollectionSchema, live).fields).toEqual([]);
  });
});

describe("initializeCollections on a live pod", () => {
  it("alters the founder's agents collection in place at boot", async () => {
    h.live.agents = LIVE_AGENTS_BEFORE;
    await new CollectionService().initializeCollections();
    expect(h.updates.map((u) => u.name)).toEqual(["agents"]);
    const fields = h.updates[0]!.fields;
    expect(fields).toContainEqual({ name: "workspaceId", drop: true });
    expect(fields).toContainEqual(
      expect.objectContaining({ name: "workspaceId", optional: true })
    );
    expect(h.deleted).toEqual([]);
  });

  it("when the alter fails, rebuilds the collection and marks it for the catch-up reindex", async () => {
    h.live.agents = LIVE_AGENTS_BEFORE;
    h.updateError = new Error("Request failed with HTTP code 400");
    await new CollectionService().initializeCollections();
    expect(h.deleted).toEqual(["agents"]);
    expect(h.created).toEqual(["agents"]);
    expect(h.marked).toEqual(["agents"]);
  });

  it("a failed alter that only ADDS fields does not rebuild (nothing is refused)", async () => {
    h.live.agents = {
      fields: (agentsCollectionSchema.fields ?? [])
        .filter((f) => f.name !== "id" && f.name !== "slug")
        .map((f) => ({ ...f })),
    };
    h.updateError = new Error("Request failed with HTTP code 503");
    await new CollectionService().initializeCollections();
    expect(h.deleted).toEqual([]);
    expect(h.marked).toEqual([]);
  });
});
