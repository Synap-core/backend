/**
 * A new proposal OWES `proposal.created.completed` in its insert's transaction,
 * through the REAL one door (`insertPendingProposal`, @synap/database) and the
 * REAL fact door it is injected with (`PROPOSAL_FACT_DOOR`, @synap/events), on
 * PGlite with every @synap/database table:
 *
 *   - a filing writes the row AND exactly one owed fact, delivery "full";
 *   - a rollback (the caller's, or a failed owe) leaves neither;
 *   - a dedup hit owes nothing;
 *   - approving a pod-wide proposal owes `proposal.approved.completed`.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

// The insert door reaches the database through its own module (`client-pg`),
// not the package entry: both are the PGlite instance.
vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const pg = await h.init();
  return { ...actual, db: pg, getDb: async () => pg };
});

import {
  db,
  eq,
  insertPendingProposal,
  registerProposalFactDoor,
  transitionProposal,
} from "@synap/database";
import { proposals } from "@synap/database/schema";
import { PROPOSAL_FACT_DOOR } from "@synap/events";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";

const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

/** Owed rows of a proposal. */
const owed = (proposalId: string) =>
  q<{
    type: string;
    user_id: string;
    workspace_id: string | null;
    dedupe_key: string | null;
    payload: Record<string, unknown>;
  }>(
    `select type, user_id, workspace_id, dedupe_key, payload
       from event_outbox where subject_key = $1 order by type`,
    [`proposal:${proposalId}`]
  );

const count = async (table: "proposals" | "event_outbox") =>
  (await q<{ n: number }>(`select count(*)::int as n from ${table}`))[0]!.n;

const filing = (extra: Record<string, unknown> = {}) => ({
  workspaceId: null,
  targetType: "entity",
  targetId: randomUUID(),
  proposalType: "update",
  data: { title: "Rename" },
  createdBy: USER,
  subjectUserId: USER,
  ...extra,
});

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
}, 120_000);

describe("a new proposal owes proposal.created with its insert", () => {
  it("writes the row and ONE owed fact, delivery full, keyed on the proposal", async () => {
    const { proposal } = await insertPendingProposal(filing());
    const facts = await owed(proposal.id);
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({
      type: "proposal.created.completed",
      user_id: USER,
      workspace_id: null,
      dedupe_key: `proposal.created:${proposal.id}`,
      payload: {
        subjectType: "proposal",
        subjectId: proposal.id,
        action: "created",
        delivery: "full",
        data: {
          proposalStatus: "created",
          targetType: "entity",
          changeType: "update",
        },
      },
    });
  });

  it("the caller's rollback takes the row AND the fact", async () => {
    const before = [await count("proposals"), await count("event_outbox")];
    await expect(
      db.transaction(async (tx) => {
        await insertPendingProposal(filing(), tx);
        throw new Error("rolled back");
      })
    ).rejects.toThrow("rolled back");
    expect([await count("proposals"), await count("event_outbox")]).toEqual(
      before
    );
  });

  it("a failed owe files nothing", async () => {
    const before = await count("proposals");
    registerProposalFactDoor({
      owe: async () => {
        throw new Error("owe failed (test)");
      },
    });
    try {
      await expect(insertPendingProposal(filing())).rejects.toThrow(
        "owe failed"
      );
    } finally {
      registerProposalFactDoor(PROPOSAL_FACT_DOOR);
    }
    expect(await count("proposals")).toBe(before);
  });

  it("a dedup hit owes nothing", async () => {
    const input = filing({ agentUserId: AGENT, createdBy: AGENT });
    const first = await insertPendingProposal(input);
    const again = await insertPendingProposal(input);
    expect(again.deduped).toBe(true);
    expect(again.proposal.id).toBe(first.proposal.id);
    expect(await owed(first.proposal.id)).toHaveLength(1);
  });

  it("approving a pod-wide proposal owes proposal.approved.completed", async () => {
    const { proposal } = await insertPendingProposal(filing());
    await transitionProposal(db, {
      to: "approved",
      set: { reviewedBy: USER },
      where: eq(proposals.id, proposal.id),
    });
    expect((await owed(proposal.id)).map((f) => f.type)).toEqual([
      "proposal.approved.completed",
      "proposal.created.completed",
    ]);
  });
});
