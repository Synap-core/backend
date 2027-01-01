/**
 * An agent's edit of an APPROVED skill or rule that needs a person's approval
 * stays in its proposal, under an auto rule too, and the approved version keeps
 * serving until a person approves it. Then the skill is approved and serves
 * the new version. Narrowing and harmless edits still apply, and a person's
 * own edits are unchanged.
 *
 * Driven end to end under the person's own `skill.update` / `rule.update` →
 * auto rules, per door: the REAL routers and services as an agent → the REAL
 * gate → the stored row, what `load_skill` serves, and the REAL `skill/update`
 * and `rule/update` executors. Harness and stubs as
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

vi.mock("./capability-containers.js", () => ({
  capabilityContainersRouter: {
    createCaller: () => ({
      create: async () => ({ capability: { id: randomUUID() } }),
      addPart: async () => ({ ok: true }),
    }),
  },
}));

import { eq } from "drizzle-orm";
import type { db as drizzleDb } from "@synap/database";
import * as schema from "@synap/database/schema";
import { runWithActingAgent } from "@synap/database";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { skillsRouter } from "./skills.js";
import { proposalExecRegistry } from "./proposals/execution-registry.js";
import { registerSkillExecutors } from "./proposals/executors/skill.js";
import { registerRuleExecutors } from "./proposals/executors/rule.js";
import { resolveSkillContent } from "../services/capability-briefs/load-skill.js";
import { createCapabilityFromDefinition } from "../services/capabilities/create-from-definition.js";
import { APPROVED_VERSION_IN_USE_NOTE } from "../services/skills/skill-edit-approval.js";

const USER = randomUUID();
const AGENT = randomUUID();
/** A second agent: one agent's newer edit REPLACES its own pending one. */
const OTHER_AGENT = randomUUID();
const ADMIN = randomUUID();
const MEMBER = randomUUID();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

/** A door call as an agent key makes it: the acting agent is ambient. */
const asAgent = <T>(fn: () => Promise<T>, agent = AGENT) =>
  runWithActingAgent(agent, fn);

const skills = (userId = USER) =>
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

registerSkillExecutors();
registerRuleExecutors();

async function proposalId(res: unknown): Promise<string> {
  const r = res as { status?: string; proposalId?: string };
  if (r.status !== "proposed" || !r.proposalId)
    throw new Error(`expected a proposal, got ${JSON.stringify(r)}`);
  return r.proposalId;
}

