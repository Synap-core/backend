/**
 * Approve-time weak same-name choice. Drives the real helper and the real
 * entity/create executor (callers mocked). The live proposals.approve HTTP
 * hop into entities.create is not covered here — see weak-dedup-wire.test.ts
 * for the formatter seam.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { readFileSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { TRPCError } from "@trpc/server";

const h = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  get: vi.fn(),
  attachFacet: vi.fn(),
  updates: [] as unknown[],
}));

vi.mock("../../entities.js", () => ({
  mergeSystemData: (a: unknown, b: unknown) => ({
    ...(a as object),
    ...(b as object),
  }),
  entitiesRouter: {
    createCaller: () => ({
      create: h.create,
      update: h.update,
      get: h.get,
      attachFacet: h.attachFacet,
    }),
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    db: {
      // The proposal door's one statement (`WITH … UPDATE`).
      $with: () => ({ as: () => ({}) }),
      with() {
        return this;
      },
      update: () => ({
        set: (values: unknown) => ({
          where: async () => {
            h.updates.push(values);
          },
        }),
      }),
      insert: () => ({
        values: () => ({ onConflictDoNothing: async () => {} }),
      }),
      query: {
        workspaces: { findFirst: async () => null },
        entities: { findFirst: async () => null },
      },
    },
    ProfileResolutionService: class {
      async resolveProfile() {
        return null;
      }
    },
  };
});

import { buildWeakDedupCause } from "@synap/database";
import { proposalExecRegistry } from "../execution-registry.js";
import { registerEntityExecutors } from "../executors/entity.js";
import {
  applyIdentityResolution,
  identityResolutionInput,
  planIdentityFields,
  snapshotFromApiEntity,
  type IdentityEntitySnapshot,
} from "../executors/identity-resolution.js";
import { materializeCompositeGraph } from "../../../utils/materialize-composite.js";
import type { ProposalExecutorArgs } from "../execution-registry.js";

const EXISTING = "11111111-1111-4111-8111-111111111111";
const CANDIDATE = "22222222-2222-4222-8222-222222222222";
const CREATED = "33333333-3333-4333-8333-333333333333";

const here = path.dirname(fileURLToPath(import.meta.url));
const entitySrc = readFileSync(
  path.join(here, "../executors/entity.ts"),
  "utf8"
);
const helperSrc = readFileSync(
  path.join(here, "../executors/identity-resolution.ts"),
  "utf8"
);
const proposalsSrc = readFileSync(
  path.join(here, "../../proposals.ts"),
  "utf8"
);
const applySrc = readFileSync(path.join(here, "../apply-approval.ts"), "utf8");
const hubSrc = readFileSync(
  path.join(here, "../../hub-protocol/rest/proposals.ts"),
  "utf8"
);

const deps = {
  reportProposalOutcome: vi.fn(),
  emitProposalReviewed: vi.fn(),
  stampProjectMembership: vi.fn(async () => {}),
} as unknown as ProposalExecutorArgs["deps"];

function proposalData(data: Record<string, unknown>) {
  return { requestId: "r-1", data };
}

function run(
  data: Record<string, unknown>,
  input: ProposalExecutorArgs["input"] = { proposalId: "p-1" }
) {
  const exec = proposalExecRegistry.resolveExact("entity/create");
  if (!exec) throw new Error("entity/create executor is not registered");
  return exec.execute({
    proposal: {
      id: "p-1",
      targetType: "entity",
      targetId: "p-1",
      proposalType: "create",
      workspaceId: null,
      sessionId: null,
      projectId: null,
      agentUserId: null,
      sourceMessageId: null,
      data: proposalData(data),
    },
    payload: proposalData(data) as never,
    userId: "approver-1",
    input,
    ctx: {} as ProposalExecutorArgs["ctx"],
    deps,
  });
}

const baseData = {
  profileSlug: "note",
  title: "Ada",
  description: "from capture",
  content: "body",
  properties: { name: "Beatrice", city: "Paris" },
};

beforeAll(() => {
  registerEntityExecutors();
});

beforeEach(() => {
  h.create.mockReset();
  h.update.mockReset();
  h.get.mockReset();
  h.attachFacet.mockReset();
  h.updates.length = 0;
  h.create.mockResolvedValue({ id: CREATED });
  h.update.mockResolvedValue({});
  h.get.mockResolvedValue({
    entity: {
      id: EXISTING,
      title: "Ada",
      description: "kept desc",
      properties: { name: "Ada", city: null },
    },
  });
});

describe("identityResolution schema", () => {
  it("keeps existingEntityId optional and rejects a non-uuid", () => {
    expect(identityResolutionInput.parse({ verb: "separate" })).toEqual({
      verb: "separate",
    });
    expect(
      identityResolutionInput.parse({ verb: "fill_empty" }).existingEntityId
    ).toBeUndefined();
    expect(() =>
      identityResolutionInput.parse({
        verb: "keep_existing",
        existingEntityId: "not-a-uuid",
      })
    ).toThrow();
  });
});

describe("planIdentityFields", () => {
  const existing: IdentityEntitySnapshot = {
    id: EXISTING,
    title: "Ada",
    description: "kept desc",
    content: null,
    documentId: null,
    properties: { name: "Ada", city: null, note: "   " },
  };

  it("fill_empty fills an empty key and reports the conflicting non-empty key", () => {
    const plan = planIdentityFields("fill_empty", existing, {
      title: "Ada",
      description: "incoming desc",
      content: "body",
      properties: { name: "Beatrice", city: "Paris", note: "hello" },
    });
    expect(plan.filled).toEqual(
      expect.arrayContaining(["content", "city", "note"])
    );
    expect(plan.filled).not.toContain("name");
    expect(plan.filled).not.toContain("description");
    expect(plan.conflicts).toEqual([
      { key: "description", kept: "kept desc", incoming: "incoming desc" },
      { key: "name", kept: "Ada", incoming: "Beatrice" },
    ]);
    expect(plan.properties).toEqual({
      city: "Paris",
      note: "hello",
      content: "body",
    });
    expect(plan.title).toBeUndefined();
    expect(plan.description).toBeUndefined();
  });

  it("use_capture overwrites a non-empty property and does not blank an empty proposed field", () => {
    const plan = planIdentityFields("use_capture", existing, {
      title: "Bea",
      description: "   ",
      content: "",
      properties: { name: "Beatrice", city: "", note: "   " },
    });
    expect(plan.title).toBe("Bea");
    expect(plan.description).toBeUndefined();
    expect(plan.properties).toEqual({ name: "Beatrice" });
    expect(plan.filled).toEqual([]);
    expect(plan.conflicts).toEqual([]);
  });

  it("treats a linked document as non-empty content and does not clear documentId", () => {
    const withDoc: IdentityEntitySnapshot = {
      ...existing,
      documentId: "44444444-4444-4444-8444-444444444444",
    };
    const fill = planIdentityFields("fill_empty", withDoc, {
      content: "replacement",
    });
    expect(fill.properties?.content).toBeUndefined();
    expect(fill.conflicts).toEqual([
      {
        key: "content",
        kept: withDoc.documentId,
        incoming: "replacement",
      },
    ]);
    const overwrite = planIdentityFields("use_capture", withDoc, {
      content: "replacement",
    });
    expect(overwrite.properties).toEqual({ content: "replacement" });
    expect(overwrite).not.toHaveProperty("documentId");
  });
});

describe("applyIdentityResolution", () => {
  it("requires existingEntityId for every verb except separate", async () => {
    await expect(
      applyIdentityResolution({
        resolution: { verb: "fill_empty" },
        proposed: {},
        load: async () => null,
        update: async () => ({}),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("keep_existing does not update and does not leak a hidden id", async () => {
    const update = vi.fn();
    const kept = await applyIdentityResolution({
      resolution: { verb: "keep_existing", existingEntityId: EXISTING },
      proposed: { title: "ignored", properties: { name: "x" } },
      load: async () => ({
        id: EXISTING,
        title: "Ada",
        description: null,
        content: null,
        documentId: null,
        properties: {},
      }),
      update,
    });
    expect(update).not.toHaveBeenCalled();
    expect(kept).toEqual({
      keepBoth: false,
      receipt: { verb: "keep_existing", entityId: EXISTING },
    });

    const hidden = EXISTING;
    await expect(
      applyIdentityResolution({
        resolution: { verb: "keep_existing", existingEntityId: hidden },
        proposed: {},
        load: async () => {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `Entity not found: ${hidden}`,
          });
        },
        update,
      })
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "Entity not found",
    });
  });

  it("separate is the only keep-both and does not load", async () => {
    const load = vi.fn();
    const decision = await applyIdentityResolution({
      resolution: { verb: "separate", existingEntityId: EXISTING },
      proposed: { title: "Ada" },
      load,
      update: async () => ({}),
    });
    expect(decision).toEqual({ keepBoth: true });
    expect(load).not.toHaveBeenCalled();
  });
});

describe("entity/create executor", () => {
  it("throws the weak-dedup cause when no resolution is passed", async () => {
    h.create.mockRejectedValue(
      new TRPCError({
        code: "CONFLICT",
        message: "An entity named Ada already exists.",
        cause: buildWeakDedupCause([
          { id: CANDIDATE, title: "Ada", type: "note" },
        ]),
      })
    );
    await expect(run(baseData)).rejects.toMatchObject({
      code: "CONFLICT",
      cause: {
        code: "ENTITY_WEAK_DEDUP",
        candidates: [{ id: CANDIDATE, title: "Ada", type: "note" }],
      },
    });
    expect(h.create).toHaveBeenCalledTimes(1);
    // No verb chosen: the approval asks the reviewer (B2b), never keeps both.
    expect(h.create.mock.calls[0]?.[0].approvalDuplicate).toBe("ask_reviewer");
    expect(h.updates).toHaveLength(0);
  });

  it("separate calls create with approvalDuplicate keep_both", async () => {
    const result = await run(baseData, {
      proposalId: "p-1",
      identityResolution: { verb: "separate" },
    });
    expect(h.create).toHaveBeenCalledWith(
      expect.objectContaining({ approvalDuplicate: "keep_both", title: "Ada" })
    );
    expect(result.identity).toEqual({ verb: "separate", entityId: CREATED });
    expect(h.get).not.toHaveBeenCalled();
  });

  it("keep_existing does not call create", async () => {
    const result = await run(baseData, {
      proposalId: "p-1",
      identityResolution: {
        verb: "keep_existing",
        existingEntityId: EXISTING,
      },
    });
    expect(h.create).not.toHaveBeenCalled();
    expect(h.update).not.toHaveBeenCalled();
    expect(result.identity).toEqual({
      verb: "keep_existing",
      entityId: EXISTING,
    });
    const stamped = h.updates[0] as {
      data?: { materialized?: { entityIds?: string[] } };
    };
    expect(stamped.data?.materialized?.entityIds).toBeUndefined();
  });

  it("keep_existing hides an invisible entity id", async () => {
    h.get.mockRejectedValue(
      new TRPCError({
        code: "NOT_FOUND",
        message: `Entity not found: ${EXISTING}`,
      })
    );
    await expect(
      run(baseData, {
        proposalId: "p-1",
        identityResolution: {
          verb: "keep_existing",
          existingEntityId: EXISTING,
        },
      })
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "Entity not found",
    });
    expect(h.create).not.toHaveBeenCalled();
  });

  it("fill_empty uses the helper: fills an empty key and returns the conflict", async () => {
    const entity = {
      id: EXISTING,
      title: "Ada",
      description: "kept desc",
      properties: { name: "Ada", city: null, note: "   " },
    };
    h.get.mockResolvedValue({ entity });
    const proposed = {
      title: "Ada",
      description: "incoming desc",
      content: "body",
      properties: { name: "Beatrice", city: "Paris", note: "hello" },
    };
    const result = await run(
      { profileSlug: "note", ...proposed },
      {
        proposalId: "p-1",
        identityResolution: {
          verb: "fill_empty",
          existingEntityId: EXISTING,
        },
      }
    );
    const plan = planIdentityFields(
      "fill_empty",
      snapshotFromApiEntity(entity),
      proposed
    );
    expect(h.create).not.toHaveBeenCalled();
    expect(h.update).toHaveBeenCalledWith(
      expect.objectContaining({
        id: EXISTING,
        source: "system",
        properties: plan.properties,
      })
    );
    expect(h.update.mock.calls[0]?.[0].description).toBeUndefined();
    expect(result.identity).toEqual({
      verb: "fill_empty",
      entityId: EXISTING,
      filled: plan.filled,
      conflicts: plan.conflicts,
    });
    expect(result.identity?.conflicts).toEqual(
      expect.arrayContaining([
        { key: "name", kept: "Ada", incoming: "Beatrice" },
      ])
    );
  });

  it("use_capture overwrites a non-empty property and does not blank an empty field", async () => {
    h.get.mockResolvedValue({
      entity: {
        id: EXISTING,
        title: "Ada",
        description: "old",
        properties: { name: "Ada", keep: "yes" },
      },
    });
    const result = await run(
      {
        profileSlug: "note",
        title: "Bea",
        description: "   ",
        content: "",
        properties: { name: "Beatrice", keep: "" },
      },
      {
        proposalId: "p-1",
        identityResolution: {
          verb: "use_capture",
          existingEntityId: EXISTING,
        },
      }
    );
    expect(h.create).not.toHaveBeenCalled();
    expect(h.update).toHaveBeenCalledWith({
      id: EXISTING,
      source: "system",
      title: "Bea",
      properties: { name: "Beatrice" },
    });
    expect(result.identity).toEqual({
      verb: "use_capture",
      entityId: EXISTING,
    });
  });
});

describe("composite materialize uses the same helper per ref", () => {
  const relationCaller = { create: vi.fn(async () => null) };

  it("does not apply one resolution to every op, and names opRef on the unresolved weak gate", async () => {
    const creates: Array<Record<string, unknown>> = [];
    await expect(
      materializeCompositeGraph(
        [
          {
            op: "create_entity",
            ref: "a",
            profileSlug: "note",
            title: "A",
          },
          {
            op: "create_entity",
            ref: "b",
            profileSlug: "note",
            title: "B",
          },
        ],
        {
          create: async (input) => {
            creates.push(input);
            if (input.title === "B") {
              throw new TRPCError({
                code: "CONFLICT",
                message: "An entity named B already exists.",
                cause: buildWeakDedupCause([
                  { id: CANDIDATE, title: "B", type: "note" },
                ]),
              });
            }
            return { id: CREATED };
          },
        },
        relationCaller,
        undefined,
        {
          askReviewerOnDuplicate: true,
          identityResolutionByRef: { a: { verb: "separate" } },
        }
      )
    ).rejects.toMatchObject({
      code: "CONFLICT",
      cause: {
        code: "ENTITY_WEAK_DEDUP",
        opRef: "b",
        candidates: [expect.objectContaining({ id: CANDIDATE })],
      },
    });
    expect(creates).toHaveLength(2);
    expect(creates[0]?.approvalDuplicate).toBe("keep_both");
    expect(creates[1]?.approvalDuplicate).toBe("ask_reviewer");
  });

  it("fill_empty on one ref updates that row and leaves the other create untouched", async () => {
    const creates: Array<Record<string, unknown>> = [];
    const updates: unknown[] = [];
    const result = await materializeCompositeGraph(
      [
        {
          op: "create_entity",
          ref: "a",
          profileSlug: "note",
          title: "From capture",
          properties: { city: "Paris", name: "Beatrice" },
        },
        {
          op: "create_entity",
          ref: "b",
          profileSlug: "note",
          title: "B",
        },
      ],
      {
        create: async (input) => {
          creates.push(input);
          return { id: CREATED };
        },
        get: async () => ({
          entity: {
            id: EXISTING,
            title: "",
            description: null,
            properties: { name: "Ada" },
          },
        }),
        update: async (patch) => {
          updates.push(patch);
          return {};
        },
      },
      relationCaller,
      undefined,
      {
        askReviewerOnDuplicate: true,
        identityResolutionByRef: {
          a: { verb: "fill_empty", existingEntityId: EXISTING },
        },
      }
    );
    expect(creates).toHaveLength(1);
    expect(creates[0]?.title).toBe("B");
    expect(creates[0]?.approvalDuplicate).toBe("ask_reviewer");
    expect(updates).toEqual([
      expect.objectContaining({
        id: EXISTING,
        source: "system",
        title: "From capture",
        properties: { city: "Paris" },
      }),
    ]);
    expect(result.entities[0]?.identity).toMatchObject({
      verb: "fill_empty",
      entityId: EXISTING,
      ref: "a",
    });
    expect(result.entities[0]?.identity?.conflicts).toEqual([
      { key: "name", kept: "Ada", incoming: "Beatrice" },
    ]);
    expect(result.entities[0]?.linked).toBe(true);
    expect(result.entities[1]?.identity).toBeUndefined();
    expect(result.entities[1]?.entityId).toBe(CREATED);
  });

  it("honors entityRef so a filtered index is not guessed as the disposition key", async () => {
    const creates: Array<Record<string, unknown>> = [];
    await materializeCompositeGraph(
      [
        {
          op: "create_entity",
          profileSlug: "note",
          title: "Only",
        },
      ],
      {
        create: async (input) => {
          creates.push(input);
          return { id: CREATED };
        },
      },
      relationCaller,
      undefined,
      {
        askReviewerOnDuplicate: true,
        identityResolutionByRef: {
          $op1: { verb: "separate" },
        },
        entityRef: () => "$op1",
      }
    );
    expect(creates[0]?.approvalDuplicate).toBe("keep_both");
  });
});

describe("composite materialize: one answer for every twin (identityResolutionForTwins)", () => {
  const SECOND = "44444444-4444-4444-8444-444444444444";
  const relationCaller = {
    create: vi.fn(async (input: { sourceEntityId: string }) => ({
      id: `rel-${input.sourceEntityId}`,
    })),
  };
  beforeEach(() => {
    relationCaller.create.mockClear();
  });

  /** A create door whose same-name gate refuses "Ada" (the twins given). */
  function gateOn(twinIds: string[]) {
    const creates: Array<Record<string, unknown>> = [];
    return {
      creates,
      caller: {
        create: async (input: Record<string, unknown>) => {
          creates.push(input);
          if (
            input.title === "Ada" &&
            input.approvalDuplicate !== "keep_both"
          ) {
            throw new TRPCError({
              code: "CONFLICT",
              message: "An entity named Ada already exists.",
              cause: buildWeakDedupCause(
                twinIds.map((id) => ({ id, title: "Ada", type: "person" }))
              ),
            });
          }
          return { id: input.title === "Ada" ? CREATED : `new-${input.title}` };
        },
        get: async ({ id }: { id: string }) => ({
          entity: { id, title: "Ada", description: null, properties: {} },
        }),
        update: async () => ({}),
      },
    };
  }
  const ops = [
    {
      op: "create_entity" as const,
      ref: "ada",
      profileSlug: "person",
      title: "Ada",
    },
    {
      op: "create_entity" as const,
      ref: "acme",
      profileSlug: "company",
      title: "Acme",
    },
    {
      op: "create_relation" as const,
      sourceRef: "ada",
      targetRef: "acme",
      type: "works_at",
    },
  ];

  it("keep_existing links the one twin and the approval goes on", async () => {
    const gate = gateOn([CANDIDATE]);
    const result = await materializeCompositeGraph(
      ops,
      gate.caller,
      relationCaller,
      undefined,
      {
        askReviewerOnDuplicate: true,
        identityResolutionForTwins: "keep_existing",
      }
    );
    expect(result.entities[0]).toMatchObject({
      entityId: CANDIDATE,
      linked: true,
      identity: { verb: "keep_existing", entityId: CANDIDATE, ref: "ada" },
    });
    expect(result.created).toBe(1);
    expect(result.entities[1]?.entityId).toBe("new-Acme");
    expect(relationCaller.create).toHaveBeenCalledWith(
      expect.objectContaining({ sourceEntityId: CANDIDATE })
    );
    expect(result.entitiesSkipped).toBeUndefined();
  });

  it("keep_existing leaves out a record several existing ones share, and goes on", async () => {
    const gate = gateOn([CANDIDATE, SECOND]);
    const result = await materializeCompositeGraph(
      ops,
      gate.caller,
      relationCaller,
      undefined,
      {
        askReviewerOnDuplicate: true,
        identityResolutionForTwins: "keep_existing",
      }
    );
    expect(result.entitiesSkipped).toEqual([
      { ref: "ada", title: "Ada", existingIds: [CANDIDATE, SECOND] },
    ]);
    expect(result.entities.map((e) => e.entityId)).toEqual(["new-Acme"]);
    expect(result.relationsFailed).toHaveLength(1);
  });

  it("separate keeps both: the refused create is made again with keep_both", async () => {
    const gate = gateOn([CANDIDATE]);
    const result = await materializeCompositeGraph(
      ops,
      gate.caller,
      relationCaller,
      undefined,
      { askReviewerOnDuplicate: true, identityResolutionForTwins: "separate" }
    );
    expect(gate.creates.map((c) => [c.title, c.approvalDuplicate])).toEqual([
      ["Ada", "ask_reviewer"],
      ["Ada", "keep_both"],
      ["Acme", "ask_reviewer"],
    ]);
    expect(result.entities[0]).toMatchObject({
      entityId: CREATED,
      linked: false,
      identity: { verb: "separate", entityId: CREATED, ref: "ada" },
    });
  });

  it("without an answer the twin still refuses with its candidates", async () => {
    const gate = gateOn([CANDIDATE]);
    await expect(
      materializeCompositeGraph(ops, gate.caller, relationCaller, undefined, {
        askReviewerOnDuplicate: true,
      })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      cause: { code: "ENTITY_WEAK_DEDUP", opRef: "ada" },
    });
  });

  it("a per-ref choice wins over the answer for every twin", async () => {
    const gate = gateOn([CANDIDATE]);
    const result = await materializeCompositeGraph(
      ops,
      gate.caller,
      relationCaller,
      undefined,
      {
        askReviewerOnDuplicate: true,
        identityResolutionForTwins: "keep_existing",
        identityResolutionByRef: { ada: { verb: "separate" } },
      }
    );
    expect(result.entities[0]?.entityId).toBe(CREATED);
    expect(result.entities[0]?.identity?.verb).toBe("separate");
  });
});

