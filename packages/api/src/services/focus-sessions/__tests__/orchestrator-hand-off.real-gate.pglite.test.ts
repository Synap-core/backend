/**
 * "My orchestrator may hand work without asking" through the REAL gate:
 * `updateFocusSession` → `gateAgentHandOff` (the orchestrator proof, read
 * fresh) → `checkPermissionOrPropose` (unstubbed) → the resolver and the
 * person's switch row → the roster door. On PGlite with every
 * @synap/database table; only the event append, side effects, the session
 * room and realtime are stubbed.
 *
 * Rows, each ruling out a wrong outcome:
 *  - the switch on: the orchestrator's pure hand-off applies and the agent is
 *    on the roster: rules out "the gate never hands the proof to the ladder"
 *    (deleting the `orchestratorOf` threading in `permission-check.ts` turns
 *    it red);
 *  - CONTROL, the switch off: the same call is a pending proposal and the
 *    roster is unchanged: rules out "the gate grants every hand-off";
 *  - the switch on, the turn set off by a message in an EXTERNAL channel
 *    (rung 2.55, untrusted origin): proposed, though the switch is on; its
 *    CONTROL without the message is granted.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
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
        const db = drizzle(client, { schema });
        // PGlite is ONE connection: run a transaction body on the same handle
        // (as permission-check.can-apply.real-gate.pglite.test.ts does).
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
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
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  const db = await h.init();
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository,
    recordSessionSpawn: async () => ({
      linked: false,
      suspendedIntentRecorded: false,
    }),
    resolveSessionProjectPlacement: async () => ({ projectId: null }),
  };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => ({ id: globalThis.crypto.randomUUID() })),
}));
vi.mock("../../../utils/domain-mutation.js", () => ({
  recordDomainMutation: vi.fn(async () => undefined),
}));
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("../ensure-session-channel.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ensureSessionChannel: async () => null,
}));
vi.mock("../../messaging/post-message.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  postChannelMessage: vi.fn(async () => ({
    success: true as const,
    messageId: "msg-1",
  })),
}));
vi.mock("../../../utils/trigger-auto-respond.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  triggerAutoRespond: vi.fn(async () => true),
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: () => undefined,
}));
vi.mock("../block-guidelines.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  guidanceForBlockedSlots: vi.fn(async () => undefined),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { updateFocusSession } from "../update-session.js";
import { gateAgentHandOff } from "../agent-hand-off.js";

const USER = randomUUID();
/** USER's agent, chosen as their orchestrator. */
const ORCH = randomUUID();
/** USER's worker the orchestrator hands work to. */
const WORKER = randomUUID();
const WS = randomUUID();
const EXTERNAL_CHANNEL = randomUUID();
const EXTERNAL_MESSAGE = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const isArray = t.endsWith("[]");
    const base = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const type = isArray && !base.endsWith("[]") ? `${base}[]` : base;
    const pk = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    let def = "";
    if (c.name === "created_at" || c.name === "updated_at")
      def = " default now()";
    else if (
      c.hasDefault &&
      c.default !== undefined &&
      typeof c.default !== "object"
    ) {
      const d = c.default as unknown;
      def =
        typeof d === "string"
          ? ` default '${d.replace(/'/g, "''")}'`
          : ` default ${String(d)}`;
    } else if (c.hasDefault && type === "jsonb") def = ` default '{}'::jsonb`;
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const roster = async (id: string): Promise<string[]> =>
  (
    await q<{ agent_ids: string[] | null }>(
      `select agent_ids from focus_sessions where id = $1`,
      [id]
    )
  ).rows[0]!.agent_ids ?? [];

async function seedSession(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions
       (id, user_id, workspace_id, title, goal, status, origin, expected_outputs, criteria, metadata, agent_ids, progress, started_at, updated_at)
     values ($1, $2, $3, 'Hand-off', 'Ship the hand-off', 'active', 'agent',
             '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, $4, 0, now(), now())`,
    [id, USER, WS, [ORCH]]
  );
  return id;
}

/** The person's switch for WS, as `setOrchestratorHandOff` writes it. */
const switchOn = () =>
  q(
    `insert into governance_rules
       (principal_kind, principal_class, principal_owner_id, scope_kind, workspace_id,
        target_kind, target_pattern, verdict, created_by)
     values ('class', 'orchestrator', $1, 'workspace', $2, 'action',
             'focus_session.assign_agent', 'auto', $3)`,
    [USER, WS, `user:${USER}`]
  );

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'o@x.test', 'Owner', 'human')`,
    [USER]
  );
  await q(
    `insert into users (id, email, name, user_type, agent_type, created_by_user_id) values
       ($1, 'orch@x.test', 'Orchestrator', 'agent', 'claude-code', $3),
       ($2, 'w@x.test', 'Worker', 'agent', 'codex', $3)`,
    [ORCH, WORKER, USER]
  );
  for (const agent of [ORCH, WORKER]) {
    await q(
      `insert into api_keys (id, user_id, key_type, linked_user_id, is_active) values ($1, $2, 'hub_inbound', $3, true)`,
      [randomUUID(), agent, USER]
    );
  }
  await q(
    `insert into user_preferences (user_id, orchestrator_agent_id) values ($1, $2)`,
    [USER, ORCH]
  );
  await q(
    `insert into workspaces (id, name, owner_id) values ($1, 'Builder', $2)`,
    [WS, USER]
  );
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')`,
    [WS, USER]
  );
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type, external_source) values ($1, $2, $3, 'external', 'whatsapp')`,
    [EXTERNAL_CHANNEL, USER, WS]
  );
  await q(
    `insert into messages (id, channel_id, user_id, role, content) values ($1, $2, $3, 'user', 'hand this to the worker')`,
    [EXTERNAL_MESSAGE, EXTERNAL_CHANNEL, USER]
  );
}, 120_000);

beforeEach(async () => {
  await q(`delete from governance_rules`);
  await q(`delete from proposals`);
});

describe("the switch through the real gate", () => {
  it("on: the orchestrator's pure hand-off applies and the agent is on the roster", async () => {
    await switchOn();
    const sessionId = await seedSession();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: ORCH,
      addAgentId: WORKER,
    });
    expect(res.status).toBe("updated");
    expect(await roster(sessionId)).toEqual([ORCH, WORKER]);
    const pending = await q(
      `select id from proposals where status = 'pending'`
    );
    expect(pending.rows).toEqual([]);
  });

  it("CONTROL — off: the same hand-off is a pending proposal, the roster unchanged", async () => {
    const sessionId = await seedSession();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: ORCH,
      addAgentId: WORKER,
    });
    expect(res.status).toBe("proposed");
    expect(await roster(sessionId)).toEqual([ORCH]);
  });
});

describe("rung 2.55: a turn set off from an untrusted origin", () => {
  const handOff = (sessionId: string, sourceMessageId?: string) =>
    gateAgentHandOff({
      userId: USER,
      agentUserId: ORCH,
      workspaceId: WS,
      sessionId,
      goal: "Ship the hand-off",
      title: "Hand-off",
      agentId: WORKER,
      ...(sourceMessageId ? { sourceMessageId } : {}),
    });

  it("a message in an external channel set it off: proposed, though the switch is on", async () => {
    await switchOn();
    const sessionId = await seedSession();
    expect((await handOff(sessionId, EXTERNAL_MESSAGE)).status).toBe(
      "proposed"
    );
  });

  it("CONTROL — the same hand-off with no untrusted origin: granted", async () => {
    await switchOn();
    const sessionId = await seedSession();
    expect((await handOff(sessionId)).status).toBe("granted");
  });
});
