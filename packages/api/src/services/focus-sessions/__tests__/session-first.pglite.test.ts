/**
 * Session-first attribution, driven through the REAL doors on PGlite.
 *
 * Real: `resolveWorkSession` (the one attach resolver), the receipt packager
 * `resolveOrCreateAgentProposalSession` + `findClientSession` (their own
 * `client-pg` is pinned to the same PGlite), `createFocusSession` (twin lock,
 * adoption, template matching), `matchSessionTemplate` over the access layer.
 * Every table is generated from the Drizzle definitions.
 *
 * Stubbed, and why:
 *  - `checkPermissionOrPropose` — the governance ladder has its own suites;
 *    here it answers "allowed" so the create path runs to the insert.
 *  - channel mint / realtime emit / block guidance — side effects with their
 *    own suites.
 *
 * NOT covered: true cross-connection lock contention. PGlite is ONE
 * connection and serializes transactions, so the concurrency rows prove the
 * re-check UNDER the lock (both callers pass the unlocked pre-check; only the
 * locked re-check keeps the second from inserting) — not Postgres' lock wait.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { eventOutboxDedupeIndexDdl } from "../../../__tests__/pglite-ddl.js";
import { randomUUID } from "node:crypto";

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
/** Set to make the CLIENT-binding read fail, so its catch path is testable. */
const { clientReadFails } = vi.hoisted(() => ({
  clientReadFails: { on: false },
}));
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const realFind = actual.findClientSession as (...a: unknown[]) => unknown;
  return {
    ...actual,
    db: await h.init(),
    getDb: async () => h.init(),
    findClientSession: (...args: unknown[]) => {
      if (clientReadFails.on) throw new Error("client session read failed");
      return realFind(...args);
    },
  };
});
const { permSpy } = vi.hoisted(() => ({
  permSpy: vi.fn(
    async (_args: { data: Record<string, unknown> }) =>
      ({}) as Record<string, unknown>
  ),
}));
vi.mock("../../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: permSpy,
  proposedMessageFor: (_t: unknown, fallback: string) => fallback,
  // The membrane's membership check, asked by the space ladder: the agent
  // here is a member of no space, so the ladder places nothing.
  gateAdmitsWorkspace: async () => false,
}));
vi.mock("../ensure-session-channel.js", () => ({
  ensureSessionChannel: vi.fn(async () => null),
}));
vi.mock("../../../utils/domain-event-bridge.js", () => ({
  emitHubRealtimeEvent: vi.fn(),
}));
vi.mock("../block-guidelines.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  guidanceForBlockedSlots: vi.fn(async () => undefined),
}));
const { matchSpy } = vi.hoisted(() => ({ matchSpy: vi.fn() }));
vi.mock("../match-session-template.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../match-session-template.js")>();
  return {
    ...actual,
    matchSessionTemplate: (
      ...args: Parameters<typeof actual.matchSessionTemplate>
    ) => {
      matchSpy(...args);
      return actual.matchSessionTemplate(args[0]);
    },
  };
});

import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  resolveOrCreateAgentProposalSession,
  runWithClientKey,
  clientKeyForApiKey,
} from "@synap/database";
import {
  getAgentFocusProjectId,
  getAgentFocusWorkspaceId,
  setAgentFocusProject,
  setAgentFocusWorkspace,
} from "../../agent-identity-service.js";
import { buildDerivedSessionTitle } from "@synap-core/types/focus-sessions";
import { resolveWorkSession } from "../resolve-work-session.js";
import { createFocusSession } from "../create-session.js";
import { matchSessionTemplate } from "../match-session-template.js";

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
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${defaultFor(c, type)}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const USER = "user-1";
const AGENT = "agent-1";
/**
 * A "client" is a CONVERSATION: two conversations sharing ONE agent key `K`
 * (every Claude Code tab on a machine shares the `synap init` key).
 */
const CONV_A = "key:K|conv:A";
const CONV_B = "key:K|conv:B";