/** Approve a stored proposal through the real executor, as the person. */
async function approve(id: string, userId = USER) {
  const [proposal] = await (h.db as typeof drizzleDb)
    .select()
    .from(schema.proposals)
    .where(eq(schema.proposals.id, id));
  if (!proposal) throw new Error(`no proposal ${id}`);
  const executor = proposalExecRegistry.resolveExact(
    `${proposal.targetType}/${proposal.proposalType}`
  )!;
  return executor.execute({
    proposal,
    payload: proposal.data,
    userId,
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
  scope?: string;
  kind?: string;
  code?: string;
  body?: string;
}

async function seedSkill(seed: Seed = {}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into skills (id, user_id, slug, name, body, kind, scope, approved, category, metadata, agent_types, code)
     values ($1, $2, $3, $3, $7, $8, $9, true, $4, $5, $6, $10)`,
    [
      id,
      USER,
      `skill-${id}`,
      seed.category ?? null,
      JSON.stringify(seed.metadata ?? {}),
      seed.agentTypes ? JSON.stringify(seed.agentTypes) : null,
      seed.body ?? "# v1",
      seed.kind ?? "instruction",
      seed.scope ?? "pod",
      seed.code ?? null,
    ]
  );
  return id;
}

const skillRow = async (id: string) =>
  (
    await q<{
      name: string;
      body: string | null;
      code: string | null;
      scope: string;
      approved: boolean;
      category: string | null;
      description: string | null;
      metadata: Record<string, unknown>;
      agent_types: string[] | null;
    }>(
      `select name, body, code, scope, approved, category, description, metadata, agent_types from skills where id = $1`,
      [id]
    )
  ).rows[0]!;

type Patch = Omit<
  Parameters<ReturnType<typeof skills>["update"]>[0],
  "id" | "agentUserId"
>;

const setSkillUpdateVerdict = (verdict: "auto" | "propose") =>
  q(
    `update governance_rules set verdict = $1 where target_pattern in ('skill.update', 'rule.update')`,
    [verdict]
  );

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, name, user_type, created_by_user_id) values
      ($1, 'u@x.test', 'Ada', 'human', null),
      ($2, 'a@x.test', 'Scout', 'agent', $1),
      ($3, 'd@x.test', 'Dana', 'human', null),
      ($4, 'b@x.test', 'Bo', 'human', null),
      ($5, 'e@x.test', 'Ranger', 'agent', $1)`,
    [USER, AGENT, ADMIN, MEMBER, OTHER_AGENT]
  );
  await q(
    `insert into governance_rules (id, principal_kind, scope_kind, target_kind, target_pattern, verdict, created_by)
     values ($1, 'any', 'pod', 'action', 'skill.update', 'auto', $2)`,
    [randomUUID(), USER]
  );
  await q(
    `insert into governance_rules (id, principal_kind, scope_kind, target_kind, target_pattern, verdict, created_by)
     values ($1, 'any', 'pod', 'action', 'rule.update', 'auto', $2)`,
    [randomUUID(), USER]
  );
  // Ada and Dana run the pod: they may turn a verb on. Bo may not.
  const pod = randomUUID();
  await q(
    `insert into workspaces (id, system_slug, name, owner_id) values ($1, 'pod-admin', 'Pod Admin', $2)`,
    [pod, USER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values
      ($1, $2, $3, 'owner'), ($4, $2, $5, 'admin')`,
    [randomUUID(), pod, USER, randomUUID(), ADMIN]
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
  ["everyone's agents read it", { scope: "user" }, { scope: "pod" }],
  [
    "a rule becomes a must",
    { category: "rule" },
    { metadata: { strength: "must" } },
  ],
  [
    "a skill sent every turn is renamed",
    { metadata: { autoLoad: true } },
    { name: "Something else" },
  ],
  [
    "a standing rule is described otherwise",
    { category: "rule" },
    { description: "Something else" },
  ],
  ["the body is rewritten", {}, { body: "# v2" }],
  [
    "the code is rewritten",
    { kind: "code", code: "return 1;" },
    { code: "return 2;" },
  ],
];

const SAME_OR_NARROWER: Array<[string, Seed, Patch]> = [
  ["an ordinary edit", {}, { description: "tweaked", name: "Tweaked" }],
  ["fewer people's agents read it", { scope: "pod" }, { scope: "user" }],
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

const pendingFor = async (id: string) =>
  (
    await q<{ id: string; governance_reason: string | null }>(
      `select id, governance_reason from proposals where status = 'pending' and data::text like $1`,
      [`%${id}%`]
    )
  ).rows;

const served = async (id: string) =>
  resolveSkillContent((await rowSlug(id)) ?? id, USER);
const rowSlug = async (id: string) =>
  (await q<{ slug: string }>(`select slug from skills where id = $1`, [id]))
    .rows[0]?.slug;

/** The edit was held: nothing written, the approved words served, one ask. */
async function expectHeld(
  id: string,
  before: { row: unknown; served: string }
): Promise<string> {
  expect(await skillRow(id)).toEqual(before.row);
  expect(await served(id)).toBe(before.served);
  const pending = await pendingFor(id);
  expect(pending).toHaveLength(1);
  expect(pending[0]!.governance_reason).toBe("APPROVED_SKILL_EDIT");
  return pending[0]!.id;
}
const snapshot = async (id: string) => ({
  row: await skillRow(id),
  served: await served(id),
});

describe("skills.update under an auto rule", () => {
  it.each(WIDER)(
    "%s: held, the approved version serves, then approved ends on",
    async (_, seed, patch) => {
      const id = await seedSkill(seed);
      const before = await snapshot(id);
      const res = await asAgent(() => skills().update({ id, ...patch }));
      expect(res).toMatchObject({
        status: "proposed",
        note: APPROVED_VERSION_IN_USE_NOTE,
      });
      const pid = await expectHeld(id, before);

      await approve(pid);

      const after = await skillRow(id);
      expect(after.approved).toBe(true);
      const { agentTypes, metadata, ...columns } = patch;
      expect(after).toMatchObject(columns);
      if (metadata) expect(after.metadata).toMatchObject(metadata);
      if (agentTypes !== undefined)
        expect(after.agent_types).toEqual(agentTypes);
      if (patch.body) expect(await served(id)).toContain(patch.body);
      expect(await pendingFor(id)).toHaveLength(0);
    }
  );

  it.each(SAME_OR_NARROWER)("%s: applied, still on", async (_, seed, patch) => {
    const id = await seedSkill(seed);
    const res = await asAgent(() => skills().update({ id, ...patch }));
    expect(res.status).toBe("updated");
    expect((await skillRow(id)).approved).toBe(true);
    expect(await pendingFor(id)).toHaveLength(0);
  });

  it.each(WIDER.filter(([, , patch]) => patch.code === undefined))(
    "%s, by the person: applied, still on",
    async (_, seed, patch) => {
      const id = await seedSkill(seed);
      const res = await skills().update({ id, ...patch });
      expect(res.status).toBe("updated");
      expect((await skillRow(id)).approved).toBe(true);
    }
  );

  it("a person's own code edit still turns the skill off", async () => {
    const id = await seedSkill({ kind: "code", code: "return 1;" });
    await skills().update({ id, code: "return 2;" });
    expect(await skillRow(id)).toMatchObject({
      code: "return 2;",
      approved: false,
    });
  });

  it("of two agents' pending edits, the second approval is refused as stale and says so", async () => {
    const id = await seedSkill();
    const [one, two] = [
      await proposalId(
        await asAgent(() => skills().update({ id, body: "# one" }))
      ),
      await proposalId(
        await asAgent(() => skills().update({ id, body: "# two" }), OTHER_AGENT)
      ),
    ];
    await approve(one);
    await expect(approve(two)).rejects.toThrow(
      /changed since the edit was proposed \(body\)\. Not overwritten/
    );
    expect(await skillRow(id)).toMatchObject({ body: "# one", approved: true });
  });

  it("a pod admin approving an edit to someone else's skill leaves it on", async () => {
    const id = await seedSkill();
    const pid = await proposalId(
      await asAgent(() => skills().update({ id, body: "# v2" }))
    );
    await approve(pid, ADMIN);
    expect(await skillRow(id)).toMatchObject({ body: "# v2", approved: true });
  });

  it("an approver who may not turn the skill on cannot approve what it runs", async () => {
    const id = await seedSkill({ kind: "code", code: "return 1;" });
    await q(`update skills set user_id = $1 where id = $2`, [MEMBER, id]);
    const before = await skillRow(id);
    const pid = await proposalId(
      await asAgent(() => skills(MEMBER).update({ id, code: "return 2;" }))
    );
    await expect(approve(pid, MEMBER)).rejects.toThrow(
      /the approved version stays in use/
    );
    expect(await skillRow(id)).toEqual(before);
  });

  it("an edit approved of a skill that was off leaves it off", async () => {
    const id = await seedSkill();
    const pid = await proposalId(
      await asAgent(() => skills().update({ id, body: "# v2" }))
    );
    await q(`update skills set approved = false where id = $1`, [id]);
    await approve(pid);
    expect(await skillRow(id)).toMatchObject({ body: "# v2", approved: false });
  });
});

describe("the person's approval cannot be claimed by a caller", () => {
  const CLAIMS = {
    personApproved: true,
    personApprovedEdit: true,
    personApprovesUpdate: true,
    approved: true,
    "skills.personApprovedEdit": true,
    "Symbol(skills.personApprovedEdit)": true,
    "@@skills.personApprovedEdit": true,
  };

  it("in the input: the approval is not kept", async () => {
    const id = await seedSkill({ kind: "code", code: "return 1;" });
    await skills().update({ id, code: "return 2;", ...CLAIMS } as never);
    expect((await skillRow(id)).approved).toBe(false);
  });

  it("in an agent's input, or the proposal it files: held, then judged on who approves", async () => {
    const id = await seedSkill();
    const before = await snapshot(id);
    await asAgent(() =>
      skills().update({ id, body: "# v2", ...CLAIMS } as never)
    );
    const pid = await expectHeld(id, before);
    const { rows } = await q<{ data: unknown }>(
      `select data from proposals where id = $1`,
      [pid]
    );
    expect(JSON.stringify(rows[0]!.data)).not.toMatch(/personApprove/);
  });

  it("in a string-keyed context, or through the global symbol registry", async () => {
    const id = await seedSkill({ kind: "code", code: "return 1;" });
    await skillsRouter
      .createCaller({
        db: h.db,
        authenticated: true,
        userId: USER,
        ...CLAIMS,
        [Symbol.for("skills.personApprovedEdit")]: true,
      } as never)
      .update({ id, code: "return 2;" });
    expect((await skillRow(id)).approved).toBe(false);
  });

  it("a definition's columns are refused from anyone but the applier", async () => {
    const id = await seedSkill();
    for (const patch of [
      { intent: "x.y" },
      { urlPatterns: ["example.com/*"] },
      { urlPatternsSource: "synap" },
      { inputMap: { params: {} } },
      {
        offer: {
          text: "Find",
          input: "q",
          accepts: "email" as const,
          source: "synap",
        },
      },
    ])
      await expect(skills().update({ id, ...patch })).rejects.toThrow(
        /come only from a capability definition/
      );
  });
});

/** A rule as the rule loop stores one. */
const storedRule = (more: Record<string, unknown> = {}) => ({
  rule: {
    v: 1,
    intent: "Answer in French.",
    scope: { kind: "pod" },
    behaviours: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    ...more,
  },
});
const seedRule = (more?: Record<string, unknown>) =>
  seedSkill({
    category: "rule",
    body: "Answer in French.",
    metadata: storedRule(more),
  });
const ruleBlock = async (id: string) =>
  (await skillRow(id)).metadata.rule as Record<string, unknown>;

describe("skills.renewRule under an auto rule", () => {
  it.each([
    ["later", LATER],
    ["removed", null],
  ])("the review date %s: held, then approved", async (_, expiresAt) => {
    const id = await seedRule({ expiresAt: SOONER });
    const before = await snapshot(id);
    const res = await asAgent(() => skills().renewRule({ id, expiresAt }));
    expect(res).toMatchObject({
      status: "proposed",
      expiresAt: SOONER,
      note: APPROVED_VERSION_IN_USE_NOTE,
    });
    await approve(await expectHeld(id, before));
    expect((await skillRow(id)).approved).toBe(true);
    expect((await ruleBlock(id)).expiresAt ?? null).toBe(expiresAt);
  });

  it("an earlier date applies, and so does the person's later one", async () => {
    const id = await seedRule({ expiresAt: LATER });
    await asAgent(() => skills().renewRule({ id, expiresAt: SOONER }));
    expect((await ruleBlock(id)).expiresAt).toBe(SOONER);
    const res = await skills().renewRule({ id, expiresAt: LATER });
    expect(res).toMatchObject({ status: "updated", expiresAt: LATER });
    expect(await skillRow(id)).toMatchObject({ approved: true });
  });
});

type RuleEdit = Parameters<ReturnType<typeof skills>["updateRule"]>[0];
const editRule = (id: string, more: Partial<RuleEdit> = {}): RuleEdit =>
  ({
    id,
    intent: "Answer in French.",
    scope: { kind: "pod" },
    automationIds: [],
    ...more,
  }) as RuleEdit;

describe("the rule edit door under an auto rule", () => {
  it.each<[string, Record<string, unknown>, Partial<RuleEdit>]>([
    ["new words", {}, { intent: "Answer in English." }],
    ["a draft goes live", { draft: true }, { draft: false }],
    ["a later review date", { expiresAt: SOONER }, { expiresAt: LATER }],
    ["a stronger rule", {}, { strength: "must" }],
  ])("%s: held, then approved", async (_, seed, edit) => {
    const id = await seedRule(seed);
    const before = await snapshot(id);
    const res = await asAgent(() => skills().updateRule(editRule(id, edit)));
    expect(res).toMatchObject({
      status: "proposed",
      note: APPROVED_VERSION_IN_USE_NOTE,
    });
    await approve(await expectHeld(id, before));

    const after = await skillRow(id);
    expect(after.approved).toBe(true);
    if (edit.intent) {
      expect(after.body).toBe(edit.intent);
      expect(await served(id)).toContain(edit.intent);
    }
    const block = await ruleBlock(id);
    if (edit.draft === false) expect(block.draft).toBeUndefined();
    if (edit.expiresAt) expect(block.expiresAt).toBe(edit.expiresAt);
    if (edit.strength) expect(after.metadata.strength).toBe(edit.strength);
  });

  it.each<[string, Record<string, unknown>, Partial<RuleEdit>]>([
    ["the same rule sent again", { expiresAt: SOONER }, {}],
    ["an earlier review date", { expiresAt: LATER }, { expiresAt: SOONER }],
    ["back to draft", {}, { draft: true }],
  ])("%s: applied, still on", async (_, seed, edit) => {
    const id = await seedRule(seed);
    const res = await asAgent(() => skills().updateRule(editRule(id, edit)));
    expect(res.status).toBe("updated");
    expect((await skillRow(id)).approved).toBe(true);
    expect(await pendingFor(id)).toHaveLength(0);
  });

  it("the person's own edit applies", async () => {
    const id = await seedRule();
    const res = await skills().updateRule(
      editRule(id, { intent: "Answer in English." })
    );
    expect(res.status).toBe("updated");
    expect(await skillRow(id)).toMatchObject({
      body: "Answer in English.",
      approved: true,
    });
  });

  it("a prose rule's strength: held, then approved", async () => {
    const id = await seedSkill({ category: "rule", body: "Be brief." });
    const before = await snapshot(id);
    const res = await asAgent(() =>
      skills().updateRule(
        editRule(id, { intent: "Be brief.", strength: "must" })
      )
    );
    expect(res.status).toBe("proposed");
    await approve(await expectHeld(id, before));
    const after = await skillRow(id);
    expect(after).toMatchObject({ approved: true, body: "Be brief." });
    expect(after.metadata.strength).toBe("must");
  });

  it("of two agents' pending edits, the second approval is refused as stale and says so", async () => {
    const id = await seedRule();
    const file = async (intent: string, agent: typeof AGENT) =>
      proposalId(
        await asAgent(
          () => skills().updateRule(editRule(id, { intent })),
          agent
        )
      );
    const [one, two] = [
      await file("One.", AGENT),
      await file("Two.", OTHER_AGENT),
    ];
    expect(await pendingFor(id)).toHaveLength(2);
    await approve(one);
    await expect(approve(two)).rejects.toThrow(
      /this rule changed since the edit was proposed .* Not overwritten/
    );
    expect(await skillRow(id)).toMatchObject({ body: "One.", approved: true });
  });
});

describe("re-applying a capability definition over an approved skill", () => {
  const apply = (
    name: string,
    more: Record<string, unknown> = {},
    opts?: Parameters<typeof createCapabilityFromDefinition>[3]
  ) =>
    createCapabilityFromDefinition(
      {
        key: "greeter",
        name: "Greeter",
        tools: [],
        skills: [
          {
            name,
            kind: "code",
            scope: "pod",
            description: "Says hello.",
            code: "return 1;",
            agentTypes: ["code"],
            ...more,
          },
        ],
      } as never,
      {},
      {
        db: h.db,
        authenticated: true,
        userId: USER,
        workspaceId: null,
      } as never,
      opts
    );
  /** Installed by the person, then turned on. */
  const install = async () => {
    const name = `greet-${randomUUID()}`;
    const { created } = await apply(name);
    const id = created.skills[0]!.skillId!;
    await q(`update skills set approved = true where id = $1`, [id]);
    return { id, name };
  };

  it.each<[string, { code?: string; agentTypes?: string[] }]>([
    ["new code", { code: "return 2;" }],
    ["one more agent type", { agentTypes: ["code", "research"] }],
  ])("by an agent, %s: held, then approved", async (_, more) => {
    const { id, name } = await install();
    const before = await snapshot(id);
    const { created, proposals } = await asAgent(() => apply(name, more));
    const pid = await expectHeld(id, before);
    expect(proposals).toEqual([pid]);
    expect(created.skills).toEqual([
      {
        name,
        status: "proposed",
        skillId: id,
        proposalId: pid,
        note: APPROVED_VERSION_IN_USE_NOTE,
      },
    ]);
    await approve(pid);
    const after = await skillRow(id);
    expect(after.approved).toBe(true);
    if (more.code) expect(after.code).toBe(more.code);
    if (more.agentTypes) expect(after.agent_types).toEqual(more.agentTypes);
  });

  it("by an agent, over a scope the person narrowed: held, then approved", async () => {
    const { id, name } = await install();
    await q(`update skills set scope = 'user' where id = $1`, [id]);
    const before = await snapshot(id);
    await asAgent(() => apply(name));
    const pid = await expectHeld(id, before);
    await approve(pid);
    expect(await skillRow(id)).toMatchObject({ scope: "pod", approved: true });
  });

  it("by an agent, the same definition or a reworded description: applied", async () => {
    const { id, name } = await install();
    await asAgent(() => apply(name));
    await asAgent(() => apply(name, { description: "Greets." }));
    expect(await skillRow(id)).toMatchObject({
      description: "Greets.",
      approved: true,
    });
    expect(await pendingFor(id)).toHaveLength(0);
  });

  it("an official update a person applied keeps working, with no new question", async () => {
    const { id, name } = await install();
    await apply(
      name,
      { code: "return 2;" },
      { officialSource: true, personApprovesUpdate: true }
    );
    expect(await skillRow(id)).toMatchObject({
      code: "return 2;",
      approved: true,
    });
    expect(await pendingFor(id)).toHaveLength(0);
  });
});
