/**
 * THE STANDING SESSIONS on PGlite: one "Pod care" per person, and the resolver
 * that names the session of an ask or proposal with none.
 *
 * Real: `standing-sessions.ts`, `createFocusSession`, `ensureSessionChannel`
 * (the room), `metWorkSessionWhere`. Stubbed: governance (granted; it records
 * who it was asked for), project placement, realtime, side-effect events and
 * the needs-you producer.
 *
 * A proposal filed in a transaction with no Pod care yet is here too: its
 * negative control is the insert opening the session itself, which hangs on
 * PGlite's one connection.
 *
 * Its rule runs through the real outbox delivery and the real job
 * (`handleReactions`), twice. NOT covered: the queue between the two.
 *
 * NOT covered: the advisory lock itself. PGlite runs one transaction at a time,
 * so the two-callers case proves the re-read inside the insert transaction,
 * not the Postgres lock in front of it.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    gated: [] as Array<{
      agentUserId?: string;
      ambientAgent?: string;
      workspaceId?: string;
    }>,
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

vi.mock("../needs-you-raised.js", async () => ({
  ...(await import("../../../__tests__/needs-you-inline.js")).needsYouInline(),
}));
vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const EventRepository = actual.EventRepository as new (
    sql: unknown
  ) => unknown;
  return {
    ...actual,
    db: await h.init(),
    getDb: async () => h.init(),
    // The real repository on this PGlite: a delivery appends the fact's row.
    eventRepository: new EventRepository({
      unsafe: async (text: string, params: unknown[]) =>
        (await h.client!.query(text, params)).rows,
    }),
    resolveSessionProjectPlacement: async () => ({ projectId: null }),
  };
});
vi.mock("../../../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { getActingAgentUserId } = await import("@synap/database");
  return {
    ...actual,
    checkPermissionOrPropose: async (opts: {
      agentUserId?: string;
      workspaceId?: string;
    }) => {
      h.gated.push({
        agentUserId: opts.agentUserId,
        ambientAgent: getActingAgentUserId(),
        workspaceId: opts.workspaceId,
      });
      return { granted: true };
    },
  };
});
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: () => undefined,
}));

import * as schema from "@synap/database/schema";
import {
  db,
  insertPendingProposal,
  registerProposalSessionBinder,
  runWithActingAgent,
} from "@synap/database";
import { dispatchOwed } from "@synap/events";
import { registerReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import { handleReactions } from "@synap/jobs/workers/reactions.js";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { bindSessionReactionEffect } from "../../reactions/bind-session-effect.js";
import { bindProposalToStandingSession } from "../../proposals/proposal-session-binder.js";
import { bindLegacyPendingProposals } from "../../proposals/bind-legacy-pending-proposals.js";
import {
  openStandingAskSession,
  podCareSession,
  sessionForAsk,
} from "../standing-sessions.js";
import { metWorkSessionWhere } from "../session-lifecycle-sweep.js";

const M0502 = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../../database/migrations/0502_event_outbox.sql"
  ),
  "utf8"
);

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";

const careRows = async () =>
  (
    await q<{
      id: string;
      title: string;
      channel_id: string | null;
      workspace_id: string | null;
      agent_ids: unknown;
      metadata: Record<string, unknown>;
    }>(
      `select id, title, channel_id, workspace_id, agent_ids, metadata
         from focus_sessions where metadata ->> 'clientKey' = $1`,
      [`care:person:${USER}`]
    )
  ).rows;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  (globalThis as Record<string, unknown>).__synap_pg_boss__ = {
    send: async () => "job",
  };
  registerReactionEffect(bindSessionReactionEffect);
  // The roster's `ON CONFLICT` target (`channel_members_channel_member_unique`).
  await h.client!.exec(
    `create unique index on channel_members (channel_id, member_id);`
  );
  await q(
    `insert into users (id, email, name, user_type) values
      ($1, 'a@x.test', 'Antoine', 'human'),
      ($2, 'r@x.test', 'Raycast', 'agent')`,
    [USER, AGENT]
  );
}, 120_000);

beforeEach(async () => {
  h.gated.length = 0;
  await h.client!.exec("delete from focus_sessions; delete from proposals;");
});

describe("podCareSession", () => {
  it("two callers at once open ONE session", async () => {
    const [a, b] = await Promise.all([
      podCareSession(USER),
      podCareSession(USER),
    ]);
    expect(a.sessionId).toBe(b.sessionId);
    expect([a.created, b.created].sort()).toEqual([false, true]);
    expect(await careRows()).toHaveLength(1);
  });

  it("is the person's, with a room, no agent and no space, even inside an agent's request", async () => {
    const { sessionId } = await runWithActingAgent(AGENT, () =>
      podCareSession(USER)
    );
    const [row] = await careRows();
    expect(row).toMatchObject({
      id: sessionId,
      title: "Pod care",
      workspace_id: null,
      metadata: { standing: "pod-care" },
    });
    expect(row!.agent_ids ?? []).not.toContain(AGENT);
    expect(row!.channel_id).toBeTruthy();
    expect(h.gated).toEqual([
      {
        agentUserId: undefined,
        ambientAgent: undefined,
        workspaceId: undefined,
      },
    ]);
  });

  it("is never closed as met, even with nothing left outstanding", async () => {
    const { sessionId } = await podCareSession(USER);
    const plain = "33333333-3333-4333-8333-333333333333";
    await q(
      `insert into focus_sessions (id, user_id, goal, status, metadata)
       values ($1, $2, 'plain work', 'active', '{}'::jsonb)`,
      [plain, USER]
    );
    await q(
      `update focus_sessions set expected_outputs = $1::jsonb,
         updated_at = now() - interval '48 hours'`,
      [
        JSON.stringify([
          { kind: "code", label: "x", retiredAt: "2026-01-01T00:00:00Z" },
        ]),
      ]
    );
    const met = (
      await db
        .select({ id: schema.focusSessions.id })
        .from(schema.focusSessions)
        .where(metWorkSessionWhere())
    ).map((r) => r.id);
    expect(met).toContain(plain);
    expect(met).not.toContain(sessionId);
  });
});

describe("sessionForAsk", () => {
  it("sends what the pod proposes on its own to Pod care", async () => {
    const got = await sessionForAsk({ userId: USER, cause: "system-scan" });
    expect(got).toMatchObject({ standing: "pod-care", created: true });
    expect((await careRows()).map((r) => r.id)).toEqual([got.sessionId]);
  });

  it("sends an agent's ask to its open Asks session, and only its asks", async () => {
    const asks = await openStandingAskSession({
      userId: USER,
      agentUserId: AGENT,
    });
    if (asks.status !== "ok") throw new Error("asks session not opened");

    expect(
      await sessionForAsk({ userId: USER, agentUserId: AGENT, cause: "ask" })
    ).toEqual({
      sessionId: asks.sessionId,
      standing: "asks",
      created: false,
    });
    const other = await sessionForAsk({
      userId: USER,
      agentUserId: AGENT,
      cause: "install",
    });
    expect(other.standing).toBe("pod-care");
    expect(other.sessionId).not.toBe(asks.sessionId);
  });

  it("falls back to Pod care, opening no Asks session", async () => {
    const got = await sessionForAsk({
      userId: USER,
      agentUserId: AGENT,
      cause: "ask",
    });
    expect(got.standing).toBe("pod-care");
    const { rows } = await q<{ n: number }>(
      `select count(*)::int as n from focus_sessions`
    );
    expect(Number(rows[0]!.n)).toBe(1);
  });
});

describe("a proposal filed in a transaction with no Pod care yet", () => {
  const fileInTx = () =>
    db.transaction(async (tx) => {
      const { proposal } = await insertPendingProposal(
        {
          workspaceId: null,
          targetType: "entity",
          targetId: "44444444-4444-4444-8444-444444444444",
          proposalType: "update",
          data: { title: "v" },
          createdBy: null,
          subjectUserId: USER,
        },
        tx as never
      );
      return proposal;
    });

  it("finishes; its rule's job, delivered twice, opens Pod care and binds it once", async () => {
    registerProposalSessionBinder(bindProposalToStandingSession);
    const row = await fileInTx();
    expect(row.sessionId).toBeNull();
    expect(row.data).toMatchObject({ sessionBindPending: "system-scan" });
    expect(await careRows()).toHaveLength(0);

    const { rows: owed } = await q<{ id: string }>(
      `select id from event_outbox
        where subject_key = $1 and type = 'proposal.created.completed'`,
      [`proposal:${row.id}`]
    );
    expect(owed).toHaveLength(1);
    const eventId = owed[0]!.id;
    await dispatchOwed(eventId);

    const boundTo = async () =>
      (
        await q<{ session_id: string; data: Record<string, unknown> }>(
          `select session_id, data from proposals where id = $1`,
          [row.id]
        )
      ).rows[0]!;
    expect((await handleReactions({ eventId })).applied).toBe(1);
    const [care] = await careRows();
    const first = await boundTo();
    expect(first.session_id).toBe(care!.id);
    expect(first.data).not.toHaveProperty("sessionBindPending");

    // The same job again: nothing left to do, nothing opened or moved.
    expect((await handleReactions({ eventId })).applied).toBe(0);
    expect(await careRows()).toHaveLength(1);
    expect(await boundTo()).toEqual(first);

    // The next filing finds it and is bound at the insert.
    expect((await fileInTx()).sessionId).toBe(care!.id);
  });
});

/**
 * Negative controls: with the target branch of `bindLegacyPendingProposals`
 * dropped, the session-target row lands in Pod care; with its `isNull` filter
 * dropped, the already-bound row moves.
 */