async function session(opts: {
  goal?: string;
  status?: string;
  metadata?: Record<string, unknown>;
  origin?: string;
  updatedMinutesAgo?: number;
  projectId?: string | null;
}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, status, origin, metadata, started_at, updated_at, project_id)
     values ($1, $2, $3, $4, $5, $6::jsonb, now(), now() - ($7::int * interval '1 minute'), $8)`,
    [
      id,
      USER,
      opts.goal ?? "Some work",
      opts.status ?? "active",
      opts.origin ?? "human",
      JSON.stringify(opts.metadata ?? {}),
      opts.updatedMinutesAgo ?? 0,
      opts.projectId ?? null,
    ]
  );
  return id;
}

async function rows() {
  return (
    await q<{
      id: string;
      goal: string;
      title: string | null;
      metadata: Record<string, unknown>;
      playbook_id: string | null;
      criteria: unknown;
    }>(
      `select id, goal, title, metadata, playbook_id, criteria from focus_sessions where user_id = $1 order by started_at`,
      [USER]
    )
  ).rows;
}

beforeAll(async () => {
  await h.init();
  for (const value of Object.values(schema)) {
    if (value instanceof PgTable) {
      try {
        await h.client!.exec(ddlFor(value));
      } catch {
        // A table whose DDL PGlite cannot express is not one these doors read.
      }
    }
  }
  await h.client!.exec(eventOutboxDedupeIndexDdl());
  // A KNOWN principal (Sites W2 S2): an id with no `users` row is an unknown
  // principal and reads no pod-level row (pod-wide globals, pod-visible
  // workspaces) — `podReaderWhere`. Nor does a person with no seat, so this
  // fixture's people are pod members.
  await h.client!.exec(
    `insert into users (id, email) values ('${USER}', '${USER}@example.test')`
  );
  await h.client!.exec(
    `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), '${USER}', 'member')`
  );
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    "delete from focus_sessions; delete from proposals; delete from playbooks; delete from playbook_runs; delete from workspaces;"
  );
  matchSpy.mockClear();
  permSpy.mockClear();
  permSpy.mockImplementation(async () => ({}));
});

const receipt = (clientKey: string, goal: string) =>
  resolveOrCreateAgentProposalSession({
    userId: USER,
    agentUserId: AGENT,
    goal,
    title: "Agent changes",
    clientKey,
    stableCorrelation: false,
  });

describe("receipts group by CLIENT, not by the per-write goal", () => {
  it("one client, two different writes → ONE receipt, marked and named", async () => {
    const a = await receipt("key:A", "Create task Buy milk");
    const b = await receipt("key:A", "Update person Ada");
    expect(a).toBeTruthy();
    expect(b).toBe(a);
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0].metadata).toMatchObject({
      kind: "agent-proposal-package",
      autoOpened: true,
      clientKey: "key:A",
    });
    expect(all[0].title).toBe("Agent changes");
  });

  it("two clients → two receipts, never each other's", async () => {
    const a = await receipt("key:A", "Create task Buy milk");
    const b = await receipt("key:B", "Create task Buy milk");
    expect(a).not.toBe(b);
    expect(await rows()).toHaveLength(2);
  });

  it("an auto-opened receipt idle past the window is not reused", async () => {
    const old = await session({
      goal: "old",
      origin: "agent",
      metadata: {
        kind: "agent-proposal-package",
        autoOpened: true,
        clientKey: "key:A",
      },
      updatedMinutesAgo: 3 * 60,
    });
    const fresh = await receipt("key:A", "new write");
    expect(fresh).not.toBe(old);
  });

  it("concurrent first writes from one client open ONE receipt", async () => {
    const [a, b] = await Promise.all([
      receipt("key:A", "write one"),
      receipt("key:A", "write two"),
    ]);
    expect(a).toBe(b);
    expect(await rows()).toHaveLength(1);
  });

  // Live 2026-10-20: an agent's first write of the day touched the ARCHIVED
  // "Radar" space, the auto-open stamped the receipt into Radar, and every
  // later write of that conversation was filed under a session in an archived
  // space. The receipt is a grouping, not a placement: an archived space is
  // never stamped on a new one (pod-level instead); a live space still is.
  it("an auto-opened receipt never lands in an ARCHIVED space; a live one keeps its space", async () => {
    const archived = randomUUID();
    const live = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, archived_at) values ($1, 'Radar', $3, '2026-10-11T18:22:22Z'), ($2, 'Ecosystem', $3, null)`,
      [archived, live, USER]
    );
    const inArchived = await resolveOrCreateAgentProposalSession({
      userId: USER,
      agentUserId: AGENT,
      goal: "Move items out of Radar",
      clientKey: "key:ARCH",
      workspaceId: archived,
      stableCorrelation: false,
    });
    const inLive = await resolveOrCreateAgentProposalSession({
      userId: USER,
      agentUserId: AGENT,
      goal: "Create company",
      clientKey: "key:LIVE",
      workspaceId: live,
      stableCorrelation: false,
    });
    const ws = async (id: string | null) =>
      (
        await q<{ workspace_id: string | null }>(
          `select workspace_id from focus_sessions where id = $1`,
          [id]
        )
      ).rows[0]?.workspace_id;
    expect(inArchived).toBeTruthy();
    expect(await ws(inArchived)).toBeNull();
    expect(await ws(inLive)).toBe(live);
  });

  it("the client key comes from the request context when not passed", async () => {
    const a = await runWithClientKey("key:CTX", () =>
      resolveOrCreateAgentProposalSession({
        userId: USER,
        agentUserId: AGENT,
        goal: "x",
      })
    );
    const [row] = await rows();
    expect(row.id).toBe(a);
    expect(row.metadata.clientKey).toBe("key:CTX");
  });
});

/**
 * B4 (2026-10-21): a receipt is the pod's GUESS, so it splits where the work's
 * project changes; a session the client STARTED never splits. Live, one
 * receipt held 142 writes across six spaces and was then adopted whole.
 */
describe("receipts split by project; started sessions never do (B4)", () => {
  const P1 = "11111111-1111-4111-8111-111111111111";
  const P2 = "22222222-2222-4222-8222-222222222222";
  const receiptIn = (clientKey: string, projectId: string | null) =>
    resolveOrCreateAgentProposalSession({
      userId: USER,
      agentUserId: AGENT,
      goal: "a write",
      clientKey,
      projectId,
      stableCorrelation: false,
    });

  it("one conversation, two projects → two receipts; back to the first → the first", async () => {
    const a = await receiptIn(CONV_A, P1);
    const b = await receiptIn(CONV_A, P2);
    const none = await receiptIn(CONV_A, null);
    expect(new Set([a, b, none]).size).toBe(3);
    expect(await receiptIn(CONV_A, P1)).toBe(a);
    const byId = new Map(
      (
        await q<{ id: string; project_id: string | null }>(
          `select id, project_id from focus_sessions`
        )
      ).rows.map((r) => [r.id, r.project_id])
    );
    expect(byId.get(a!)).toBe(P1);
    expect(byId.get(b!)).toBe(P2);
    expect(byId.get(none!)).toBeNull();
  });

  it("a session the conversation STARTED takes every project's write — never split", async () => {
    const started = await session({
      origin: "agent",
      metadata: { clientKey: CONV_A },
      projectId: P1,
    });
    expect(await receiptIn(CONV_A, P2)).toBe(started);
    expect(await receiptIn(CONV_A, null)).toBe(started);
    expect(await rows()).toHaveLength(1);
  });

  it("start_session adopts ONLY the receipt of its own project", async () => {
    const r1 = await receiptIn(CONV_A, P1);
    const r2 = await receiptIn(CONV_A, P2);
    const result = await createFocusSession({
      userId: USER,
      agentUserId: AGENT,
      title: "P2 work",
      goal: "Ship the P2 thing",
      projectId: P2,
      clientKey: CONV_A,
    });
    if (result.status !== "created") throw new Error(result.status);
    expect(result.adopted).toBe(true);
    expect(result.session.id).toBe(r2);
    // The other project's writes stay in their own receipt.
    const other = (await rows()).find((r) => r.id === r1)!;
    expect(other.metadata).toMatchObject({
      kind: "agent-proposal-package",
      autoOpened: true,
    });
  });

  it("CONTROL — a start with no matching receipt adopts nothing", async () => {
    await receiptIn(CONV_A, P1);
    const result = await createFocusSession({
      userId: USER,
      agentUserId: AGENT,
      title: "Other",
      goal: "Something in P2",
      projectId: P2,
      clientKey: CONV_A,
    });
    if (result.status !== "created") throw new Error(result.status);
    expect(result.adopted).toBeUndefined();
    expect(await rows()).toHaveLength(2);
  });

  it("the attribution read hands the MCP door the receipt's project (the gate re-keys by it)", async () => {
    await receiptIn(CONV_A, P1);
    const r = await resolveWorkSession({ userId: USER, clientKey: CONV_A });
    expect(r).toMatchObject({
      source: "client",
      autoOpened: true,
      receiptProjectId: P1,
    });
  });
});