// Finding 27dd4762 (proposal 59631338): an import of two files that share a
// title ("Writings/All/IA.md" and "Info/IA.md") stopped at the second one on a
// "twin" that was the first, made by the SAME approval a second earlier; the
// offered "use existing" then merged the two notes into one.
describe("composite materialize: a record this approval made is a sibling, never a twin", () => {
  const OUTSIDE = "55555555-5555-4555-8555-555555555555";
  const relationCaller = {
    create: vi.fn(async (input: { sourceEntityId: string }) => ({
      id: `rel-${input.sourceEntityId}`,
    })),
  };

  /**
   * A create door with the real gate's shape: an approval create
   * (`ask_reviewer`) whose title an existing record already has refuses with
   * those records (`pod`: records before the approval; then each it makes).
   */
  function podGate(pod: Array<{ id: string; title: string }> = []) {
    const records = [...pod];
    const creates: Array<Record<string, unknown>> = [];
    let n = 0;
    return {
      creates,
      caller: {
        create: async (input: Record<string, unknown>) => {
          creates.push(input);
          const twins = records.filter((r) => r.title === input.title);
          if (twins.length > 0 && input.approvalDuplicate === "ask_reviewer") {
            throw new TRPCError({
              code: "CONFLICT",
              message: `An entity named ${String(input.title)} already exists.`,
              cause: buildWeakDedupCause(
                twins.map((t) => ({ id: t.id, title: t.title, type: "note" }))
              ),
            });
          }
          n++;
          const id = `6666666${n}-6666-4666-8666-666666666666`;
          records.push({ id, title: String(input.title) });
          return { id };
        },
        get: async ({ id }: { id: string }) => ({
          entity: { id, title: "IA", description: null, properties: {} },
        }),
        update: async () => ({}),
      },
    };
  }
  const twoNotes = [
    {
      op: "create_entity" as const,
      ref: "writings-ia",
      profileSlug: "note",
      title: "IA",
      content: "Writings body",
    },
    {
      op: "create_entity" as const,
      ref: "info-ia",
      profileSlug: "note",
      title: "IA",
      content: "Info body",
    },
  ];

  it("a plain approve makes both same-titled notes", async () => {
    const gate = podGate();
    const result = await materializeCompositeGraph(
      twoNotes,
      gate.caller,
      relationCaller,
      undefined,
      { askReviewerOnDuplicate: true }
    );
    expect(result.created).toBe(2);
    expect(result.entities.map((e) => e.linked)).toEqual([false, false]);
    expect(new Set(result.entities.map((e) => e.entityId)).size).toBe(2);
    expect(gate.creates.at(-1)).toMatchObject({
      content: "Info body",
      approvalDuplicate: "keep_both",
    });
  });

  it("'use existing' never links a note to its sibling", async () => {
    const gate = podGate();
    const result = await materializeCompositeGraph(
      twoNotes,
      gate.caller,
      relationCaller,
      undefined,
      {
        askReviewerOnDuplicate: true,
        identityResolutionForTwins: "keep_existing",
      }
    );
    expect(result.created).toBe(2);
    expect(result.entities[1]).toMatchObject({ linked: false });
    expect(result.entities[1]?.identity).toBeUndefined();
  });

  it("a resumed approval counts the note its earlier attempt made as a sibling", async () => {
    const first = "77777777-7777-4777-8777-777777777777";
    const gate = podGate([{ id: first, title: "IA" }]);
    const result = await materializeCompositeGraph(
      twoNotes,
      gate.caller,
      relationCaller,
      undefined,
      {
        askReviewerOnDuplicate: true,
        idempotency: {
          namespace: "approval",
          provider: "test",
          lookup: async (_p, externalId) =>
            externalId === "approval:writings-ia" ? first : null,
          register: async () => {},
          ownsRetry: async (id) => id === first,
        },
      }
    );
    expect(result.entities[0]).toMatchObject({ entityId: first, linked: true });
    expect(result.entities[1]).toMatchObject({ linked: false });
    expect(result.entities[1]?.entityId).not.toBe(first);
  });

  it("a twin from before the approval still asks the reviewer", async () => {
    const gate = podGate([{ id: OUTSIDE, title: "IA" }]);
    await expect(
      materializeCompositeGraph(
        twoNotes,
        gate.caller,
        relationCaller,
        undefined,
        { askReviewerOnDuplicate: true }
      )
    ).rejects.toMatchObject({
      code: "CONFLICT",
      cause: { code: "ENTITY_WEAK_DEDUP", opRef: "writings-ia" },
    });
  });

  it("'use existing' still links the twin from before, never the sibling", async () => {
    const gate = podGate([{ id: OUTSIDE, title: "IA" }]);
    const result = await materializeCompositeGraph(
      twoNotes,
      gate.caller,
      relationCaller,
      undefined,
      {
        askReviewerOnDuplicate: true,
        identityResolutionForTwins: "keep_existing",
        // The first is kept apart, so the second's twins are the record
        // from before AND that sibling: only the one from before is a twin.
        identityResolutionByRef: { "writings-ia": { verb: "separate" } },
      }
    );
    expect(result.entities[0]).toMatchObject({ linked: false });
    expect(result.entities[1]).toMatchObject({
      entityId: OUTSIDE,
      linked: true,
    });
    expect(result.entitiesSkipped).toBeUndefined();
  });
});

