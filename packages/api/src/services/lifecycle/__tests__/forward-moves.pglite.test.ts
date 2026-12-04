/**
 * Forward status moves (founder, 4 Dec 2026, request 4520800f: "Couldn't
 * approve this request. Stale: the status moved meanwhile (expected 'fixing',
 * now 'fixed')"), through the REAL doors on PGlite: an agent files through
 * `moveStatus` (the real gate: an AI's move into done asks), a person moves
 * through `moveStatus`, and the approval runs the REAL `entity/transition`
 * executor, which replays through `moveStatus` → `applyStatusMove` and writes
 * the transition outbox.
 *
 *  1. moved FORWARD since, then approved: applies from where it stands, the
 *     transition's `from` is that status, and the person's forward move left
 *     the request pending (not expired as stale);
 *  2. moved back, moved to another branch, already at the target, or a
 *     target off the declared path: refused (CONFLICT), nothing written;
 *  3. an AI's move into done still asks;
 *  4. a second pending move from the same AI merges into ONE path request,
 *     the older one withdrawn as replaced (superseded, linked), never deleted;
 *     approving it walks each step, each its own transition;
 *  5. "Stop at" applies only the first step;
 *  6. Undo moves back over what the approval REALLY moved (the stamped
 *     `appliedMove`): to where it stood, or only the step "Stop at" took.
 *
 * Harness: as status-move-grant.pglite.test.ts (PGlite is one connection, so
 * transactions run inline; post-commit delivery is stubbed).
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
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
        // PGlite is ONE connection: a transaction reading the module `db`
        // deadlocks. Run the body on the same handle; atomicity is not under
        // test (as own-organise-real-doors.pglite.test.ts).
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
  await h.init();
  const sql = Object.assign(
    () => {
      throw new Error("tagged sql is not available in this suite");
    },
    {
      unsafe: async (text: string, params: unknown[] = []) =>
        (await h.client!.query(text, params)).rows,
    }
  );
  const EventRepository = actual.EventRepository as new (s: unknown) => {
    append: (e: unknown) => Promise<unknown>;
  };
  return {
    ...actual,
    db: await h.init(),
    getDb: async () => h.init(),
    eventRepository: new EventRepository(sql),
    sql,
    registerIdentitySignals: async () => undefined,
  };
});
vi.mock("../../agent-identity-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getAgentFocusProjectId: async () => null,
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  broadcastNotification: vi.fn(async () => undefined),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
  dispatchLifecycleTransition: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../../utils/ai-feedback-events.js", () => ({
  emitAiDecision: vi.fn(async () => undefined),
}));
vi.mock("../../focus-sessions/ensure-session-channel.js", () => ({
  ensureSessionChannel: vi.fn(async () => null),
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));
vi.mock("../../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn(async () => false),
}));

import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  db,
  eq,
  grantOfScope,
  proposals,
  runWithActingAgent,
  runWithCallingKey,
  runWithDerivedSession,
  runWithGrant,
} from "@synap/database";
import type { GrantScope } from "@synap/governance-policy/grants";
import { registerEntityTransitionExecutors } from "../../../routers/proposals/executors/entity-transition.js";
import { proposalExecRegistry } from "../../../routers/proposals/execution-registry.js";
import { planProposalRevert } from "../../../routers/proposals/revert.js";
import { moveStatus } from "../move-status.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

type ColumnLike = {
  name: string;
  primary: boolean;
  hasDefault: boolean;
  default: unknown;
  getSQLType(): string;
};

function defaultFor(c: ColumnLike, type: string): string {
  if (!c.hasDefault) return "";
  const d = c.default;
  if (type.endsWith("[]")) return " default '{}'";
  if (typeof d === "number" || typeof d === "boolean") return ` default ${d}`;
  if (typeof d === "string") return ` default '${d.replace(/'/g, "''")}'`;
  if (d && typeof d === "object" && !("queryChunks" in d)) {
    return ` default '${JSON.stringify(d).replace(/'/g, "''")}'::jsonb`;
  }
  if (type === "uuid") return " default gen_random_uuid()";
  if (type.startsWith("timestamp")) return " default now()";
  return "";
}

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = (cfg.columns as unknown as ColumnLike[]).map((c) => {
    const t = c.getSQLType();
    const isArray = t.endsWith("[]");
    const base = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const type = isArray && !base.endsWith("[]") ? `${base}[]` : base;
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${defaultFor(c, type)}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const migration = (f: string) =>
  readFileSync(
    fileURLToPath(
      new URL(`../../../../../database/migrations/${f}`, import.meta.url)
    ),
    "utf-8"
  );

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const USER = randomUUID();
const AGENT = randomUUID();
const KEY = randomUUID();
const FINDING_PROFILE = randomUUID();
const STATUS_DEF = randomUUID();
let WORK = "";

const GRANT: GrantScope = {
  permissions: ["entity.finding.read", "entity.finding.update"],
};

/** Inside the agent's key request: its grant, its agent, its session. */
const asAgent = <T>(fn: () => Promise<T>) =>
  runWithGrant(grantOfScope(GRANT), () =>
    runWithActingAgent(AGENT, () =>
      runWithCallingKey(KEY, () => runWithDerivedSession(WORK, fn))
    )
  );

