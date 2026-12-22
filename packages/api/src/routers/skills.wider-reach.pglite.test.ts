/**
 * An agent's edit that gives an approved skill a WIDER reach asks the person
 * again: becoming a standing rule (`category: "rule"` or a `metadata.rule`
 * block), a changed rule block, or more agent types. Narrowing keeps the
 * approval, a person's own edit keeps it, and an edit the person approved ends
 * approved.
 *
 * Driven end to end under the person's own `skill.update → auto` rule: the REAL
 * `skills` router as an agent → the REAL gate → the stored row, and for the
 * reviewed flow the REAL `skill/update` executor. Harness and stubs as
 * `skills.edit-base.pglite.test.ts`.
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
  emitSideEffects: vi.fn(async () => undefined),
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

const skills = () =>
  skillsRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId: USER,
    user: null,
    session: null,
    req: undefined,
    workspaceId: null,
    agentUserId: null,
  } as never);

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

interface Seed {
  category?: string;
  metadata?: Record<string, unknown>;
  agentTypes?: string[];
}

async function seedSkill(seed: Seed = {}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into skills (id, user_id, slug, name, body, kind, scope, approved, category, metadata, agent_types)
     values ($1, $2, $3, $3, '# v1', 'instruction', 'pod', true, $4, $5, $6)`,
    [
      id,
      USER,
      `skill-${id}`,
      seed.category ?? null,
      JSON.stringify(seed.metadata ?? {}),
      seed.agentTypes ? JSON.stringify(seed.agentTypes) : null,
    ]
  );
  return id;
}

const skillRow = async (id: string) =>
  (
    await q<{
      approved: boolean;
      category: string | null;
      description: string | null;
      metadata: Record<string, unknown>;
      agent_types: string[] | null;
    }>(
      `select approved, category, description, metadata, agent_types from skills where id = $1`,
      [id]
    )
  ).rows[0]!;

type Patch = Omit<
  Parameters<ReturnType<typeof skills>["update"]>[0],
  "id" | "agentUserId"
>;

const setSkillUpdateVerdict = (verdict: "auto" | "propose") =>
  q(
    `update governance_rules set verdict = $1 where target_pattern = 'skill.update'`,
    [verdict]
  );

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
      ($2, 'a@x.test', 'Scout', 'agent', $1)`,
    [USER, AGENT]
  );
  await q(
    `insert into governance_rules (id, principal_kind, scope_kind, target_kind, target_pattern, verdict, created_by)
     values ($1, 'any', 'pod', 'action', 'skill.update', 'auto', $2)`,
    [randomUUID(), USER]
  );
}, 120_000);

beforeEach(() => setSkillUpdateVerdict("auto"));

const LATER = "2099-06-01T00:00:00.000Z";
const SOONER = "2099-01-01T00:00:00.000Z";
const rule = (more: Record<string, unknown> = {}) => ({
  rule: { intent: "Answer in French.", ...more },
});

const WIDER: Array<[string, Seed, Patch]> = [
  ["the category becomes a rule", {}, { category: "rule" }],
  ["a rule block is added", {}, { metadata: rule() }],
  [
    "a draft rule goes live",
    { metadata: rule({ draft: true }) },
    { metadata: rule() },
  ],
  [
    "a standing rule says something else",
    { category: "rule", metadata: rule() },
    { metadata: rule({ intent: "Answer in English." }) },
  ],
  [
    "a rule's review date moves later",
    { category: "rule", metadata: rule({ expiresAt: SOONER }) },
    { metadata: rule({ expiresAt: LATER }) },
  ],
  [
    "a rule's review date is removed",
    { category: "rule", metadata: rule({ expiresAt: SOONER }) },
    { metadata: rule() },
  ],
  [
    "every agent type is reached (null)",
    { agentTypes: ["code"] },
    { agentTypes: null },
  ],
  [
    "every agent type is reached (empty list)",
    { agentTypes: ["code"] },
    { agentTypes: [] },
  ],
  [
    "an agent type is added",
    { agentTypes: ["code"] },
    { agentTypes: ["code", "research"] },
  ],
];

const SAME_OR_NARROWER: Array<[string, Seed, Patch]> = [
  ["an ordinary edit", {}, { description: "tweaked" }],
  ["a category that is not a rule", {}, { category: "writing" }],
  ["a rule kept as a draft", {}, { metadata: rule({ draft: true }) }],
  [
    "the same category and block sent again",
    { category: "rule", metadata: rule({ expiresAt: SOONER }) },
    { category: "rule", metadata: rule({ expiresAt: SOONER }) },
  ],
  [
    "a rule's review date moves earlier",
    { category: "rule", metadata: rule({ expiresAt: LATER }) },
    { metadata: rule({ expiresAt: SOONER }) },
  ],
  [
    "a live rule goes back to draft",
    { category: "rule", metadata: rule() },
    { metadata: rule({ draft: true }) },
  ],
  [
    "a rule becomes an ordinary skill",
    { category: "rule" },
    { category: "writing" },
  ],
  [
    "an agent type is dropped",
    { agentTypes: ["code", "research"] },
    { agentTypes: ["code"] },
  ],
  ["every agent becomes one type", {}, { agentTypes: ["code"] }],
  [
    "the same agent types in another order",
    { agentTypes: ["code", "research"] },
    { agentTypes: ["research", "code"] },
  ],
];

describe("an agent's edit that widens an approved skill's reach asks again", () => {
  it.each(WIDER)(
    "%s: applied, and approval is asked again",
    async (_, seed, patch) => {
      const id = await seedSkill(seed);
      const res = await asAgent(() => skills().update({ id, ...patch }));
      expect(res.status).toBe("updated");
      expect((await skillRow(id)).approved).toBe(false);
      // The person is asked once to turn it back on.
      const { rows } = await q<{ data: unknown }>(
        `select data from proposals where proposal_type = 'capability.enable' and data::text like $1`,
        [`%${id}%`]
      );
      expect(rows).toHaveLength(1);
    }
  );

  it.each(SAME_OR_NARROWER)(
    "%s: the approval is kept",
    async (_, seed, patch) => {
      const id = await seedSkill(seed);
      const res = await asAgent(() => skills().update({ id, ...patch }));
      expect(res.status).toBe("updated");
      expect((await skillRow(id)).approved).toBe(true);
    }
  );

  it.each(WIDER)(
    "%s, by the person: the approval is kept",
    async (_, seed, patch) => {
      const id = await seedSkill(seed);
      const res = await skills().update({ id, ...patch });
      expect(res.status).toBe("updated");
      expect((await skillRow(id)).approved).toBe(true);
    }
  );
});

describe("a wider reach the person reviewed", () => {
  it.each(WIDER)(
    "%s: proposed, then approved, ends on",
    async (_, seed, patch) => {
      await setSkillUpdateVerdict("propose");
      const id = await seedSkill(seed);
      const before = await skillRow(id);
      const pid = await proposalId(
        await asAgent(() => skills().update({ id, ...patch }))
      );
      expect(await skillRow(id)).toEqual(before);

      await approve(pid);

      const after = await skillRow(id);
      expect(after.approved).toBe(true);
      if (patch.category) expect(after.category).toBe(patch.category);
      if (patch.metadata) expect(after.metadata).toEqual(patch.metadata);
      if (patch.agentTypes !== undefined)
        expect(after.agent_types).toEqual(patch.agentTypes);
    }
  );
});