describe("source seams", () => {
  const createSrc = entitySrc.slice(
    entitySrc.indexOf('key: "entity/create"'),
    entitySrc.indexOf("entity / renderer.set")
  );

  it("the entity/create executor calls the helper and does not inline a second union", () => {
    expect(createSrc).toContain("applyIdentityResolution(");
    expect(createSrc).not.toContain("buildPropertyUnion");
    expect(createSrc).not.toContain("winnerValue");
    expect(createSrc).not.toMatch(/mergeEntities\s*\(/);
    expect(createSrc).toContain(
      'approvalDuplicate: decision?.keepBoth ? "keep_both" : "ask_reviewer"'
    );
    expect(helperSrc).not.toMatch(/mergeEntities\s*\(/);
  });

  it("approve uses the shared schema, not a second verb object", () => {
    expect(proposalsSrc).toContain(
      "identityResolution: identityResolutionInput.optional()"
    );
    expect(proposalsSrc).toContain(
      "identityResolutionByRef: identityResolutionByRefInput.optional()"
    );
    expect(proposalsSrc).toContain(
      "resolutions: identityResolutionByRefInput.optional()"
    );
  });

  it("batchApprove forwards resolutions[id] as identityResolution", () => {
    const start = proposalsSrc.indexOf("batchApprove: protectedProcedure");
    const end = proposalsSrc.indexOf("batchReject: protectedProcedure", start);
    const item = proposalsSrc.indexOf("async function approveOneOfMany(");
    // The procedure and the per-item door it runs for each id.
    const block =
      proposalsSrc.slice(start, end) +
      proposalsSrc.slice(
        item,
        proposalsSrc.indexOf("export const proposalsRouter", item)
      );
    expect(block).toContain("resolution: input.resolutions?.[proposalId]");
    expect(block).toContain("const resolution = args.resolution");
    expect(block).toContain("identityResolution: resolution");
    expect(block).toContain("...weakDedupFailureFields(error)");
    expect(block).toContain(
      "resolutions: identityResolutionByRefInput.optional()"
    );
    expect(block).not.toContain("identityResolutionByRef:");
  });

  it("composite approve passes per-ref resolutions and does not copy one object onto every op", () => {
    // The approver's per-ref map goes through the one merge with what the
    // proposal proposed (`withProposedIdentityResolutions`, 3966bf49f).
    expect(applySrc).toMatch(
      /\.\.\.withProposedIdentityResolutions\([^;]*?input\.identityResolutionByRef\s*\)/
    );
    expect(applySrc).toContain("entityRefByIndex");
    expect(applySrc).not.toContain(
      "identityResolution: input.identityResolution"
    );
  });

  it("hub REST passes identityResolution after rejecting an agent key", () => {
    const start = hubSrc.indexOf('app.post("/proposals/:id/approve"');
    const end = hubSrc.indexOf('app.post("/proposals/:id/reject"', start);
    const block = hubSrc.slice(start, end);
    expect(block.indexOf('rejectAgentReviewer(c, "approve")')).toBeGreaterThan(
      -1
    );
    expect(block.indexOf('rejectAgentReviewer(c, "approve")')).toBeLessThan(
      block.indexOf("readJsonBody")
    );
    expect(block).toContain("identityResolutionInput.safeParse");
    expect(block).toContain("identityResolution");
    expect(block).toMatch(/caller\.approve\(\{[\s\S]*identityResolution/);
  });
});
