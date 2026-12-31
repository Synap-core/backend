/**
 * Four proposal rules (settle, retire, close an import, keep a connection
 * syncing). Each is
 * proven here to act ONCE when its move's reactions job is delivered TWICE
 * (a job past its singleton window, `REACTION_FACT_DEDUP_SECONDS`, or a crash
 * between the job's work and its completion), on one PGlite with the REAL
 * status door (`transitionProposal`), the REAL transition outbox and fan-out
 * (`dispatchLifecycleTransition`, so a reactor still registered by hand would
 * act in it), the REAL reactions reactor and job (`handleReactions`), and each
 * rule's REAL effect:
 *
 *  - `builtin:decided-proposal-settles`: the bell row is actioned and the room
 *    gets ONE decision message (its job id derived from the move AND the rule,
 *    so pg-boss keeps one; the fake queue refuses a second id as pg-boss's
 *    `ON CONFLICT DO NOTHING` does);
 *  - `builtin:moot-proposals-retire`: the agent's stale "move it to fixing"
 *    request is expired ONCE (one expiry owed), logged ONCE as the rule's;
 *  - `builtin:declined-import-run-closes`: the run is closed ONCE, and the
 *    close names the rule as its cause;
 *  - `builtin:approved-import-keeps-syncing`: the connection's owner earns ONE
 *    standing rule, pod-wide import included; nobody else, and nothing else.
 *
 * Each case first proves the move queued a reactions job and that both
 * deliveries of it ran (non-vacuity), then the one outcome.
 *
 * NEGATIVE CONTROLS (`negctl/feat/w1-proposal-rules*`, one job): the settle
 * effect's message without its derived job id (two messages); the retire
 * reactor registered by hand next to its rule (the expiry is not the rule's:
 * no applied log row); the import reactor registered by hand next to its rule
 * (the close names no rule); the settle rule back under the chain-depth cap
 * (its at-the-cap case). Each goes red.
 *
 * Stubbed, and why: the close door (`completeFocusSession`, its own suites)
 * records its input and closes the row; pg-boss is a queue that records
 * sends and refuses a repeated job id.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

vi.setConfig({ testTimeout: 180_000 });

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    closes: [] as Array<Record<string, unknown>>,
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

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  const EventRepository = actual.EventRepository as new (
    sql: unknown
  ) => unknown;
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: new EventRepository({
      unsafe: async (text: string, params: unknown[]) =>
        (await h.client!.query(text, params)).rows,
    }),
  };
});
vi.mock("../../focus-sessions/complete-session.js", () => ({
  completeFocusSession: vi.fn(async (input: Record<string, unknown>) => {
    h.closes.push(input);
    await h.client!.query(
      `update focus_sessions set status = $2 where id = $1`,
      [input.sessionId, input.terminalStatus]
    );
    return { session: { id: input.sessionId, status: input.terminalStatus } };
  }),
}));
vi.mock("../../focus-sessions/session-path-sections.js", () => ({
  attachNextMove: vi.fn(),
}));

import { db, eq, proposals, transitionProposal } from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";
import { dispatchLifecycleTransition } from "@synap/events";
import {
  REACTIONS_QUEUE,
  handleReactions,
  registerReactionsReactor,
} from "@synap/jobs/workers/reactions.js";
import { registerReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import { MAX_REACTION_DEPTH } from "@synap/jobs/utils/reactions.js";
import type { TransitionCause } from "@synap-core/types/lifecycle";
import { PROPOSAL_REVIEWED_NOTIFY_QUEUE } from "@synap/jobs/workers/proposal-reviewed-notifier.js";
import { MOOT_PROPOSALS_REACTION_ID } from "@synap/jobs/utils/reactions/built-ins/proposals.js";
import { DECLINED_IMPORT_RUN_REACTION_ID } from "@synap/jobs/utils/reactions/built-ins/imports.js";
import { settleProposalReactionEffect } from "../settle-proposal-effect.js";
import { retireMootReactionEffect } from "../retire-moot-effect.js";
import { closeDeclinedImportRunEffect } from "../close-declined-import-run-effect.js";
import { keepConnectionSyncingReactionEffect } from "../keep-connection-syncing-effect.js";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const USER = "user-w1-s2";
const AGENT = "agent-w1-s2";

/** pg-boss, faked: every send recorded; a repeated job id is refused. */
const sends: Array<{ queue: string; data: unknown; id?: string }> = [];
const tried: Array<{ queue: string; data: unknown }> = [];
const ids = new Set<string>();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  (globalThis as Record<string, unknown>).__synap_pg_boss__ = {
    send: async (queue: string, data: unknown, opts?: { id?: string }) => {
      tried.push({ queue, data });
      if (opts?.id) {
        if (ids.has(opts.id)) return null;
        ids.add(opts.id);
      }
      sends.push({ queue, data, id: opts?.id });
      return opts?.id ?? randomUUID();
    },
  };
  // As apps/api boots: the reactions reactor in the fan-out, each rule's
  // effect in the reactions' effects.
  registerReactionsReactor();
  registerReactionEffect(settleProposalReactionEffect);
  registerReactionEffect(retireMootReactionEffect);
  registerReactionEffect(closeDeclinedImportRunEffect);
  registerReactionEffect(keepConnectionSyncingReactionEffect);
}, 180_000);

