/**
 * The live read leaves NO content behind. Driven through the real
 * `executeCapability` door the way `connectors.liveRecords` calls it
 * (`liveRead` + `observability: "mirror"`): the run event holds the count and
 * size only, no recall fact is saved, no embedding is made, no proposal and no
 * record row is written; and the same call without `liveRead` is refused before
 * any of it. Asserts on the write doors themselves (reachability), not on a
 * shape handed to them.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TITLE = "A Private Playlist Title";

const emitted: any[] = [];
const saveFact = vi.fn(async () => undefined);
const generateEmbedding = vi.fn(async () => new Array(1536).fill(0.1));
const inserted: unknown[] = [];

const LIVE_SKILL = {
  id: "33333333-3333-4333-8333-333333333333",
  name: "acme_list_playlists",
  approved: true,
  userId: "user-1",
  kind: "declarative",
  providerSpec: { method: "GET" },
  liveSource: true,
};

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getWorkspaceMembership: async () => ({ role: "owner" }),
    knowledgeRepository: {
      saveFact: (...a: unknown[]) => saveFact(...(a as [])),
    },
    db: {
      select: () => ({
        from: () => ({
          where: () => ({
            orderBy: () => ({ limit: async () => [LIVE_SKILL] }),
          }),
        }),
      }),
      insert: () => {
        inserted.push("insert");
        throw new Error("a live read inserts nothing");
      },
      update: () => ({ set: () => ({ where: async () => undefined }) }),
    },
  };
});

vi.mock("@synap/ai-embeddings", () => ({
  generateEmbedding: (...a: unknown[]) => generateEmbedding(...(a as [])),
}));
vi.mock("./gate-capability-execution.js", () => ({
  gateCapabilityExecution: async () => ({ decision: "run" }),
  CAPABILITY_RUN_PROPOSAL: {
    targetType: "capability",
    proposalType: "capability.run",
  },
}));
vi.mock("../../utils/ai-feedback-events.js", () => ({
  emitAiDecision: async (opts: any) => {
    emitted.push(opts);
  },
}));
const provider = vi.fn(async () => ({
  items: [{ id: "p1", name: TITLE }],
}));
vi.mock("./execute-provider-verb.js", () => ({
  executeProviderVerb: (...a: unknown[]) => provider(...(a as [])),
}));

const { executeCapability } = await import("./execute-capability.js");

const BASE = {
  verbId: "acme_list_playlists",
  parameters: {},
  workspaceId: WS,
  userId: "user-1",
  observability: "mirror" as const,
};

describe("the live read leaves no content behind", () => {
  beforeEach(() => {
    emitted.length = 0;
    inserted.length = 0;
    vi.clearAllMocks();
  });

  it("runs, and no event, fact, embedding or row holds the title", async () => {
    const out = await executeCapability({ ...BASE, liveRead: true });
    expect(out.kind).toBe("run");
    expect(provider).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(emitted)).not.toContain(TITLE);
    expect(
      emitted.filter((e) => e.data?.kind === "capability_run")
    ).toHaveLength(1);
    expect(saveFact).not.toHaveBeenCalled();
    expect(generateEmbedding).not.toHaveBeenCalled();
    expect(inserted).toEqual([]);
  });

  it("without liveRead the same call is refused before the provider, any event or any fact", async () => {
    const out = await executeCapability(BASE);
    expect(out).toMatchObject({ kind: "error", errorClass: "permission" });
    expect(provider).not.toHaveBeenCalled();
    expect(emitted).toEqual([]);
    expect(saveFact).not.toHaveBeenCalled();
    expect(generateEmbedding).not.toHaveBeenCalled();
  });

  it("an agent calling it by name is refused too", async () => {
    const out = await executeCapability({
      ...BASE,
      observability: "full",
      agentUserId: "agent-1",
    });
    expect(out).toMatchObject({ kind: "error" });
    expect(provider).not.toHaveBeenCalled();
    expect(saveFact).not.toHaveBeenCalled();
  });
});
