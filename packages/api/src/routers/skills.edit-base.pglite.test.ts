/**
 * Two approved edits of one skill never lose the first (finding 3e98af1b).
 *
 * The defect: an agent's skill edit is filed as a proposal holding the raw
 * patch (a whole `body`), and the `skill/update` executor replays it on
 * approval last-write-wins. Two edits proposed from the same version, both
 * approved: the second erased the first, silently.
 *
 * The fix (`services/proposals/edit-base.ts`): the gate stamps `__editBase`,
 * the fingerprint of every field the edit writes as it stood at filing; the
 * replay writes only if those fields still hold it (CONFLICT otherwise), the
 * rule `entity/update` already follows. Fields the edit does not touch do not
 * count.
 *
 * Driven end to end: the REAL `skills` router as an agent → the REAL gate
 * (proposed by the person's own rule) → the stored proposal row → the REAL
 * `skill/update` executor as the reviewer. Harness and stubs as
 * `skills.proposal-names-skill.pglite.test.ts`.
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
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

// The database package's own modules read `db` from client-pg, not the barrel.
vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const d = await h.init();
  return {
    ...actual,
    db: d,
    getDb: async () => d,
    EventRepository: class {
      async append() {
        return { id: randomUUID() };
      }
      async emitCompleted() {}
    },
    eventRepository: {
      append: async () => ({ id: randomUUID() }),
      emitCompleted: async () => undefined,
    },
    resolveOrCreateAgentProposalSession: async () => null,
  };
});
vi.mock("../services/agent-identity-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getAgentFocusProjectId: async () => null,
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // A door owes its fact for real (`event_outbox`); the after-commit
  // delivery is not run.
  dispatchOwed: async () => 0,
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => ({ id: randomUUID() })),
}));
vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn(async () => false),
}));
vi.mock("../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../services/links/links-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLinks: async () => [],
  createLink: async () => ({}),
}));
vi.mock(
  "../services/focus-sessions/ensure-session-channel.js",
  async (orig) => ({
    ...(await orig<Record<string, unknown>>()),
    ensureSessionChannel: async () => null,
  })
);
vi.mock("../utils/domain-event-bridge.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  emitHubRealtimeEvent: () => undefined,
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { eq } from "drizzle-orm";
import type { db as drizzleDb } from "@synap/database";
import * as schema from "@synap/database/schema";
import { runWithActingAgent } from "@synap/database";
import { skillsRouter } from "./skills.js";
import { proposalExecRegistry } from "./proposals/execution-registry.js";
import { registerSkillExecutors } from "./proposals/executors/skill.js";

const USER = randomUUID();
const AGENT = randomUUID();
/** A member of the pod who is not its admin, and a space they write in. */
const MEMBER = randomUUID();
const SPACE = randomUUID();
const POD_ADMIN_SPACE = randomUUID();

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
    else if (c.hasDefault && type.endsWith("[]")) def = ` default '{}'`;
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

/** A door call as an agent key makes it: the acting agent is ambient. */
const asAgent = <T>(fn: () => Promise<T>) => runWithActingAgent(AGENT, fn);

const skillsFor = (userId: string) =>
  skillsRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId,
    user: null,
    session: null,
    req: undefined,
    workspaceId: null,
    agentUserId: null,
  } as never);
const skills = () => skillsFor(USER);

registerSkillExecutors();
const executor = proposalExecRegistry.resolveExact("skill/update")!;

async function proposalId(res: unknown): Promise<string> {
  const r = res as { status?: string; proposalId?: string };
  if (r.status !== "proposed" || !r.proposalId)
    throw new Error(`expected a proposal, got ${JSON.stringify(r)}`);
  return r.proposalId;
}