describe("the backfill of pending proposals filed with no session", () => {
  const TARGET = "55555555-5555-4555-8555-555555555555";
  const row = (n: number) => `66666666-6666-4666-8666-66666666666${n}`;
  const seed = (
    id: string,
    targetType: string,
    targetId: string,
    agent: string | null,
    sessionId: string | null
  ) =>
    q(
      `insert into proposals (id, target_type, target_id, proposal_type, data, status, subject_user_id, agent_user_id, session_id)
       values ($1, $2, $3, 'update', '{"actsWithAccountOf":null,"title":"v"}'::jsonb, 'pending', $4, $5, $6)`,
      [id, targetType, targetId, USER, agent, sessionId]
    );
  // What the backfill writes: its session and the stamps of the binding
  // (whose a request is is another door's, and left out).
  const read = async (id: string) => {
    const row = (
      await q<{ session_id: string | null; data: Record<string, unknown> }>(
        `select session_id, data from proposals where id = $1`,
        [id]
      )
    ).rows[0]!;
    const { actsWithAccountOf: _reading, ...data } = row.data;
    return { ...row, data };
  };

  it("binds each through the live door, once, and leaves a bound row alone", async () => {
    registerProposalSessionBinder(bindProposalToStandingSession);
    await q(
      `insert into focus_sessions (id, user_id, goal, status, metadata)
       values ($1, $2, 'the work', 'active', '{}'::jsonb)`,
      [TARGET, USER]
    );
    const entity = "44444444-4444-4444-8444-444444444444";
    await seed(row(1), "focus_session", TARGET, AGENT, null);
    await seed(row(2), "entity", entity, AGENT, null);
    await seed(row(3), "entity", entity, null, null);
    await seed(row(4), "entity", entity, null, TARGET);

    // Batches of two: every row is reached.
    expect(await bindLegacyPendingProposals(2)).toEqual({
      scanned: 3,
      keptTarget: 1,
      bound: 2,
      skipped: 0,
      failed: 0,
    });

    const [care] = await careRows();
    expect(await read(row(1))).toEqual({
      session_id: TARGET,
      data: { title: "v" },
    });
    expect(await read(row(2))).toEqual({
      session_id: care!.id,
      data: {
        title: "v",
        sessionSource: "derived",
        sessionBoundBy: "agent-unsessioned",
      },
    });
    expect(await read(row(3))).toEqual({
      session_id: care!.id,
      data: {
        title: "v",
        sessionSource: "derived",
        sessionBoundBy: "system-scan",
      },
    });
    expect(await read(row(4))).toEqual({
      session_id: TARGET,
      data: { title: "v" },
    });

    expect(await bindLegacyPendingProposals()).toMatchObject({ scanned: 0 });
    expect(await careRows()).toHaveLength(1);
  });
});