describe("the open-sessions count is exact and recent (B4 e)", () => {
  it("counts every unclaimed work session touched in 24 h — never stops at 10", async () => {
    for (let i = 0; i < 12; i++) {
      await session({ origin: "human", goal: `work ${i}` });
    }
    const r = await resolveWorkSession({ userId: USER, clientKey: CONV_A });
    expect(r).toMatchObject({ source: "none", unclaimedOpenCount: 12 });
  });

  it("sessions untouched for a day are not counted, and never guessed", async () => {
    const live = await session({ origin: "human", goal: "today" });
    await session({
      origin: "human",
      goal: "stale 1",
      updatedMinutesAgo: 30 * 60,
    });
    await session({
      origin: "human",
      goal: "stale 2",
      updatedMinutesAgo: 30 * 60,
    });
    const r = await resolveWorkSession({ userId: USER, clientKey: CONV_A });
    expect(r).toMatchObject({
      sessionId: live,
      source: "unclaimed",
      unclaimedOpenCount: 1,
    });
  });
});

describe("resolveWorkSession precedence", () => {
  it("two clients, each with its own open session → each resolves to its own", async () => {
    const mine = await session({
      origin: "agent",
      metadata: { clientKey: CONV_A },
    });
    const theirs = await session({
      origin: "agent",
      metadata: { clientKey: CONV_B },
    });
    expect(
      (await resolveWorkSession({ userId: USER, clientKey: CONV_A })).sessionId
    ).toBe(mine);
    expect(
      (await resolveWorkSession({ userId: USER, clientKey: CONV_B })).sessionId
    ).toBe(theirs);
  });

  it("unbound client + ONE unclaimed open work session → that one", async () => {
    const human = await session({ origin: "human" });
    await session({ origin: "agent", metadata: { clientKey: CONV_B } });
    const r = await resolveWorkSession({ userId: USER, clientKey: CONV_A });
    expect(r).toMatchObject({
      sessionId: human,
      source: "unclaimed",
      unclaimedOpenCount: 1,
    });
  });

  it("unbound client + TWO unclaimed open work sessions → no guess", async () => {
    await session({ origin: "human", goal: "one" });
    await session({ origin: "human", goal: "two" });
    const r = await resolveWorkSession({ userId: USER, clientKey: CONV_A });
    expect(r.sessionId).toBeUndefined();
    expect(r).toMatchObject({ source: "none", unclaimedOpenCount: 2 });
  });

  it("a FAILED client-binding read resolves to none — never another client's session", async () => {
    // A failed read is not "this client has no session". Falling through to
    // the unclaimed rung would file the write into a session that is not the
    // caller's — the cross-client mis-attribution this door exists to end.
    await session({
      origin: "human",
      goal: "someone else's only open session",
    });
    clientReadFails.on = true;
    try {
      const r = await resolveWorkSession({ userId: USER, clientKey: CONV_A });
      expect(r.sessionId).toBeUndefined();
      expect(r).toMatchObject({ source: "none", unclaimedOpenCount: null });
    } finally {
      clientReadFails.on = false;
    }
  });

  it("an explicit, owned handle wins over the client's own session", async () => {
    await session({ origin: "agent", metadata: { clientKey: CONV_A } });
    const named = await session({ origin: "human", goal: "named" });
    const r = await resolveWorkSession({
      userId: USER,
      clientKey: CONV_A,
      explicitSessionId: named,
    });
    expect(r).toMatchObject({ sessionId: named, source: "explicit" });
  });
});

