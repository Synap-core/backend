/**
 * THE LINK WRITE DOOR (plan "Links keep their history" W2 L2; decision
 * 0180ee35), through the REAL `insertLinks` / `releaseLinks` / `deleteLinks`
 * on one PGlite with the real `links` and `event_outbox` tables. Only the log
 * writer (`auditLog`) and the owed dispatch are captured.
 *
 * Each case rules a wrong door out:
 *   - a create then a release give the row's state AND its owed fact, and a
 *     transaction that rolls back leaves NEITHER (a door that owes on the pod
 *     db instead of the caller's transaction, or after commit, leaves an
 *     event for a link that never existed: the negative control);
 *   - the after-commit logs each fact under its OWED id (so the delivery
 *     adopts that row) with the proposal, then dispatches the owed rows; a
 *     rolled-back write runs no after-commit;
 *   - a release is a compare-and-set on `active`: a second one records
 *     nothing and owes nothing;
 *   - a released pair is linked again as a NEW row, the old one kept;
 *   - a delete needs a reason from `LINK_DELETE_REASONS`, a release any
 *     reason in words; a voided link owes `link.void`;
 *   - a delete by edge, where or ids keeps the RELEASED history rows (an
 *     undo of a `uses` link leaves the released `advances` rows alone); only
 *     purge, merge and uninstall take them;
 *   - a release's transition is delivered once committed, right after the
 *     release's own fact, never left to the minute sweeper.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    logged: [] as Array<Record<string, unknown>>,
    dispatched: [] as unknown[],
    /** Transition ids delivered by the after-commit (`dispatchLifecycleTransition`). */
    transitions: [] as string[],
    /** The order of the two deliveries: `fact` (owed facts) and `transition`. */
    order: [] as string[],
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
  };
  return state;
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, db: await h.init(), getDb: async () => h.init() };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // The owed delivery: recorded, not run (its suite: events owed-events.test.ts).
  dispatchOwed: async (owed: unknown) => {
    h.dispatched.push(owed);
    h.order.push("fact");
    return 0;
  },
  // The transition delivery: recorded, not run (its suite: events
  // lifecycle-transition.test.ts).
  dispatchLifecycleTransition: async (transitionId: string) => {
    h.transitions.push(transitionId);
    h.order.push("transition");
    return true;
  },
}));
vi.mock("../../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: async (o: Record<string, unknown>) => {
    h.logged.push(o);
    return null;
  },
}));

import type { PgTable } from "drizzle-orm/pg-core";
import {
  db,
  eventOutbox,
  LINK_STATES,
  lifecycleTransitionOutbox,
  links,
  projectTracks,
  proposals,
} from "@synap/database";
import { OperationalEventTypes, TRANSITION_EVENT_TYPES } from "@synap/events";
import {
  LINK_STATE_VALUES,
  LINK_STATUS_DECLARATION,
} from "@synap-core/types/units";
import {
  commitLinkWrite,
  deleteLinks,
  insertLinks,
  releaseLinks,
  type LinkActor,
  type LinkDeleteReason,
} from "../links-service.js";
import { removeProjectPillarEdges } from "../../../utils/project-workspace.js";
import { pgliteTableDdl } from "../../../__tests__/pglite-ddl.js";

const USER = "user-door";
const AGENT = "agent-door";
const PROPOSAL = randomUUID();
const actor: LinkActor = { userId: USER, proposalId: PROPOSAL };
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.init();
  for (const t of [
    links,
    eventOutbox,
    projectTracks,
    proposals,
    lifecycleTransitionOutbox,
  ])
    await h.client!.exec(pgliteTableDdl(t as unknown as PgTable));
  // The partial unique edge the door is built for (the contract step of
  // 0495, its own migration, held until 0495 ships in a release): the DDL
  // helper emits no index.
  await h.client!.exec(
    `create unique index idx_links_unique_edge on links (from_type, from_id, to_type, to_id, link_type) where state = 'active'`
  );
}, 120_000);

beforeEach(() => {
  h.logged.length = 0;
  h.dispatched.length = 0;
  h.transitions.length = 0;
  h.order.length = 0;
});

function edge(from = randomUUID(), to = randomUUID()) {
  return {
    workspaceId: null,
    fromType: "session" as const,
    fromId: from,
    toType: "session" as const,
    toId: to,
    linkType: "blocked_by" as const,
  };
}
const owedFor = async (linkId: string) =>
  (
    await q<{ id: string; type: string; payload: Record<string, unknown> }>(
      `select id, type, payload from event_outbox where subject_key = $1 order by seq, created_at`,
      [`link:${linkId}`]
    )
  ).rows;