/**
 * The move's delivery through the real fan-out, then its reactions job run
 * TWICE. Returns how many reactions jobs the delivery queued for it.
 */
async function deliverAndRunTwice(transitionId: string): Promise<number> {
  await dispatchLifecycleTransition(transitionId);
  const queued = sends.filter(
    (s) =>
      s.queue === REACTIONS_QUEUE &&
      (s.data as { transitionId?: string }).transitionId === transitionId
  ).length;
  await handleReactions({ transitionId });
  await handleReactions({ transitionId });
  return queued;
}

/** The move a door owed for this subject, newest first. */
async function owedMovesOf(subjectId: string, to?: string) {
  return (
    await q<{ id: string; transition: Record<string, unknown> }>(
      `select transition_id as id, transition from lifecycle_transition_outbox
        where transition ->> 'subjectId' = $1
          and ($2::text is null or transition ->> 'to' = $2)
        order by created_at desc`,
      [subjectId, to ?? null]
    )
  ).rows;
}

/** The rule's applied log rows for one move (the reaction log, `events`). */
async function appliedLog(ruleId: string, sourceTransitionId: string) {
  return (
    await q<{ id: string }>(
      `select id from events
        where subject_type = 'reaction' and type = 'reaction.applied'
          and subject_id = $1 and data ->> 'sourceTransitionId' = $2
          and timestamp > now() - interval '1 hour'`,
      [ruleId, sourceTransitionId]
    )
  ).rows;
}

async function bellRow(proposalId: string): Promise<string> {
  await q(
    `insert into notifications (id, user_id, source_type, source_id, status, created_at)
     values ($1, $2, 'proposal', $3, 'unread', now())`,
    [randomUUID(), USER, proposalId]
  );
  return proposalId;
}

const bell = async (proposalId: string) =>
  (
    await q<{ status: string }>(
      `select status from notifications where source_id = $1`,
      [proposalId]
    )
  ).rows[0]!.status;

/** A cause as deep as the chain cap: one more link is past it. */
const atTheCap = () => ({
  transitionId: randomUUID(),
  chainId: `deep-${randomUUID()}`,
  depth: MAX_REACTION_DEPTH,
});

/** A pending proposal with a bell row, approved through the door; its move. */
async function decidedProposal(cause?: TransitionCause) {
  const id = randomUUID();
  await q(
    `insert into proposals (id, target_type, target_id, proposal_type, data, status, created_by, created_at, updated_at)
     values ($1, 'entity', $2, 'create', '{"actsWithAccountOf":null}'::jsonb, 'pending', $3, now(), now())`,
    [id, randomUUID(), USER]
  );
  await bellRow(id);
  await transitionProposal(db, {
    to: ProposalStatus.APPROVED,
    set: { reviewedBy: USER, reviewedAt: new Date() },
    where: eq(proposals.id, id),
    ...(cause ? { cause } : {}),
  });
  const [move] = await owedMovesOf(id, "approved");
  expect(move).toBeDefined();
  return { id, moveId: move!.id };
}

/**
 * A finding a person moved to fixed while an agent's "move it to fixed
 * (from fixing)" request waits, with its bell row: the move its door owed.
 */