// A2 (plan a640c5bb): one conversation's sub-agents share its client key, so a
// write with no sessionId used to land in the newest session that key started
// (live: a lead's capture filed into a sibling lane's session). Several started
// and open ⇒ nothing is guessed: the door lists them, the gate files into the
// client's receipt.
describe("several sessions one conversation started → no guess (A2)", () => {
  async function twoStarted() {
    const older = await session({
      origin: "agent",
      goal: "Lane one",
      metadata: { clientKey: CONV_A },
    });
    const newer = await session({
      origin: "agent",
      goal: "Lane two",
      metadata: { clientKey: CONV_A },
    });
    return [older, newer];
  }

  it("the door resolves none and lists both as candidates — never the newest, never rung 3", async () => {
    const started = await twoStarted();
    // One unclaimed session the person is in: rung 3 must not take it either.
    await session({ origin: "human", goal: "the person's" });
    const r = await resolveWorkSession({ userId: USER, clientKey: CONV_A });
    expect(r.sessionId).toBeUndefined();
    expect(r.source).toBe("none");
    expect(r.clientSessions?.count).toBe(2);
    expect(r.clientSessions?.sessions.map((x) => x.id).sort()).toEqual(
      [...started].sort()
    );
  });

  it("the gate files the write into a receipt of its own, not into either session", async () => {
    const started = await twoStarted();
    const filed = await receipt(CONV_A, "Update playbook");
    expect(filed).toBeTruthy();
    expect(started).not.toContain(filed);
    const row = (await rows()).find((r) => r.id === filed)!;
    expect(row.metadata).toMatchObject({
      kind: "agent-proposal-package",
      autoOpened: true,
      clientKey: CONV_A,
    });
    // The next write of the same stretch joins that receipt (one, not N).
    expect(await receipt(CONV_A, "Define kind")).toBe(filed);
  });

  it("CONTROL — one started session still takes the write, at the door and the gate", async () => {
    const only = await session({
      origin: "agent",
      metadata: { clientKey: CONV_A },
    });
    expect(
      await resolveWorkSession({ userId: USER, clientKey: CONV_A })
    ).toMatchObject({ sessionId: only, source: "client" });
    expect(await receipt(CONV_A, "Update playbook")).toBe(only);
  });

  it("CONTROL — another conversation's started session never counts toward several", async () => {
    const mine = await session({
      origin: "agent",
      metadata: { clientKey: CONV_A },
    });
    await session({ origin: "agent", metadata: { clientKey: CONV_B } });
    expect(
      (await resolveWorkSession({ userId: USER, clientKey: CONV_A })).sessionId
    ).toBe(mine);
    expect(await receipt(CONV_A, "Update playbook")).toBe(mine);
  });
});

describe("start_session adopts the auto-opened session (never a duplicate)", () => {
  it("auto-open then start → adopted, ONE row, no longer a receipt", async () => {
    const auto = await receipt(CONV_A, "Create task Buy milk");
    const result = await createFocusSession({
      userId: USER,
      agentUserId: AGENT,
      title: "Grocery run",
      goal: "Plan the week's groceries",
      clientKey: CONV_A,
    });
    expect(result.status).toBe("created");
    if (result.status !== "created") return;
    expect(result.adopted).toBe(true);
    expect(result.session.id).toBe(auto);
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0].goal).toBe("Plan the week's groceries");
    expect(all[0].metadata.kind).toBeUndefined();
    expect(all[0].metadata.autoOpened).toBeUndefined();
    expect(all[0].metadata).toMatchObject({
      clientKey: CONV_A,
      titleSource: "agent",
    });
  });

  it("adoption DROPS the receipt's derived name — it described other writes", async () => {
    // Live 2026-09-20: a research session was adopted onto a receipt and kept
    // "[dogfood] the Research pack is enabled…", the name of the write that
    // opened it. With no explicit title the derived name goes, replaced by one
    // derived from the NEW goal (no session is stored nameless) — still
    // `derived`, so the titler may improve it.
    const auto = await receipt(
      CONV_A,
      "Create knowledge The Research pack is enabled"
    );
    const before = (await rows())[0];
    expect(before.title).toBeTruthy();
    const result = await createFocusSession({
      userId: USER,
      agentUserId: AGENT,
      goal: "Research competitor Notion and compare them to us",
      clientKey: CONV_A,
    });
    if (result.status !== "created") throw new Error(result.status);
    expect(result.session.id).toBe(auto);
    expect(result.session.title).not.toBe(before.title);
    expect(result.session.title).toBe(
      buildDerivedSessionTitle({
        kind: "goal",
        goal: "Research competitor Notion and compare them to us",
      })
    );
    expect(result.session.metadata).toMatchObject({ titleSource: "derived" });
  });

  it("create says back an ask it dropped on a slot that is not the person's (warnings[])", async () => {
    const result = await createFocusSession({
      userId: USER,
      agentUserId: AGENT,
      title: "Ask drop at birth",
      goal: "Declare one human ask and one agent slot carrying an ask",
      forceCreate: true,
      expectedOutputs: [
        {
          kind: "decision",
          label: "Ship it?",
          owner: "human",
          blockedReason: "decision",
          why: "Only the person can ship",
          ask: { mode: "confirm", prompt: "Ship it?" },
        },
        {
          kind: "report",
          label: "Agent report",
          ask: { mode: "confirm", prompt: "dropped" },
        },
      ] as never,
    });
    if (result.status !== "created") throw new Error(result.status);
    const slots = result.session.expectedOutputs as Array<{
      label: string;
      ask?: unknown;
    }>;
    expect(slots.find((o) => o.label === "Ship it?")?.ask).toBeDefined();
    expect(slots.find((o) => o.label === "Agent report")?.ask).toBeUndefined();
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings?.[0]).toContain("Agent report");
  });

  it("adoption KEEPS a name a person or agent chose", async () => {
    const auto = await receipt(CONV_A, "Create task Buy milk");
    await q(
      `update focus_sessions set title = $2, metadata = metadata || '{"titleSource":"human"}'::jsonb where id = $1`,
      [auto, "Groceries, named by me"]
    );
    const result = await createFocusSession({
      userId: USER,
      agentUserId: AGENT,
      goal: "Plan the week's groceries",
      clientKey: CONV_A,
    });
    if (result.status !== "created") throw new Error(result.status);
    expect(result.session.title).toBe("Groceries, named by me");
    expect(result.session.metadata).toMatchObject({ titleSource: "human" });
  });

  it("adoptAutoOpened:false (a track step) leaves the earlier writes where they were, and later writes land on the new session", async () => {
    // Live 2026-10-11: a step session adopted the receipt holding a proposal
    // to start ANOTHER track, so that proposal showed under the wrong step.
    const auto = await receipt(CONV_A, "Create track Orchestrated work");
    const result = await createFocusSession({
      userId: USER,
      agentUserId: AGENT,
      title: "Decide",
      goal: "Write the phased plan",
      clientKey: CONV_A,
      adoptAutoOpened: false,
    });
    if (result.status !== "created") throw new Error(result.status);
    expect(result.adopted).toBeUndefined();
    expect(result.session.id).not.toBe(auto);
    const all = await rows();
    expect(all).toHaveLength(2);
    expect(all.find((r) => r.id === auto)?.metadata.autoOpened).toBe(true);
    // The started session outranks the auto-opened one for this client.
    expect(await receipt(CONV_A, "Create document Plan")).toBe(
      result.session.id
    );
  });

  it("another client's auto-opened session is never adopted", async () => {
    const other = await receipt(CONV_B, "Create task");
    const result = await createFocusSession({
      userId: USER,
      agentUserId: AGENT,
      goal: "My own work",
      clientKey: CONV_A,
    });
    if (result.status !== "created") throw new Error(result.status);
    expect(result.adopted).toBeUndefined();
    expect(result.session.id).not.toBe(other);
    expect(result.session.metadata).toMatchObject({ clientKey: CONV_A });
  });
});