/** Approve a stored proposal through the real executor, as the person. */
async function approve(id: string) {
  const [proposal] = await (h.db as typeof drizzleDb)
    .select()
    .from(schema.proposals)
    .where(eq(schema.proposals.id, id));
  if (!proposal) throw new Error(`no proposal ${id}`);
  return executor.execute({
    proposal,
    payload: proposal.data,
    userId: USER,
    input: { proposalId: id },
    deps: {
      db: h.db,
      emitProposalReviewed: () => undefined,
      reportProposalOutcome: () => undefined,
      stampProjectMembership: async () => undefined,
      resolveMessagingAccountForPlatform: async () => null,
    },
  } as never);
}

async function skillRow(id: string) {
  const { rows } = await q<{ body: string; description: string | null }>(
    `select body, description from skills where id = $1`,
    [id]
  );
  return rows[0]!;
}

async function seedSkill(
  slug: string,
  scope: "pod" | "user" | "workspace" = "pod",
  of: { owner?: string; space?: string } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into skills (id, user_id, workspace_id, slug, name, body, description, kind, scope, approved)
     values ($1, $2, $5, $3, $3, '# v1', 'first', 'instruction', $4, true)`,
    [id, of.owner ?? USER, slug, scope, of.space ?? null]
  );
  return id;
}

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));

  await q(
    `insert into users (id, email, name, user_type, created_by_user_id) values
      ($1, 'u@x.test', 'Ada', 'human', null),
      ($2, 'a@x.test', 'Scout', 'agent', $1),
      ($3, 'm@x.test', 'Bea', 'human', null)`,
    [USER, AGENT, MEMBER]
  );
  // Ada owns this pod: she is its admin (the Pod Admin space's owner). Bea is a
  // member who writes in one space and is not an admin.
  await q(
    `insert into workspaces (id, name, owner_id, system_slug, settings) values
      ($1, 'Pod', $3, 'pod-admin', '{}'::jsonb),
      ($2, 'Team', $3, null, '{}'::jsonb)`,
    [POD_ADMIN_SPACE, SPACE, USER]
  );
  for (const [space, user, role] of [
    [POD_ADMIN_SPACE, USER, "owner"],
    [SPACE, USER, "owner"],
    [SPACE, MEMBER, "editor"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), space, user, role]
    );
  // "Ask me before an agent edits a skill": every agent edit is proposed.
  await q(
    `insert into governance_rules (id, principal_kind, scope_kind, target_kind, target_pattern, verdict, created_by)
     values ($1, 'any', 'pod', 'action', 'skill.update', 'propose', $2)`,
    [randomUUID(), USER]
  );
});

describe("approved skill edits never overwrite a newer version", () => {
  it("two body edits proposed from one version: the second approval is refused, the first kept", async () => {
    const id = await seedSkill("house-style");
    const first = await proposalId(
      await asAgent(() => skills().update({ id, body: "# edit A" }))
    );
    const second = await proposalId(
      await asAgent(() => skills().update({ id, body: "# edit B" }))
    );

    await approve(first);
    expect((await skillRow(id)).body).toBe("# edit A");

    await expect(approve(second)).rejects.toThrow(/STALE_REVISION/);
    expect((await skillRow(id)).body).toBe("# edit A");
  });

  it("the refused edit, proposed again on the current version, lands", async () => {
    const id = await seedSkill("house-voice");
    const first = await proposalId(
      await asAgent(() => skills().update({ id, body: "# edit A" }))
    );
    await approve(first);
    const again = await proposalId(
      await asAgent(() => skills().update({ id, body: "# edit B" }))
    );
    await approve(again);
    expect((await skillRow(id)).body).toBe("# edit B");
  });

  it("an edit of another field is not refused for a body change made meanwhile", async () => {
    const id = await seedSkill("house-tone");
    const bodyEdit = await proposalId(
      await asAgent(() => skills().update({ id, body: "# edit A" }))
    );
    const descriptionEdit = await proposalId(
      await asAgent(() => skills().update({ id, description: "second" }))
    );
    await approve(bodyEdit);
    await approve(descriptionEdit);
    expect(await skillRow(id)).toEqual({
      body: "# edit A",
      description: "second",
    });
  });

  it("the proposal row carries the base it was filed on", async () => {
    const id = await seedSkill("house-base");
    const pid = await proposalId(
      await asAgent(() => skills().update({ id, body: "# edit A" }))
    );
    const { rows } = await q<{ base: Record<string, string> | null }>(
      `select coalesce(data->'data'->'__editBase', data->'__editBase') as base from proposals where id = $1`,
      [pid]
    );
    expect(Object.keys(rows[0]?.base ?? {})).toEqual(["body"]);
  });
});

describe("a skill's delivery (every turn) and expired rules", () => {
  const autoLoad = async (id: string) =>
    (
      await q<{ on: string | null; approved: boolean }>(
        `select metadata->>'autoLoad' as on, approved from skills where id = $1`,
        [id]
      )
    ).rows[0]!;

  it("the person sets it, and takes it back, without re-approval", async () => {
    // Ada is the pod's admin: for the whole pod it is hers to turn on.
    const id = await seedSkill("house-delivery");
    await skills().update({ id, everyTurn: true });
    expect(await autoLoad(id)).toEqual({ on: "true", approved: true });
    await skills().update({ id, everyTurn: false });
    expect(await autoLoad(id)).toEqual({ on: "false", approved: true });
  });

  it("a member who is not an admin: refused for the whole pod, free on their own skill and on one in their space", async () => {
    const podWide = await seedSkill("member-delivery-pod", "pod", {
      owner: MEMBER,
    });
    await expect(
      skillsFor(MEMBER).update({ id: podWide, everyTurn: true })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await autoLoad(podWide)).on).toBeNull();
    const own = await seedSkill("member-delivery-own", "user", {
      owner: MEMBER,
    });
    const inSpace = await seedSkill("member-delivery-space", "workspace", {
      owner: MEMBER,
      space: SPACE,
    });
    for (const id of [own, inSpace]) {
      await skillsFor(MEMBER).update({ id, everyTurn: true });
      expect(await autoLoad(id)).toEqual({ on: "true", approved: true });
      await skillsFor(MEMBER).update({ id, everyTurn: false });
      expect(await autoLoad(id)).toEqual({ on: "false", approved: true });
    }
  });

  it("an agent's turning it on is proposed, lands on approval and needs a yes again", async () => {
    const id = await seedSkill("house-delivery-agent");
    const pid = await proposalId(
      await asAgent(() => skills().update({ id, everyTurn: true }))
    );
    expect((await autoLoad(id)).on).toBeNull();
    await approve(pid);
    expect((await autoLoad(id)).on).toBe("true");
  });

  it("refuses a skill too long to ever be sent every turn", async () => {
    const id = await seedSkill("house-delivery-long");
    await expect(
      skills().update({ id, body: "x".repeat(24_000), everyTurn: true })
    ).rejects.toThrow(/too long to send every turn/);
    expect((await autoLoad(id)).on).toBeNull();
  });

  it("lists and opens an expired rule only when the owner asks", async () => {
    const id = randomUUID();
    await q(
      `insert into skills (id, user_id, slug, name, body, kind, scope, approved, category, metadata)
       values ($1, $2, 'rules/ended', 'Ended', 'Never.', 'instruction', 'pod', true, 'rule', $3)`,
      [
        id,
        USER,
        JSON.stringify({ rule: { expiresAt: "2020-01-01T00:00:00.000Z" } }),
      ]
    );
    const ids = async (includeExpired?: boolean) =>
      (
        await skills().list({
          allSpaces: true,
          limit: 100,
          ...(includeExpired ? { includeExpired } : {}),
        })
      ).skills.map((s: { id: string }) => s.id);
    expect(await ids()).not.toContain(id);
    expect(await ids(true)).toContain(id);
    await expect(skills().get({ id, allSpaces: true })).rejects.toThrow(
      /not found/i
    );
    const opened = await skills().get({
      id,
      allSpaces: true,
      includeExpired: true,
    });
    expect(opened.skill.id).toBe(id);
  });
});