async function mootingMove(cause?: TransitionCause) {
  const entityId = randomUUID();
  await q(
    `insert into entities (id, user_id, type, title, properties, system_data, status, status_category, created_at, updated_at)
     values ($1, $2, 'finding', 'Red main', '{}'::jsonb, '{}'::jsonb, 'fixed', 'done', now(), now())`,
    [entityId, USER]
  );
  const stale = randomUUID();
  await q(
    `insert into proposals (id, target_type, target_id, proposal_type, data, status, created_by, agent_user_id, created_at, updated_at)
     values ($1, 'entity', $2, 'transition', $3::jsonb, 'pending', $4, $5, now(), now())`,
    [
      stale,
      entityId,
      JSON.stringify({
        actsWithAccountOf: null,
        data: { expectedFrom: "fixing", to: "fixed" },
      }),
      USER,
      AGENT,
    ]
  );
  await bellRow(stale);
  const transitionId = randomUUID();
  const at = new Date().toISOString();
  await q(
    `insert into lifecycle_transition_outbox (transition_id, transition, created_at)
     values ($1, $2::jsonb, now())`,
    [
      transitionId,
      JSON.stringify({
        transitionId,
        subjectType: "entity",
        subjectId: entityId,
        entityId,
        profileSlug: "finding",
        role: null,
        facetId: null,
        property: "status",
        from: "fixing",
        to: "fixed",
        fromCategory: "active",
        category: "done",
        actorKind: "human",
        actorClass: "human",
        appId: null,
        userId: USER,
        agentUserId: null,
        sessionId: null,
        proposalId: null,
        workspaceId: null,
        reason: null,
        staleExpected: false,
        occurredAt: at,
        recordedAt: at,
        backdated: false,
        hold: null,
        ...(cause ? { cause } : {}),
      }),
    ]
  );
  return { stale, transitionId };
}

const statusOfProposal = async (id: string) =>
  (
    await q<{ status: string }>(`select status from proposals where id = $1`, [
      id,
    ])
  ).rows[0]!.status;