describe("the CONVERSATION is the client, not the key (founder rule, 2026-09-28)", () => {
  // Live defect: every Claude Code tab authenticates with the same `synap init`
  // key, so a key-only client filed one conversation's writes into the session
  // another conversation had started (670f401a). Two AIs may share a session
  // only DELIBERATELY — by naming it.
  const KEY_ONLY = "key:K";

  it("two conversations on one key → two separate auto-opened sessions", async () => {
    const a = await receipt(CONV_A, "Create task Buy milk");
    const b = await receipt(CONV_B, "Create task Buy milk");
    expect(a).toBeTruthy();
    expect(b).not.toBe(a);
    expect(
      (await resolveWorkSession({ userId: USER, clientKey: CONV_A })).sessionId
    ).toBe(a);
    expect(
      (await resolveWorkSession({ userId: USER, clientKey: CONV_B })).sessionId
    ).toBe(b);
  });

  it("the request door composes key + MCP conversation id into the client", async () => {
    const inConv = (conv: string | undefined) =>
      runWithClientKey(clientKeyForApiKey({ id: "K" }, conv), () =>
        resolveOrCreateAgentProposalSession({
          userId: USER,
          agentUserId: AGENT,
          goal: "write",
        })
      );
    const a = await inConv("mcp-session-a");
    const b = await inConv("mcp-session-b");
    expect(b).not.toBe(a);
    const keys = (await rows()).map((r) => r.metadata.clientKey).sort();
    expect(keys).toEqual([
      "key:K|conv:mcp-session-a",
      "key:K|conv:mcp-session-b",
    ]);
    // A value outside visible ASCII is no conversation id, never a key part:
    // the request is its own per-call run (D1).
    expect(clientKeyForApiKey({ id: "K" }, "bad id")).toMatch(
      /^key:K\|call:[0-9a-f-]{36}$/
    );
    // The IS: no named run ⇒ no client (it groups by channel); a named run
    // (W-A4) ⇒ its own client, never `key:` (an external client).
    expect(clientKeyForApiKey({ id: "K", keyType: "is_internal" })).toBe(
      undefined
    );
    expect(clientKeyForApiKey({ id: "K", keyType: "is_internal" }, "c")).toBe(
      "is:K|conv:c"
    );
  });

  it("a session conversation A STARTED is never joined by conversation B on the same key", async () => {
    const started = await createFocusSession({
      userId: USER,
      agentUserId: AGENT,
      goal: "A's own work",
      clientKey: CONV_A,
    });
    if (started.status !== "created") throw new Error(started.status);
    const r = await resolveWorkSession({ userId: USER, clientKey: CONV_B });
    expect(r.sessionId).toBeUndefined();
    expect(r.source).toBe("none");
    // …and B's first write opens B's own session, not A's.
    const bWrite = await receipt(CONV_B, "Create note");
    expect(bWrite).not.toBe(started.session.id);
  });

  it("an explicit sessionId joins another conversation's session — deliberate sharing", async () => {
    const started = await createFocusSession({
      userId: USER,
      agentUserId: AGENT,
      goal: "Shared on purpose",
      clientKey: CONV_A,
    });
    if (started.status !== "created") throw new Error(started.status);
    const r = await resolveWorkSession({
      userId: USER,
      clientKey: CONV_B,
      explicitSessionId: started.session.id,
    });
    expect(r).toMatchObject({
      sessionId: started.session.id,
      source: "explicit",
    });
  });

  describe("no conversation id → option A", () => {
    it("a session STARTED under the bare key is not joined without naming it", async () => {
      const started = await session({
        origin: "agent",
        goal: "started by some conversation on K",
        metadata: { clientKey: KEY_ONLY },
      });
      const r = await resolveWorkSession({ userId: USER, clientKey: KEY_ONLY });
      expect(r.sessionId).toBeUndefined();
      // The packager opens the key's OWN auto session instead.
      const w = await receipt(KEY_ONLY, "Create task");
      expect(w).not.toBe(started);
      expect((await rows()).find((x) => x.id === w)?.metadata).toMatchObject({
        autoOpened: true,
        clientKey: KEY_ONLY,
      });
    });

    it("the key's own AUTO-OPENED session is still joined", async () => {
      const auto = await receipt(KEY_ONLY, "Create task");
      const r = await resolveWorkSession({ userId: USER, clientKey: KEY_ONLY });
      expect(r).toMatchObject({
        sessionId: auto,
        source: "client",
        autoOpened: true,
      });
    });

    it("never guesses the person's one unclaimed session (rung 3 is skipped)", async () => {
      await session({ origin: "human", goal: "the person's only session" });
      const r = await resolveWorkSession({ userId: USER, clientKey: KEY_ONLY });
      expect(r.sessionId).toBeUndefined();
      expect(r).toMatchObject({ source: "none", unclaimedOpenCount: null });
    });

    it("start_session does NOT adopt the key's auto-opened session (it may hold other conversations' writes)", async () => {
      const auto = await receipt(KEY_ONLY, "Create task Buy milk");
      const result = await createFocusSession({
        userId: USER,
        agentUserId: AGENT,
        goal: "Plan the week's groceries",
        clientKey: KEY_ONLY,
      });
      if (result.status !== "created") throw new Error(result.status);
      expect(result.adopted).toBeUndefined();
      expect(result.session.id).not.toBe(auto);
    });
  });
});

