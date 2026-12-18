import { describe, it, expect, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  priorFactRows: [] as Array<{ id: string; sourceEntityId: string | null }>,
  savedFactId: "fact-new",
  /** The pod_settings row the pod-purpose door reads (R4). */
  podSettingsRows: [] as Array<{ id: string; settings: unknown }>,
}));

vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap-core/core")>()),
  createLogger: () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn() }),
}));

vi.mock("@synap/ai-embeddings", () => ({
  generateEmbedding: vi.fn(() => Promise.resolve(new Array(1536).fill(0))),
}));

vi.mock("@synap/database", async (importOriginal) => {
  // The pod-purpose door reads `pod_settings` through the same `db`; every
  // other select here is the fact dedup lookup.
  const { podSettings } = await import("@synap/database/schema");
  let table: unknown = null;
  const selectChain = {
    from: vi.fn((t: unknown) => {
      table = t;
      return selectChain;
    }),
    where: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockReturnThis(),
    limit: vi.fn(() =>
      Promise.resolve(
        table === podSettings ? state.podSettingsRows : state.priorFactRows
      )
    ),
  };
  return {
    ...(await importOriginal<typeof import("@synap/database")>()),
    db: { select: vi.fn(() => selectChain) },
    knowledgeFacts: {
      id: "id",
      userId: "user_id",
      fact: "fact",
      sourceEntityId: "source_entity_id",
      createdAt: "created_at",
    },
    knowledgeRepository: {
      saveFact: vi.fn(() => Promise.resolve({ id: state.savedFactId })),
    },
    and: vi.fn(),
    eq: vi.fn(),
    desc: vi.fn(),
    drizzleSql: vi.fn((strings: TemplateStringsArray) => ({
      sql: strings.join("?"),
    })),
  };
});

import { rememberFact, TEAM_POD_REVIEW_MESSAGE } from "./remember-fact.js";
import { invalidatePodPurposeCache } from "../pod-purpose/pod-purpose.js";
import { knowledgeRepository } from "@synap/database";

function makeCaller(createResult: {
  status: string;
  id?: string | null;
  proposalId?: string | null;
  reviewUrl?: string;
}) {
  const createEntity = vi.fn(() => Promise.resolve(createResult));
  return { caller: { entities: { createEntity } }, createEntity };
}

beforeEach(() => {
  state.priorFactRows = [];
  state.podSettingsRows = [];
  invalidatePodPurposeCache();
  state.savedFactId = "fact-new";
  vi.clearAllMocks();
});