const rowOf = async (linkId: string) =>
  (
    await q<{
      state: string;
      released_by: string | null;
      release_reason: string | null;
      released_at: Date | null;
    }>(
      `select state, released_by, release_reason, released_at from links where id = $1`,
      [linkId]
    )
  ).rows[0];

describe("the link write door", () => {
  it("create then release: the state and the owed fact, each in its transaction", async () => {
    const created = await commitLinkWrite((tx) =>
      insertLinks(tx, [edge()], actor)
    );
    const id = created.rows[0]!.id;
    expect(await rowOf(id)).toMatchObject({ state: "active" });
    expect((await owedFor(id)).map((r) => r.type)).toEqual([
      "link.create.completed",
    ]);

    const released = await commitLinkWrite((tx) =>
      releaseLinks(
        tx,
        { ids: [id] },
        { actor: { ...actor, agentUserId: AGENT }, reason: "Re-planned" }
      )
    );
    expect(released.rows.map((r) => r.id)).toEqual([id]);
    expect(await rowOf(id)).toMatchObject({
      state: "released",
      released_by: AGENT,
      release_reason: "Re-planned",
    });
    expect((await rowOf(id))!.released_at).not.toBeNull();
    const owed = await owedFor(id);
    expect(owed.map((r) => r.type)).toEqual([
      "link.create.completed",
      "link.release.completed",
    ]);
    expect(owed[1]!.payload).toMatchObject({
      subjectType: "link",
      subjectId: id,
      action: "release",
      agentUserId: AGENT,
      delivery: "full",
      data: {
        linkType: "blocked_by",
        reason: "Re-planned",
        releasedBy: AGENT,
      },
    });
  });

  it("the fact is owed by the commit itself: no after-commit is needed for it to be in the outbox", async () => {
    // A crash between the commit and the after-commit must not lose the
    // fact: the sweeper delivers what the transaction owed.
    const e = edge();
    const w = await db.transaction((tx) => insertLinks(tx, [e], actor));
    const id = w.rows[0]!.id;
    expect((await owedFor(id)).map((r) => r.type)).toEqual([
      "link.create.completed",
    ]);
    expect(w.owed.map((o) => o.id)).toEqual(
      (await owedFor(id)).map((r) => r.id)
    );
    expect(h.logged).toEqual([]);
    expect(h.dispatched).toEqual([]);
  });

  it("a transaction that rolls back leaves neither the link nor its event, and runs no after-commit", async () => {
    const e = edge();
    await expect(
      db.transaction(async (tx) => {
        const w = await insertLinks(tx, [e], actor);
        expect(w.rows).toHaveLength(1);
        throw new Error("rolled back");
      })
    ).rejects.toThrow("rolled back");
    const left = await q<{ id: string }>(
      `select id from links where from_id = $1`,
      [e.fromId]
    );
    expect(left.rows).toEqual([]);
    const owedRows = await q<{ id: string }>(
      `select id from event_outbox where payload->'data'->>'fromId' = $1`,
      [e.fromId]
    );
    expect(owedRows.rows).toEqual([]);
    expect(h.logged).toEqual([]);
    expect(h.dispatched).toEqual([]);
  });

  it("after commit: each fact logged under its owed id, with the proposal, then dispatched", async () => {
    const w = await commitLinkWrite((tx) =>
      insertLinks(tx, [edge(), edge()], actor)
    );
    expect(w.rows).toHaveLength(2);
    expect(w.owed).toHaveLength(2);
    expect(h.logged).toEqual(
      w.rows.map((row, i) =>
        expect.objectContaining({
          subjectType: "link",
          action: "create",
          subjectId: row.id,
          userId: USER,
          proposalId: PROPOSAL,
          phase: "completed",
          id: w.owed[i]!.id,
          timestamp: w.owed[i]!.at,
        })
      )
    );
    expect(h.dispatched).toEqual([w.owed]);
  });

  // Negative control: drop `origin` from the owe, and an approved import of 200
  // links sends 200 webhooks.
  it("a link an approved connection-sync import makes is a bulk mirror's (`sync`); another is not", async () => {
    const sync = randomUUID();
    await q(
      `insert into proposals (id, proposal_type, data) values ($1, 'import.graph', $2::jsonb)`,
      [sync, JSON.stringify({ connectionSync: { connectionId: "conn-1" } })]
    );
    const originOf = async (proposalId: string) => {
      const w = await commitLinkWrite((tx) =>
        insertLinks(tx, [edge()], { userId: USER, proposalId })
      );
      const [owed] = await owedFor(w.rows[0]!.id);
      return owed!.payload.origin;
    };
    expect(await originOf(sync)).toBe("sync");
    expect(await originOf(PROPOSAL)).toBeUndefined();
  });

  it("release is a compare-and-set: a second release records nothing and owes nothing", async () => {
    const id = (await commitLinkWrite((tx) => insertLinks(tx, [edge()], actor)))
      .rows[0]!.id;
    const first = await commitLinkWrite((tx) =>
      releaseLinks(tx, { ids: [id] }, { actor, reason: "first" })
    );
    const second = await commitLinkWrite((tx) =>
      releaseLinks(tx, { ids: [id] }, { actor, reason: "second" })
    );
    expect(first.rows).toHaveLength(1);
    expect(second.rows).toEqual([]);
    expect(second.owed).toEqual([]);
    expect(await rowOf(id)).toMatchObject({ release_reason: "first" });
    expect(
      (await owedFor(id)).filter((r) => r.type === "link.release.completed")
    ).toHaveLength(1);
  });

  it("a released pair is linked again as a NEW row; an active duplicate is skipped", async () => {
    const e = edge();
    const first = (await commitLinkWrite((tx) => insertLinks(tx, [e], actor)))
      .rows[0]!.id;
    const dup = await commitLinkWrite((tx) => insertLinks(tx, [e], actor));
    expect(dup.rows).toEqual([]);
    expect(dup.owed).toEqual([]);
    await commitLinkWrite((tx) =>
      releaseLinks(tx, { edge: e }, { actor, reason: "dropped" })
    );
    const again = await commitLinkWrite((tx) => insertLinks(tx, [e], actor));
    expect(again.rows).toHaveLength(1);
    expect(again.rows[0]!.id).not.toBe(first);
    const states = await q<{ state: string }>(
      `select state from links where from_id = $1 order by state`,
      [e.fromId]
    );
    expect(states.rows.map((r) => r.state)).toEqual(["active", "released"]);
  });

  it("a delete needs a reason from LINK_DELETE_REASONS and owes it; a release needs words", async () => {
    const id = (await commitLinkWrite((tx) => insertLinks(tx, [edge()], actor)))
      .rows[0]!.id;
    await expect(
      commitLinkWrite((tx) =>
        deleteLinks(
          tx,
          { ids: [id] },
          { actor, reason: "replan" as LinkDeleteReason }
        )
      )
    ).rejects.toThrow(/not a delete reason/);
    await expect(
      commitLinkWrite((tx) =>
        releaseLinks(tx, { ids: [id] }, { actor, reason: "  " })
      )
    ).rejects.toThrow(/needs a reason/);
    expect(await rowOf(id)).toMatchObject({ state: "active" });

    const removed = await commitLinkWrite((tx) =>
      deleteLinks(tx, { ids: [id] }, { actor, reason: "mistake" })
    );
    expect(removed.rows.map((r) => r.id)).toEqual([id]);
    expect(await rowOf(id)).toBeUndefined();
    const owed = await owedFor(id);
    expect(owed.map((r) => r.type)).toEqual([
      "link.create.completed",
      "link.delete.completed",
    ]);
    expect(owed[1]!.payload).toMatchObject({
      data: { reason: "mistake" },
    });
  });

  it("a voided link is kept and owes link.void", async () => {
    const id = (await commitLinkWrite((tx) => insertLinks(tx, [edge()], actor)))
      .rows[0]!.id;
    await commitLinkWrite((tx) =>
      releaseLinks(
        tx,
        { ids: [id] },
        { actor, reason: "Made by mistake", as: "voided" }
      )
    );
    expect(await rowOf(id)).toMatchObject({ state: "voided" });
    expect((await owedFor(id)).map((r) => r.type)).toEqual([
      "link.create.completed",
      "link.void.completed",
    ]);
  });

  it("a delete by edge keeps the released history; a purge takes it", async () => {
    const e = edge();
    await commitLinkWrite((tx) => insertLinks(tx, [e], actor));
    await commitLinkWrite((tx) =>
      releaseLinks(tx, { edge: e }, { actor, reason: "dropped" })
    );
    await commitLinkWrite((tx) => insertLinks(tx, [e], actor));
    const undone = await commitLinkWrite((tx) =>
      deleteLinks(tx, { edge: e }, { actor, reason: "undo" })
    );
    expect(undone.rows.map((r) => r.state)).toEqual(["active"]);
    const left = async () =>
      (
        await q<{ state: string }>(
          `select state from links where from_id = $1 order by state`,
          [e.fromId]
        )
      ).rows.map((r) => r.state);
    expect(await left()).toEqual(["released"]);
    const purged = await commitLinkWrite((tx) =>
      deleteLinks(tx, { edge: e }, { actor, reason: "purge" })
    );
    expect(purged.rows.map((r) => r.state)).toEqual(["released"]);
    expect(await left()).toEqual([]);
  });

  it("a delete by ids keeps the released history too; only purge, merge and uninstall take it", async () => {
    const e = edge();
    const id = (await commitLinkWrite((tx) => insertLinks(tx, [e], actor)))
      .rows[0]!.id;
    await commitLinkWrite((tx) =>
      releaseLinks(tx, { ids: [id] }, { actor, reason: "dropped" })
    );
    for (const reason of ["undo", "revert", "mistake", "expresses_change"]) {
      const kept = await commitLinkWrite((tx) =>
        deleteLinks(
          tx,
          { ids: [id] },
          { actor, reason: reason as LinkDeleteReason }
        )
      );
      expect(kept.rows).toEqual([]);
      expect(await rowOf(id)).toMatchObject({ state: "released" });
    }
    expect((await owedFor(id)).map((r) => r.type)).not.toContain(
      "link.delete.completed"
    );
    const purged = await commitLinkWrite((tx) =>
      deleteLinks(tx, { ids: [id] }, { actor, reason: "purge" })
    );
    expect(purged.rows.map((r) => r.id)).toEqual([id]);
    expect(await rowOf(id)).toBeUndefined();
  });

  it("an undo of a uses link leaves the project's released advances rows alone", async () => {
    const project = randomUUID();
    const workspace = randomUUID();
    const goalLive = randomUUID();
    const goalOld = randomUUID();
    for (const goal of [goalLive, goalOld]) {
      await q(`insert into project_tracks (id, project_id) values ($1, $2)`, [
        goal,
        project,
      ]);
    }
    const advances = (goal: string) => ({
      workspaceId: null,
      fromType: "track" as const,
      fromId: goal,
      toType: "workspace" as const,
      toId: workspace,
      linkType: "advances" as const,
    });
    await commitLinkWrite((tx) =>
      insertLinks(tx, [advances(goalLive), advances(goalOld)], actor)
    );
    await commitLinkWrite((tx) =>
      releaseLinks(
        tx,
        { edge: advances(goalOld) },
        { actor, reason: "The goal moved pillars" }
      )
    );
    const removed = await commitLinkWrite((tx) =>
      removeProjectPillarEdges(
        tx,
        { projectId: project, workspaceId: workspace },
        { actor, reason: "undo" }
      )
    );
    expect(removed.rows.map((r) => r.fromId)).toEqual([goalLive]);
    const left = await q<{ from_id: string; state: string }>(
      `select from_id, state from links where to_id = $1 and link_type = 'advances'`,
      [workspace]
    );
    expect(left.rows).toEqual([{ from_id: goalOld, state: "released" }]);
  });

  // ── L3: a link is the seventh transition subject ─────────────────────────
  const transitionsOf = async (linkId: string) =>
    (
      await q<{ transition: Record<string, unknown> }>(
        `select transition from lifecycle_transition_outbox where transition->>'subjectId' = $1`,
        [linkId]
      )
    ).rows.map((r) => r.transition);

  it("a release of a blocked_by link owes its transition, active → released, in the release's transaction", async () => {
    const e = edge();
    const id = (await commitLinkWrite((tx) => insertLinks(tx, [e], actor)))
      .rows[0]!.id;
    // Creating a link is a birth, not a move: no transition.
    expect(await transitionsOf(id)).toEqual([]);
    await commitLinkWrite((tx) =>
      releaseLinks(
        tx,
        { ids: [id] },
        { actor: { ...actor, agentUserId: AGENT }, reason: "Re-planned" }
      )
    );
    expect(await transitionsOf(id)).toEqual([
      expect.objectContaining({
        subjectType: "link",
        subjectId: id,
        property: "state",
        from: "active",
        to: "released",
        fromCategory: "active",
        category: "done",
        actorKind: "agent",
        userId: USER,
        agentUserId: AGENT,
        reason: "Re-planned",
        proposalId: PROPOSAL,
        linkType: "blocked_by",
        fromType: "session",
        fromId: e.fromId,
        toType: "session",
        toId: e.toId,
      }),
    ]);
  });

  it("a release's transition is delivered once committed, right after its own fact (not left to the sweeper)", async () => {
    const id = (await commitLinkWrite((tx) => insertLinks(tx, [edge()], actor)))
      .rows[0]!.id;
    h.order.length = 0;
    await commitLinkWrite((tx) =>
      releaseLinks(tx, { ids: [id] }, { actor, reason: "Re-planned" })
    );
    const [owed] = await transitionsOf(id);
    expect(h.transitions).toEqual([owed!.transitionId]);
    expect(h.order).toEqual(["fact", "transition"]);
    // A caller's own transaction runs the same after-commit once it commits.
    const id2 = (
      await commitLinkWrite((tx) => insertLinks(tx, [edge()], actor))
    ).rows[0]!.id;
    h.transitions.length = 0;
    const w = await db.transaction((tx) =>
      releaseLinks(tx, { ids: [id2] }, { actor, reason: "x" })
    );
    expect(h.transitions).toEqual([]);
    await w.afterCommit();
    const [owed2] = await transitionsOf(id2);
    expect(h.transitions).toEqual([owed2!.transitionId]);
  });

  it("a rolled-back release, or a type no reaction uses, delivers no transition", async () => {
    const id = (await commitLinkWrite((tx) => insertLinks(tx, [edge()], actor)))
      .rows[0]!.id;
    await expect(
      commitLinkWrite(async (tx) => {
        await releaseLinks(tx, { ids: [id] }, { actor, reason: "x" });
        throw new Error("rolled back");
      })
    ).rejects.toThrow("rolled back");
    const produced = (
      await commitLinkWrite((tx) =>
        insertLinks(
          tx,
          [
            {
              ...edge(),
              toType: "entity" as never,
              linkType: "produced" as never,
            },
          ],
          actor
        )
      )
    ).rows[0]!.id;
    await commitLinkWrite((tx) =>
      releaseLinks(tx, { ids: [produced] }, { actor, reason: "x" })
    );
    expect(h.transitions).toEqual([]);
  });

  it("a rolled-back release owes no transition; a void is active → voided (lost)", async () => {
    const id = (await commitLinkWrite((tx) => insertLinks(tx, [edge()], actor)))
      .rows[0]!.id;
    await expect(
      db.transaction(async (tx) => {
        await releaseLinks(tx, { ids: [id] }, { actor, reason: "x" });
        throw new Error("rolled back");
      })
    ).rejects.toThrow("rolled back");
    expect(await transitionsOf(id)).toEqual([]);
    await commitLinkWrite((tx) =>
      releaseLinks(
        tx,
        { ids: [id] },
        { actor, reason: "mistake", as: "voided" }
      )
    );
    expect(await transitionsOf(id)).toEqual([
      expect.objectContaining({ to: "voided", category: "lost" }),
    ]);
  });

  it("only the types reactions use transition: a released `produced` link owes its fact, not a transition", async () => {
    const id = (
      await commitLinkWrite((tx) =>
        insertLinks(
          tx,
          [
            {
              ...edge(),
              toType: "entity" as never,
              linkType: "produced" as never,
            },
          ],
          actor
        )
      )
    ).rows[0]!.id;
    await commitLinkWrite((tx) =>
      releaseLinks(tx, { ids: [id] }, { actor, reason: "x" })
    );
    expect(await transitionsOf(id)).toEqual([]);
    expect((await owedFor(id)).map((r) => r.type)).toContain(
      "link.release.completed"
    );
  });

  it("the subject is registered: its event type, its catalog entry, one category per stored state", () => {
    expect(TRANSITION_EVENT_TYPES.link).toBe("link.transition.completed");
    expect(
      Object.values(
        OperationalEventTypes as Record<string, { type: string }>
      ).map((e) => e.type)
    ).toContain("link.transition.completed");
    expect([...LINK_STATE_VALUES].sort()).toEqual([...LINK_STATES].sort());
    expect(Object.keys(LINK_STATUS_DECLARATION).sort()).toEqual(
      [...LINK_STATES].sort()
    );
  });
});