describe("focus is per CONVERSATION (set_project_focus / set_workspace_focus)", () => {
  const AGENT_USER = "agent-focus-1";
  const inConv = <T>(conv: string | undefined, fn: () => Promise<T>) =>
    runWithClientKey(conv, fn);
  const meta = async () =>
    (
      await q<{ agent_metadata: Record<string, unknown> | null }>(
        `select agent_metadata from users where id = $1`,
        [AGENT_USER]
      )
    ).rows[0]?.agent_metadata;

  beforeEach(async () => {
    await q(`delete from users where id = $1`, [AGENT_USER]);
    await q(
      `insert into users (id, email, agent_metadata) values ($1, $2, $3::jsonb)`,
      [
        AGENT_USER,
        `${AGENT_USER}@example.test`,
        JSON.stringify({ agentType: "claude-code", createdByUserId: USER }),
      ]
    );
  });

  it("one conversation's project focus never pins another conversation on the same key", async () => {
    expect(
      await inConv(CONV_A, () => setAgentFocusProject(AGENT_USER, "P-1"))
    ).toBe("conversation");
    expect(await inConv(CONV_A, () => getAgentFocusProjectId(AGENT_USER))).toBe(
      "P-1"
    );
    expect(
      await inConv(CONV_B, () => getAgentFocusProjectId(AGENT_USER))
    ).toBeNull();
    await inConv(CONV_B, () => setAgentFocusProject(AGENT_USER, "P-2"));
    expect(await inConv(CONV_A, () => getAgentFocusProjectId(AGENT_USER))).toBe(
      "P-1"
    );
    expect(await inConv(CONV_B, () => getAgentFocusProjectId(AGENT_USER))).toBe(
      "P-2"
    );
    // The agent-wide (option A) field is untouched.
    expect((await meta())?.focusProjectId).toBeUndefined();
    expect(
      await inConv(undefined, () => getAgentFocusProjectId(AGENT_USER))
    ).toBeNull();
  });

  it("workspace + project focus of one conversation are one entry; clearing is per conversation", async () => {
    await inConv(CONV_A, () => setAgentFocusWorkspace(AGENT_USER, "W-1"));
    await inConv(CONV_A, () => setAgentFocusProject(AGENT_USER, "P-1"));
    await inConv(CONV_B, () => setAgentFocusWorkspace(AGENT_USER, "W-2"));
    expect(
      await inConv(CONV_A, () => getAgentFocusWorkspaceId(AGENT_USER))
    ).toBe("W-1");
    await inConv(CONV_A, () => setAgentFocusWorkspace(AGENT_USER, null));
    expect(
      await inConv(CONV_A, () => getAgentFocusWorkspaceId(AGENT_USER))
    ).toBeNull();
    expect(await inConv(CONV_A, () => getAgentFocusProjectId(AGENT_USER))).toBe(
      "P-1"
    );
    expect(
      await inConv(CONV_B, () => getAgentFocusWorkspaceId(AGENT_USER))
    ).toBe("W-2");
    // Other agentMetadata survives the merge.
    expect(await meta()).toMatchObject({ agentType: "claude-code" });
  });

  it("no conversation id → the agent-wide focus (option A), labelled 'agent', and a conversation does not inherit it", async () => {
    expect(
      await inConv(KEY_ONLY_FOCUS, () =>
        setAgentFocusProject(AGENT_USER, "P-9")
      )
    ).toBe("agent");
    expect((await meta())?.focusProjectId).toBe("P-9");
    expect(
      await inConv(KEY_ONLY_FOCUS, () => getAgentFocusProjectId(AGENT_USER))
    ).toBe("P-9");
    expect(
      await inConv(CONV_A, () => getAgentFocusProjectId(AGENT_USER))
    ).toBeNull();
  });

  it("sharing a focus stays possible — deliberately, by setting it in each conversation", async () => {
    await inConv(CONV_A, () => setAgentFocusProject(AGENT_USER, "P-S"));
    await inConv(CONV_B, () => setAgentFocusProject(AGENT_USER, "P-S"));
    expect(await inConv(CONV_A, () => getAgentFocusProjectId(AGENT_USER))).toBe(
      "P-S"
    );
    expect(await inConv(CONV_B, () => getAgentFocusProjectId(AGENT_USER))).toBe(
      "P-S"
    );
  });

  it("idle conversation entries are pruned on write", async () => {
    await q(
      `update users set agent_metadata = agent_metadata || $2::jsonb where id = $1`,
      [
        AGENT_USER,
        JSON.stringify({
          conversationFocus: {
            "key:K|conv:OLD": {
              projectId: "P-old",
              at: new Date(Date.now() - 40 * 864e5).toISOString(),
            },
          },
        }),
      ]
    );
    await inConv(CONV_A, () => setAgentFocusProject(AGENT_USER, "P-1"));
    const cf = (await meta())?.conversationFocus as Record<string, unknown>;
    expect(Object.keys(cf)).toEqual([CONV_A]);
  });
});

const KEY_ONLY_FOCUS = "key:K";