/** An import run at review whose one proposal is rejected through the door. */
async function declinedImport(cause?: TransitionCause) {
  const sessionId = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, status, origin, current_stage, expected_outputs, agent_ids, metadata, created_at, updated_at, started_at)
     values ($1, $2, 'Import my notes', 'active', 'human', 'review', '[]'::jsonb, '{}', $3::jsonb, now(), now(), now())`,
    [sessionId, USER, JSON.stringify({ intake: { door: "import" } })]
  );
  const id = randomUUID();
  await q(
    `insert into proposals (id, session_id, target_type, target_id, proposal_type, data, status, created_by, created_at, updated_at)
     values ($1, $2, 'entity', $3, 'import.graph', '{"actsWithAccountOf":null}'::jsonb, 'pending', $4, now(), now())`,
    [id, sessionId, randomUUID(), USER]
  );
  await transitionProposal(db, {
    to: ProposalStatus.REJECTED,
    set: { reviewedBy: USER, reviewedAt: new Date() },
    where: eq(proposals.id, id),
    ...(cause ? { cause } : {}),
  });
  const [move] = await owedMovesOf(id, "rejected");
  expect(move!.transition.sessionId).toBe(sessionId);
  return { sessionId, moveId: move!.id };
}

/** A connection's first import, decided through the door by the reviewer; its move. */
async function connectionImport(input: {
  connectionOwner: string;
  to?: "approved" | "rejected";
  cause?: TransitionCause;
}) {
  const connectionId = randomUUID();
  await q(
    `insert into secrets (id, user_id, name, type) values ($1, $2, 'google', 'oauth')`,
    [connectionId, input.connectionOwner]
  );
  const id = randomUUID();
  await q(
    `insert into proposals (id, target_type, target_id, proposal_type, data, status, created_by, created_at, updated_at)
     values ($1, 'entity', $2, 'import.graph', $3::jsonb, 'pending', $4, now(), now())`,
    [
      id,
      randomUUID(),
      JSON.stringify({
        actsWithAccountOf: null,
        connectionSync: { connectionId, keepSyncing: true },
      }),
      USER,
    ]
  );
  const to = input.to ?? "approved";
  await transitionProposal(db, {
    to: to === "approved" ? ProposalStatus.APPROVED : ProposalStatus.REJECTED,
    set: { reviewedBy: USER, reviewedAt: new Date() },
    where: eq(proposals.id, id),
    ...(input.cause ? { cause: input.cause } : {}),
  });
  const [move] = await owedMovesOf(id, to);
  return { connectionId, moveId: move!.id };
}

const syncRulesOf = async (connectionId: string) =>
  (
    await q<{ verdict: string; created_by: string }>(
      `select verdict, created_by from governance_rules
        where target_kind = 'connection' and target_pattern = $1
          and revoked_at is null`,
      [connectionId]
    )
  ).rows;

const closesOf = (sessionId: string) =>
  h.closes.filter((c) => c.sessionId === sessionId);

describe("each converted rule acts once when its job is delivered twice", () => {
  it("a decided proposal: its bell is actioned and its room gets ONE message", async () => {
    const { id, moveId } = await decidedProposal();

    expect(await deliverAndRunTwice(moveId)).toBe(1);

    expect(await bell(id)).toBe("actioned");
    const isMine = (s: { queue: string; data: unknown }) =>
      s.queue === PROPOSAL_REVIEWED_NOTIFY_QUEUE &&
      (s.data as { proposalId: string }).proposalId === id;
    // Both deliveries tried to tell the room (non-vacuity)...
    expect(tried.filter(isMine).length).toBeGreaterThanOrEqual(2);
    // ...and pg-boss kept ONE job.
    expect(sends.filter(isMine)).toEqual([
      expect.objectContaining({
        data: { proposalId: id, status: "approved" },
        id: expect.any(String),
      }),
    ]);
  });

  it("a move that made an agent's request moot: the request is expired ONCE, by the rule", async () => {
    const { stale, transitionId } = await mootingMove();

    expect(await deliverAndRunTwice(transitionId)).toBe(1);

    expect(await statusOfProposal(stale)).toBe("expired");
    // ONE expiry owed, recording the move that retired it.
    const expiries = await owedMovesOf(stale, "expired");
    expect(expiries).toHaveLength(1);
    expect(expiries[0]!.transition.cause).toMatchObject({ transitionId });
    // Done by the rule, once (a hand-wired reactor would have done it in
    // the fan-out, and the rule's job would find nothing left to retire).
    expect(
      await appliedLog(MOOT_PROPOSALS_REACTION_ID, transitionId)
    ).toHaveLength(1);
    await vi.waitFor(async () => expect(await bell(stale)).toBe("actioned"));
  });

  it("an import whose every proposal was declined: the run closes ONCE, by the rule", async () => {
    const { sessionId, moveId } = await declinedImport();

    expect(await deliverAndRunTwice(moveId)).toBe(1);

    expect(closesOf(sessionId)).toHaveLength(1);
    expect(closesOf(sessionId)[0]).toMatchObject({
      terminalStatus: "closed",
      cause: {
        reactionId: DECLINED_IMPORT_RUN_REACTION_ID,
        transitionId: moveId,
      },
    });
    expect(
      await appliedLog(DECLINED_IMPORT_RUN_REACTION_ID, moveId)
    ).toHaveLength(1);
  });

  it("an approved connection import: ONE standing rule, by the rule; nothing before its job", async () => {
    const { connectionId, moveId } = await connectionImport({
      connectionOwner: USER,
    });
    await dispatchLifecycleTransition(moveId);
    expect(await syncRulesOf(connectionId)).toEqual([]);

    expect(await deliverAndRunTwice(moveId)).toBe(1);

    expect(await syncRulesOf(connectionId)).toEqual([
      expect.objectContaining({ verdict: "auto" }),
    ]);
    expect(
      await appliedLog("builtin:approved-import-keeps-syncing", moveId)
    ).toHaveLength(1);
  });

  it("a rejected import, or one approved by someone else than the connection's owner, earns none", async () => {
    for (const made of [
      await connectionImport({ connectionOwner: USER, to: "rejected" }),
      await connectionImport({ connectionOwner: "someone-else" }),
    ]) {
      await deliverAndRunTwice(made.moveId);
      expect(await syncRulesOf(made.connectionId)).toEqual([]);
    }
  });
});

/**
 * The four reactors ran whatever the chain's depth; their rules are not
 * under the chain-depth cap (`underChainGuard: false`), so a move at the cap
 * still settles, retires and closes. NEGATIVE CONTROL: the settle rule back
 * under the cap, and its case goes red.
 */
describe("a move at the chain-depth cap still reaches each converted rule", () => {
  it("a decided proposal at the cap: its bell is actioned", async () => {
    const { id, moveId } = await decidedProposal(atTheCap());
    await handleReactions({ transitionId: moveId });
    expect(await bell(id)).toBe("actioned");
  });

  it("a mooting move at the cap: the request is expired", async () => {
    const { stale, transitionId } = await mootingMove(atTheCap());
    await handleReactions({ transitionId });
    expect(await statusOfProposal(stale)).toBe("expired");
  });

  it("a declined import at the cap: the run is closed", async () => {
    const { sessionId, moveId } = await declinedImport(atTheCap());
    await handleReactions({ transitionId: moveId });
    expect(closesOf(sessionId)).toHaveLength(1);
  });

  it("an approved connection import at the cap: its rule is earned", async () => {
    const { connectionId, moveId } = await connectionImport({
      connectionOwner: USER,
      cause: atTheCap(),
    });
    await handleReactions({ transitionId: moveId });
    expect(await syncRulesOf(connectionId)).toHaveLength(1);
  });
});