async function seedFinding(status: string): Promise<string> {
  const id = randomUUID();
  const category = {
    open: "open",
    fixing: "active",
    fixed: "done",
    verified: "done",
  }[status];
  await q(
    `insert into entities (id, user_id, type, profile_id, title, workspace_id, status, status_category, properties, created_at, updated_at)
     values ($1, $2, 'finding', $3, 'Events reads hash all sessions', null, $4, $5, $6::jsonb, now(), now())`,
    [id, USER, FINDING_PROFILE, status, category, JSON.stringify({ status })]
  );
  return id;
}

const statusOf = async (id: string) =>
  (
    await q<{ status: string }>(`select status from entities where id = $1`, [
      id,
    ])
  ).rows[0]?.status;

/** The agent asks: it files through the move door, inside its key's request. */
const agentAsks = (entityId: string, to: string, expectedFrom: string) =>
  asAgent(() =>
    moveStatus({
      entityId,
      to,
      expectedFrom,
      actor: { kind: "agent", userId: USER, agentUserId: AGENT },
      sessionId: WORK,
    })
  );

/** The person moves it themselves. */
const personMoves = async (entityId: string, to: string) => {
  const res = await moveStatus({
    entityId,
    to,
    actor: { kind: "human", userId: USER },
  });
  expect(res.status, JSON.stringify(res)).toBe("moved");
};

const proposalOf = async (id: string) => {
  const [row] = await db.select().from(proposals).where(eq(proposals.id, id));
  return row!;
};

registerEntityTransitionExecutors();
const exec = proposalExecRegistry.resolve("entity/transition", "transition")!;

/** The person approves, through the real executor. */
const approve = async (proposalId: string, stopAt?: string) =>
  exec.execute({
    proposal: await proposalOf(proposalId),
    payload: null,
    userId: USER,
    input: { proposalId, ...(stopAt ? { stopAt } : {}) },
    ctx: {} as never,
    deps: {
      emitProposalReviewed: vi.fn(),
      reportProposalOutcome: vi.fn(),
    } as never,
  });

/**
 * The person undoes it: the revert planner reads the STORED row, then the
 * move goes back through the status door exactly as the `revert` procedure's
 * `move-status-back` branch does (`routers/proposals.ts`): compare-and-set on
 * what the move set, only while the thing still holds it.
 */
const undo = async (proposalId: string) => {
  const plan = planProposalRevert(await proposalOf(proposalId));
  if (plan.kind !== "move-status-back") return plan;
  if ((await statusOf(plan.entityId)) !== plan.movedTo) return plan;
  const res = await moveStatus({
    entityId: plan.entityId,
    role: plan.role,
    facetId: plan.facetId,
    expectedFrom: plan.movedTo,
    to: plan.restoreTo,
    actor: { kind: "human", userId: USER },
    reason: "Undo",
  });
  expect(res.status, JSON.stringify(res)).toBe("moved");
  return plan;
};