// D1 (founder 2026-10-23): an agent that sends no conversation id gets ONE
// receipt per RUN, and a routine never borrows another run's session. Live
// 2026-10-23 11:49: "Promise Keeper" and "First User" ran in the same minute
// on ONE key and both filed into the key's one receipt. The door now mints
// `key:<id>|call:<uuid>` per request (`clientKeyForApiKey`).
describe("one receipt per run (D1): a request with no conversation id is its own run", () => {
  const AGENT_USER = "agent-run-1";
  const run = () => clientKeyForApiKey({ id: "K" })!;
  const write = (goal: string) =>
    resolveOrCreateAgentProposalSession({
      userId: USER,
      agentUserId: AGENT,
      goal,
      stableCorrelation: false,
    });

  it("two routines on one key in the same minute → two receipts, never one", async () => {
    const [a, b] = await Promise.all([
      runWithClientKey(run(), () => write("Promise Keeper: check promises")),
      runWithClientKey(run(), () => write("First User: onboarding pass")),
    ]);
    expect(a).toBeTruthy();
    expect(b).toBeTruthy();
    expect(b).not.toBe(a);
    const keys = (await rows()).map((r) => String(r.metadata.clientKey));
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(2);
    for (const k of keys) expect(k).toMatch(/^key:K\|call:/);
  });

  it("one run with N writes → ONE receipt", async () => {
    const ids = await runWithClientKey(run(), async () => {
      const out: Array<string | null> = [];
      for (const g of ["Create task A", "Update person B", "Link C"]) {
        out.push(await write(g));
      }
      return out;
    });
    expect(new Set(ids).size).toBe(1);
    expect(await rows()).toHaveLength(1);
  });

  it("a run that named nothing never takes the person's one unclaimed session", async () => {
    await session({ origin: "human", goal: "the person's only session" });
    const r = await resolveWorkSession({ userId: USER, clientKey: run() });
    expect(r).toMatchObject({ source: "none", unclaimedOpenCount: null });
    // Control: a NAMED conversation still gets rung 3.
    expect(
      (await resolveWorkSession({ userId: USER, clientKey: CONV_A })).source
    ).toBe("unclaimed");
  });

  it("a focus set in one run is the agent's, read by the next run", async () => {
    await q(`delete from users where id = $1`, [AGENT_USER]);
    await q(
      `insert into users (id, email, agent_metadata) values ($1, $2, $3::jsonb)`,
      [
        AGENT_USER,
        `${AGENT_USER}@example.test`,
        JSON.stringify({ agentType: "routine", createdByUserId: USER }),
      ]
    );
    expect(
      await runWithClientKey(run(), () =>
        setAgentFocusProject(AGENT_USER, "P-RUN")
      )
    ).toBe("agent");
    expect(
      await runWithClientKey(run(), () => getAgentFocusProjectId(AGENT_USER))
    ).toBe("P-RUN");
  });
});

describe("twin dedup under the lock", () => {
  it("two concurrent starts of the same goal (different case) → ONE row", async () => {
    const [a, b] = await Promise.all([
      createFocusSession({ userId: USER, goal: "Ship the report" }),
      createFocusSession({ userId: USER, goal: "ship the REPORT" }),
    ]);
    expect((await rows()).length).toBe(1);
    expect([a.status, b.status].sort()).toEqual(["created", "deduped"]);
  });
});