describe("rememberFact — ack integrity", () => {
  it("applied: a fresh fact goes through the governed write (ackState=applied)", async () => {
    const { caller, createEntity } = makeCaller({
      status: "created",
      id: "e2",
    });
    const r = await rememberFact({ caller, userId: "u1", fact: "likes async" });
    expect(r.ackState).toBe("applied");
    expect(r.entityId).toBe("e2");
    expect(createEntity).toHaveBeenCalledTimes(1);
    expect(r.recallIndex.factId).toBe("fact-new");
  });

  it("proposed: a governed queue reports ackState=proposed", async () => {
    const { caller } = makeCaller({ status: "proposed", proposalId: "p1" });
    const r = await rememberFact({
      caller,
      userId: "u1",
      fact: "prefers dark mode",
    });
    expect(r.ackState).toBe("proposed");
    expect(r.status).toBe("proposed");
  });

  it("duplicate-ignored: a retry of the same fact returns the prior, no re-write", async () => {
    state.priorFactRows = [{ id: "fact-prior", sourceEntityId: "e-prior" }];
    const { caller, createEntity } = makeCaller({
      status: "created",
      id: "e2",
    });
    const r = await rememberFact({ caller, userId: "u1", fact: "likes async" });
    expect(r.ackState).toBe("duplicate-ignored");
    expect(r.entityId).toBe("e-prior");
    expect(r.recallIndex.factId).toBe("fact-prior");
    // No second governed write, no second recall row.
    expect(createEntity).not.toHaveBeenCalled();
  });

  it("user-stated retry of a MATERIALIZED fact is deduped (scenario B — the common double-write)", async () => {
    // A prior user-stated fact auto-approved → its recall row is sourceEntityId-linked.
    // user_observation carries no identity signal, so entity-layer dedup can't catch
    // this; the window guard MUST. A retry returns the prior, no second entity.
    state.priorFactRows = [{ id: "fact-prior", sourceEntityId: "e-prior" }];
    const { caller, createEntity } = makeCaller({
      status: "created",
      id: "e2",
    });
    const r = await rememberFact({
      caller,
      userId: "u1",
      fact: "prefers dark mode",
      userStated: true,
    });
    expect(r.ackState).toBe("duplicate-ignored");
    expect(r.entityId).toBe("e-prior");
    expect(createEntity).not.toHaveBeenCalled();
  });

  it("user-stated fact ESCALATES a still-pending AI-inferred row (scenario A — null prior does NOT suppress)", async () => {
    // A prior AI-INFERRED proposal of the same text has NO materialized entity yet
    // (sourceEntityId null). A user directly stating it must auto-approve — the null
    // prior must NOT be treated as a duplicate, or the escalation would be lost.
    state.priorFactRows = [{ id: "fact-pending", sourceEntityId: null }];
    const { caller, createEntity } = makeCaller({
      status: "created",
      id: "e-new",
    });
    const r = await rememberFact({
      caller,
      userId: "u1",
      fact: "prefers dark mode",
      userStated: true,
    });
    expect(r.ackState).toBe("applied");
    expect(r.entityId).toBe("e-new");
    // The auto-approve governed write DID run.
    expect(createEntity).toHaveBeenCalledTimes(1);
  });

  it("AI-inferred retry dedupes even against a still-pending prior (no second proposal)", async () => {
    // Two identical inferences in the window: the second must not queue a SECOND
    // proposal, even though the first has not materialized (sourceEntityId null).
    state.priorFactRows = [{ id: "fact-pending", sourceEntityId: null }];
    const { caller, createEntity } = makeCaller({
      status: "proposed",
      proposalId: "p1",
    });
    const r = await rememberFact({
      caller,
      userId: "u1",
      fact: "prefers dark mode",
    });
    expect(r.ackState).toBe("duplicate-ignored");
    expect(createEntity).not.toHaveBeenCalled();
  });

  it("race backstop (0216): a concurrent 23505 on the recall-index insert is recovered, not thrown", async () => {
    // Step-0 peek sees nothing — this IS the race (both callers peeked before
    // either committed). The recall-index insert then loses the DB-level
    // unique index to a concurrent winner.
    state.priorFactRows = [];
    const dup = Object.assign(new Error("duplicate key value"), {
      code: "23505",
    });
    vi.mocked(knowledgeRepository.saveFact).mockImplementationOnce(() => {
      // Simulate the concurrent winner's row already committed by the time
      // this call's post-conflict lookup runs.
      state.priorFactRows = [{ id: "fact-winner", sourceEntityId: "e-winner" }];
      return Promise.reject(dup);
    });
    const { caller, createEntity } = makeCaller({
      status: "created",
      id: "e2",
    });
    const r = await rememberFact({ caller, userId: "u1", fact: "likes async" });
    // This call's OWN governed write already landed — it is not a duplicate
    // of anything, so it still reports success for ITS entity.
    expect(createEntity).toHaveBeenCalledTimes(1);
    expect(r.ackState).toBe("applied");
    expect(r.entityId).toBe("e2");
    // Only the recall-index row is deduped onto the winner — no second
    // knowledge_facts row for the same (user, fact, bucket).
    expect(r.recallIndex.factId).toBe("fact-winner");
  });
});

describe("rememberFact on a team pod (R4: team-pod memory is reviewed)", () => {
  const teamPod = (kind: "team" | "personal") => {
    state.podSettingsRows = [
      {
        id: "ps1",
        settings: {
          purpose: {
            kind,
            subject: { name: "Sillage" },
            setBy: "u1",
            setAt: "2026-12-18T00:00:00.000Z",
            source: "admin",
          },
        },
      },
    ];
    invalidatePodPurposeCache();
  };

  it("a stated fact goes as an inference, and the reply says proposed with the link, never validated", async () => {
    teamPod("team");
    const { caller, createEntity } = makeCaller({
      status: "proposed",
      proposalId: "p1",
      reviewUrl: "https://pod.example/open/p1",
    });
    const r = await rememberFact({
      caller,
      userId: "u1",
      fact: "prefers async reviews",
      userStated: true,
    });
    // The write the policy judges carries no user-stated signal…
    const sent = (createEntity.mock.calls[0] as unknown[])[0] as {
      properties: Record<string, unknown>;
    };
    expect(sent.properties.uo_validated).toBe(false);
    // …and the reply tells the truth.
    expect(r).toMatchObject({
      status: "proposed",
      ackState: "proposed",
      validated: false,
      reviewUrl: "https://pod.example/open/p1",
      message: TEAM_POD_REVIEW_MESSAGE,
    });
  });

  it("control: on a personal pod a stated fact stays user-stated", async () => {
    teamPod("personal");
    const { caller, createEntity } = makeCaller({
      status: "created",
      id: "e1",
    });
    const r = await rememberFact({
      caller,
      userId: "u1",
      fact: "prefers async reviews",
      userStated: true,
    });
    const sent = (createEntity.mock.calls[0] as unknown[])[0] as {
      properties: Record<string, unknown>;
    };
    expect(sent.properties.uo_validated).toBe(true);
    expect(r.validated).toBe(true);
    expect(r.message).not.toBe(TEAM_POD_REVIEW_MESSAGE);
  });
});