/** Every transition this thing's moves left, oldest first. */
const transitionsOf = async (entityId: string) =>
  (
    await q<{ transition: Record<string, unknown> }>(
      `select transition from lifecycle_transition_outbox
        where transition->>'entityId' = $1 order by created_at, transition->>'recordedAt'`,
      [entityId]
    )
  ).rows.map((r) => ({
    from: r.transition.from,
    to: r.transition.to,
    proposalId: r.transition.proposalId ?? null,
  }));

const proposed = (res: { status: string; proposalId?: string }) => {
  expect(res.status, JSON.stringify(res)).toBe("proposed");
  expect(typeof res.proposalId, JSON.stringify(res)).toBe("string");
  return res.proposalId as string;
};

beforeAll(async () => {
  await h.init();
  for (const value of Object.values(schema)) {
    if (value instanceof PgTable) {
      try {
        await h.client!.exec(ddlFor(value));
      } catch {
        // A table PGlite cannot express is not one these doors read.
      }
    }
  }
  await q(
    `insert into users (id, name, email, user_type) values ($1, 'Founder', 'f@x', 'human')`,
    [USER]
  );
  await q(
    `insert into users (id, name, email, user_type, agent_type, agent_metadata, created_by_user_id)
     values ($1, 'Agent', 'a@x', 'agent', 'claude-code', '{}'::jsonb, $2)`,
    [AGENT, USER]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints, created_at, updated_at)
     values ($1, 'finding', 'Finding', 'kind', 'system', 'pod', null, true, '{}'::jsonb, now(), now())`,
    [FINDING_PROFILE]
  );
  await q(
    `insert into property_defs (id, slug, value_type, constraints, created_at, updated_at)
     values ($1, 'status', 'enum', $2::jsonb, now(), now())`,
    [
      STATUS_DEF,
      JSON.stringify({
        // The finding lifecycle the founder hit (builder.yaml), with a pause.
        enumOptions: [
          { key: "open", label: "Open", category: "open" },
          { key: "fixing", label: "Fixing", category: "active" },
          { key: "on_hold", label: "On hold", category: "paused" },
          { key: "fixed", label: "Fixed", category: "done" },
          { key: "verified", label: "Verified", category: "done" },
          {
            key: "wont_fix",
            label: "Won't fix",
            category: "lost",
            humanOnly: true,
          },
        ],
      }),
    ]
  );
  await q(
    `insert into profile_properties (profile_id, property_def_id, is_lifecycle)
     values ($1, $2, true)`,
    [FINDING_PROFILE, STATUS_DEF]
  );
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    "delete from proposals; delete from events; delete from focus_sessions; delete from governance_rules where target_pattern = '@reversible';"
  );
  await h.client!.exec(migration("0282_governance_reversible_default.sql"));
  WORK = randomUUID();
  await q(
    `insert into focus_sessions
       (id, user_id, title, goal, status, origin, expected_outputs, criteria, metadata, agent_ids, started_at, created_at, updated_at)
     values ($1, $2, 'Work', 'Fix findings', 'active', 'agent',
             '[]'::jsonb, '[]'::jsonb, $3::jsonb, '{}', now(), now(), now())`,
    [WORK, USER, JSON.stringify({ clientKey: `key:${KEY}` })]
  );
});

describe("an AI's move into done still asks", () => {
  it("files a request, writes nothing", async () => {
    const f = await seedFinding("fixing");
    proposed(await agentAsks(f, "fixed", "fixing"));
    expect(await statusOf(f)).toBe("fixing");
    expect(await transitionsOf(f)).toEqual([]);
  });
});

describe("moved forward since, then approved", () => {
  it("applies from where it stands; the transition records that from", async () => {
    const f = await seedFinding("fixing");
    const ask = proposed(await agentAsks(f, "verified", "fixing"));
    await personMoves(f, "fixed");
    // Still answerable: the person's forward move did not make it stale.
    expect((await proposalOf(ask)).status).toBe("pending");

    const r = await approve(ask);
    expect(r).toMatchObject({ success: true, primaryId: f });
    expect(await statusOf(f)).toBe("verified");
    const moves = await transitionsOf(f);
    expect(moves.map(({ from, to }) => ({ from, to }))).toEqual([
      { from: "fixing", to: "fixed" },
      { from: "fixed", to: "verified" },
    ]);
    expect(moves[1]!.proposalId).toBe(ask);
    const approved = await proposalOf(ask);
    expect(approved.status).toBe("approved");
    // What it really moved, for Undo (`revert.ts`): from where it stood.
    expect(approved.data).toMatchObject({
      appliedMove: { from: "fixed", to: "verified" },
    });
  });
});

describe("a real conflict stays refused, nothing written", () => {
  const refused = async (
    from: string,
    to: string,
    meanwhile: string,
    reason: RegExp
  ) => {
    const f = await seedFinding(from);
    const ask = proposed(await agentAsks(f, to, from));
    await personMoves(f, meanwhile);
    await expect(approve(ask)).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringMatching(reason),
    });
    expect(await statusOf(f)).toBe(meanwhile);
    expect((await transitionsOf(f)).map((t) => t.to)).toEqual([meanwhile]);
  };

  it("moved back", () =>
    refused("fixed", "verified", "fixing", /moved back since/));

  it("moved to another branch (won't fix)", () =>
    refused("fixing", "verified", "wont_fix", /left this path/));

  it("already at the target", () =>
    refused("fixing", "fixed", "fixed", /already at or past/));

  it("a target off the declared path (won't fix is no step forward)", () =>
    refused("fixing", "wont_fix", "fixed", /declares no step forward/));
});

describe("successive moves from the same AI: one path request", () => {
  const twoAsks = async () => {
    const f = await seedFinding("fixing");
    const first = proposed(await agentAsks(f, "fixed", "fixing"));
    const second = proposed(await agentAsks(f, "verified", "fixing"));
    return { f, first, second };
  };

  it("merges into one request with its path; the older is marked replaced", async () => {
    const { f, first, second } = await twoAsks();
    expect(second).not.toBe(first);
    const older = await proposalOf(first);
    expect(older.status).toBe("withdrawn");
    expect(older.data).toMatchObject({
      supersededBy: second,
      ended: { reason: "superseded", supersededBy: second },
    });
    const newer = await proposalOf(second);
    expect(newer.status).toBe("pending");
    expect(
      (newer.data as { data: { path?: unknown; expectedFrom?: unknown } }).data
    ).toMatchObject({ expectedFrom: "fixing", path: ["fixed", "verified"] });
    expect(await statusOf(f)).toBe("fixing");
  });

  it("approved, it walks each step, each its own transition", async () => {
    const { f, second } = await twoAsks();
    await approve(second);
    expect(await statusOf(f)).toBe("verified");
    expect(await transitionsOf(f)).toEqual([
      { from: "fixing", to: "fixed", proposalId: second },
      { from: "fixed", to: "verified", proposalId: second },
    ]);
  });

  it("Stop at applies only the first step", async () => {
    const { f, second } = await twoAsks();
    await approve(second, "fixed");
    expect(await statusOf(f)).toBe("fixed");
    expect((await proposalOf(second)).data).toMatchObject({
      appliedMove: { from: "fixing", to: "fixed" },
    });
    expect(await transitionsOf(f)).toEqual([
      { from: "fixing", to: "fixed", proposalId: second },
    ]);
  });
});

describe("Undo moves back over what the approval really moved", () => {
  it("applied from where it stood: Undo returns there, not to the filed belief", async () => {
    const f = await seedFinding("fixing");
    const ask = proposed(await agentAsks(f, "verified", "fixing"));
    await personMoves(f, "fixed");
    await approve(ask);
    expect(await statusOf(f)).toBe("verified");

    expect(await undo(ask)).toMatchObject({
      kind: "move-status-back",
      movedTo: "verified",
      restoreTo: "fixed",
    });
    // The person's own move to Fixed stays; only the approval is undone.
    expect(await statusOf(f)).toBe("fixed");
  });

  it('after "Stop at", Undo reverts only the step it took', async () => {
    const f = await seedFinding("fixing");
    proposed(await agentAsks(f, "fixed", "fixing"));
    const ask = proposed(await agentAsks(f, "verified", "fixing"));
    await approve(ask, "fixed");
    expect(await statusOf(f)).toBe("fixed");

    expect(await undo(ask)).toMatchObject({
      movedTo: "fixed",
      restoreTo: "fixing",
    });
    expect(await statusOf(f)).toBe("fixing");
  });
});