describe("playbook candidates are SUGGESTED, never applied", () => {
  async function playbook(name: string, goalTemplate: string): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into playbooks (id, workspace_id, name, goal_template, status, executor, stages, params, expected_outputs, criteria, created_by)
       values ($1, null, $2, $3, 'active', 'is-agent', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, $4)`,
      [id, name, goalTemplate, USER]
    );
    return id;
  }

  it("a LONE strong match is a candidate, not an application", async () => {
    // Under the retired policy this was the auto-apply case: one candidate
    // over the lexical floor (two matched words at 3 points each). It now
    // rides back as a candidate like any other. (The score scale is the
    // ranker's: words are rarity-weighted over the pool — suggest-routes.ts —
    // so a lone candidate's words weigh ln 2 each; only "it scored" matters.)
    const weekly = await playbook("Weekly review", "Review the week");
    const report = await matchSessionTemplate({
      userId: USER,
      goal: "Weekly review of the pipeline",
    });
    expect(report.candidates.map((c) => c.id)).toEqual([weekly]);
    expect(report.candidates[0].score).toBeGreaterThan(0);
    expect(report.optOut).toBe("pass templateId: null");
  });

  it("SEVERAL matches all ride back, ranked, each with its reason", async () => {
    const weekly = await playbook("Weekly review", "Review the week");
    const quarterly = await playbook("Quarterly review", "Review the quarter");
    const report = await matchSessionTemplate({
      userId: USER,
      goal: "Weekly review of the pipeline",
    });
    const ids = report.candidates.map((c) => c.id);
    expect(ids).toContain(weekly);
    expect(ids).toContain(quarterly);
    // Ranked best-first, and every candidate SAYS why it matched — the reason
    // is what the caller shows before choosing.
    expect(ids[0]).toBe(weekly);
    for (const c of report.candidates)
      expect(c.reason.length).toBeGreaterThan(0);
  });

  it("no word in common → an EMPTY candidate list, not a guess", async () => {
    await playbook("Weekly review", "Review the week");
    const report = await matchSessionTemplate({
      userId: USER,
      goal: "Migrate the billing database",
    });
    expect(report.candidates).toEqual([]);
  });

  it("the start door applies NOTHING and hands back the candidates", async () => {
    const weekly = await playbook("Weekly review", "Review the week");
    await playbook("Quarterly review", "Review the quarter");
    const result = await createFocusSession({
      userId: USER,
      agentUserId: AGENT,
      goal: "Weekly review of the pipeline",
      matchTemplate: true,
    });
    if (result.status !== "created") throw new Error(result.status);
    // The whole point: a strong match binds nothing.
    expect(result.session.playbookId).toBeNull();
    expect(result.session.templateId).toBeNull();
    expect(result.playbooks?.candidates.map((c) => c.id)).toContain(weekly);
  });

  it("an explicit templateId still BINDS — the one naming path", async () => {
    const weekly = await playbook("Weekly review", "Review the week");
    const result = await createFocusSession({
      userId: USER,
      agentUserId: AGENT,
      goal: "Weekly review of the pipeline",
      templateId: weekly,
      matchTemplate: true,
    });
    if (result.status !== "created") throw new Error(result.status);
    expect(result.session.playbookId).toBe(weekly);
    // Naming one skips matching entirely — no candidate list to choose from.
    expect(matchSpy).not.toHaveBeenCalled();
    expect(result.playbooks).toBeUndefined();
  });

  it("a UUID templateId naming NO playbook is REFUSED — nothing stored, nothing proposed", async () => {
    // The live case: a well-formed UUID built from a known playbook's prefix.
    // It used to start an ad-hoc session silently — one that followed nothing
    // while the agent believed it was running the playbook it named.
    const known = await playbook("Weekly review", "Review the week");
    const madeUp = `${known.slice(0, 8)}-0000-4000-8000-000000000000`;
    await expect(
      createFocusSession({
        userId: USER,
        agentUserId: AGENT,
        goal: "Weekly review of the pipeline",
        templateId: madeUp,
        matchTemplate: true,
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringMatching(
        /names no playbook you can see.*list_playbooks.*templateId: null/
      ),
    });
    expect(await rows()).toEqual([]);
    expect(permSpy).not.toHaveBeenCalled();
  });

  it("a playbook in a workspace the caller cannot see is refused the same way", async () => {
    // Same words as a missing id, so the refusal never confirms that a
    // stranger's playbook exists.
    const theirs = randomUUID();
    const hidden = randomUUID();
    await q(
      `insert into workspaces (id, owner_id, name) values ($1, $2, 'Theirs')`,
      [theirs, "stranger-1"]
    );
    await q(
      `insert into playbooks (id, workspace_id, name, goal_template, status, executor, stages, params, expected_outputs, criteria, created_by)
       values ($1, $2, 'Their review', 'Review', 'active', 'is-agent', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, 'stranger-1')`,
      [hidden, theirs]
    );
    await expect(
      createFocusSession({
        userId: USER,
        agentUserId: AGENT,
        goal: "Borrow their review",
        templateId: hidden,
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("names no playbook you can see"),
    });
    expect(await rows()).toEqual([]);
  });

  it("a POD-WIDE playbook still binds to a session started IN a workspace", async () => {
    // The discriminating row for the read's scope: a workspace LENS on the
    // lookup would hide every pod-wide playbook from a workspace session.
    const ws = randomUUID();
    await q(
      `insert into workspaces (id, owner_id, name) values ($1, $2, 'Mine')`,
      [ws, USER]
    );
    const weekly = await playbook("Weekly review", "Review the week");
    const result = await createFocusSession({
      userId: USER,
      agentUserId: AGENT,
      workspaceId: ws,
      goal: "Weekly review of the pipeline",
      templateId: weekly,
    });
    if (result.status !== "created") throw new Error(result.status);
    expect(result.session.playbookId).toBe(weekly);
  });

  it("CONTROL — a free-text templateId (a legacy template NAME) still starts", async () => {
    const result = await createFocusSession({
      userId: USER,
      agentUserId: AGENT,
      goal: "Weekly review of the pipeline",
      templateId: "weekly-review",
    });
    if (result.status !== "created") throw new Error(result.status);
    expect(result.session.templateId).toBe("weekly-review");
    expect(result.session.playbookId).toBeNull();
  });

  it("explicit templateId: null → no matching at all", async () => {
    await playbook("Weekly review", "Review the week");
    const result = await createFocusSession({
      userId: USER,
      agentUserId: AGENT,
      goal: "Weekly review of the pipeline",
      templateId: null,
      matchTemplate: true,
    });
    if (result.status !== "created") throw new Error(result.status);
    expect(matchSpy).not.toHaveBeenCalled();
    expect(result.playbooks).toBeUndefined();
    expect(result.session.playbookId).toBeNull();
  });
});

describe("titleSource and the proposed template path", () => {
  it("an explicit title is the author's: agent start → agent, human start → human", async () => {
    const byAgent = await createFocusSession({
      userId: USER,
      agentUserId: AGENT,
      title: "Named by agent",
      goal: "agent work",
    });
    const byHuman = await createFocusSession({
      userId: USER,
      title: "Named by person",
      goal: "human work",
    });
    if (byAgent.status !== "created" || byHuman.status !== "created")
      throw new Error("not created");
    expect(byAgent.session.metadata).toMatchObject({ titleSource: "agent" });
    expect(byHuman.session.metadata).toMatchObject({ titleSource: "human" });
  });

  it("a PROPOSED start with a real playbook carries playbookId for the executor", async () => {
    const id = randomUUID();
    const ws = randomUUID();
    // The caller's own workspace: the start door only binds a playbook the
    // caller can see.
    await q(
      `insert into workspaces (id, owner_id, name) values ($1, $2, 'Mine')`,
      [ws, USER]
    );
    await q(
      `insert into playbooks (id, workspace_id, name, goal_template, status, executor, stages, params, expected_outputs, criteria, created_by)
       values ($1, $3, 'Weekly review', 'Review', 'active', 'is-agent', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, $2)`,
      [id, USER, ws]
    );
    permSpy.mockImplementation(async () => ({ proposalId: "p-1" }));
    const inWorkspace = await createFocusSession({
      userId: USER,
      agentUserId: AGENT,
      workspaceId: ws,
      goal: "weekly",
      templateId: id,
    });
    expect(inWorkspace.status).toBe("proposed");
    expect(permSpy.mock.calls[0][0].data).toMatchObject({
      playbookId: id,
      templateId: id,
    });
    // No workspace for the executor's instantiate branch ⇒ legacy row (the
    // agent may not start work in the playbook's space, so the space ladder
    // leaves the start in none).
    await createFocusSession({
      userId: USER,
      agentUserId: AGENT,
      goal: "weekly again",
      templateId: id,
    });
    expect(permSpy.mock.calls[1][0].data.playbookId).toBeUndefined();
  });
});
