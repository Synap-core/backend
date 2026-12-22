/**
 * WHAT REACHES AN AGENT, on the REAL doors, on PGlite: `readAgentReach` and
 * `readReachesNow` read hub `skills.getSkills` (the row read an agent turn
 * makes) and `servableSkillsWhere` (what an outside agent can load) over real
 * `skills` rows, then place them through the IS mirror. Nothing hand-built
 * sits between the stored rows and the answer.
 *
 * What it pins, each on the input where a wrong rule and the right one differ:
 *  - an agent the pod runs gets a prose rule's words ALWAYS, with its Must;
 *    a rule over the standing tier is named as skipped (`too-long`); a skill
 *    for other agent types does not reach it; a personality's skill is marked
 *    as the personality's;
 *  - an agent that connects from outside gets NO rule pushed: a rule with a
 *    slug is "when it fits", a rule-loop rule with none never reaches it;
 *  - the person's own skills are named to the person only (counted for
 *    anyone else);
 *  - "Reaches now" for a rule lists exactly the agents that read it.
 *
 * Mocked (each the input, not the subject): the agent roster floor
 * (`queryAgentUsers`, its own suites), the turn's personality resolution
 * (`resolveTurnPersonality`: the seam lane W5a widens), the agent's focus
 * space, the hub key context (as `prose-rule.pglite.test.ts`), a space's brief
 * (`buildSpaceBrief` has its own suites; here only the `always` refs it
 * serves) and the space read door (the person owns the one space).
 *
 * The same fixtures then drive `readKnowhowOverview`: it must name, for every
 * item, the agents "Reaches now" names.
 */

import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  roster: [] as Array<Record<string, unknown>>,
  personality: null as null | { slug: string; name: string; skills: string[] },
  listed: [] as Array<{ slug: string; name: string; skills: string[] }>,
  alwaysRefs: {} as Record<string, string[]>,
  /** A space whose turn read fails. */
  failSpace: null as null | string,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema: { skills: schema.skills } as never });
  return { ...actual, db: h.db };
});

vi.mock("../../routers/hub-protocol/utils.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createHubProtocolCallerContext: async (
    userId: string,
    _scopes: string[],
    workspaceId: string | null
  ) => {
    if (workspaceId && workspaceId === h.failSpace)
      throw new Error("space read failed");
    return {
      db: h.db,
      authenticated: true,
      userId,
      user: null,
      session: null,
      req: undefined,
      workspaceId: null,
      agentUserId: null,
    };
  },
}));
vi.mock("../../routers/hub-protocol/guard.js", () => ({
  assertMayActAs: () => undefined,
}));
vi.mock("../../middleware/api-key-auth.js", async () => {
  const { publicProcedure } = await import("../../trpc.js");
  return {
    scopedProcedure: () =>
      publicProcedure.use(({ ctx, next }) =>
        next({ ctx: { ...(ctx as object), scopes: [] } as never })
      ),
  };
});
vi.mock("../../routers/agent-users.js", () => ({
  queryAgentUsers: async () => h.roster,
}));
vi.mock("../personalities/personalities.js", () => ({
  listPersonalities: async () => h.listed,
  resolveTurnPersonality: async () => ({
    ok: true,
    personality: h.personality
      ? {
          ...h.personality,
          instructions: "",
          contextRefs: [],
          toolEmphasis: [],
          modelTier: null,
        }
      : null,
  }),
}));
// A space's brief (its own suites): here only the `always` refs it serves.
vi.mock("../discover/space-brief.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  buildSpaceBrief: async ({ workspaceId }: { workspaceId: string }) => ({
    skills: (h.alwaysRefs[workspaceId] ?? []).map((slug) => ({
      slug,
      mode: "always",
    })),
  }),
}));
vi.mock("../../access/door.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  canRead: async () => true,
  userPrincipal: (userId: string) => ({ userId }),
}));
vi.mock("../agent-identity-service.js", () => ({
  getAgentFocusWorkspaceId: async () => null,
}));

import {
  apiKeys,
  governanceRules,
  links,
  podMembers,
  projectMembers,
  skills,
  spaceAccess,
  users,
  workspaceMembers,
  workspaces,
} from "@synap/database/schema";
import { pgliteTableDdl } from "../../__tests__/pglite-ddl.js";

const { readAgentReach, readReachesNow } = await import("./agent-reach.js");
const { readKnowhowOverview } = await import("./overview.js");
// The read imports the hub skills router on first use (the whole skills
// router behind it): load it at collection, so a cold import under a busy
// runner never spends the first test's 30 s (measured: 5 s idle, 30 s on a
// loaded devbox).
await import("../../routers/hub-protocol/skills.js");
await import("../../routers/hub-protocol/index.js");

const PERSON = "person-1";
const OTHER = "person-2";
const RUNS = "agent-runs"; // the pod runs it (Managed by Synap)
const OUTSIDE = "agent-outside"; // connects by itself

type Seed = {
  name: string;
  slug?: string | null;
  body?: string;
  userId?: string;
  scope?: "pod" | "user" | "workspace";
  kind?: string;
  approved?: boolean;
  category?: string | null;
  metadata?: unknown;
  agentTypes?: string[] | null;
  workspaceId?: string;
  description?: string;
};

async function seed(s: Seed): Promise<string> {
  const id = randomUUID();
  await h.client!.query(
    `insert into skills (id, user_id, slug, kind, scope, name, body, status, approved, category, metadata, agent_types, workspace_id, description)
     values ($1,$2,$3,$4,$5,$6,$7,'active',$8,$9,$10,$11,$12,$13)`,
    [
      id,
      s.userId ?? PERSON,
      s.slug === undefined ? null : s.slug,
      s.kind ?? "instruction",
      s.scope ?? "pod",
      s.name,
      s.body ?? `${s.name}.`,
      s.approved ?? true,
      s.category ?? null,
      s.metadata === undefined ? null : JSON.stringify(s.metadata),
      s.agentTypes ? JSON.stringify(s.agentTypes) : null,
      s.workspaceId ?? null,
      s.description ?? null,
    ]
  );
  return id;
}

const ids: Record<string, string> = {};

beforeAll(async () => {
  await h.client!.exec(pgliteTableDdl(skills));
  await h.client!.exec(pgliteTableDdl(links));
  ids.mustProse = await seed({
    name: "Never delete a client file",
    slug: "rules/never-delete",
    body: "Never delete a client file.",
    category: "rule",
    metadata: { strength: "must" },
  });
  ids.loopRule = await seed({
    name: "Cite where a number comes from",
    body: "Cite where a number comes from.",
    category: "rule",
    metadata: {
      rule: {
        v: 1,
        intent: "Cite where a number comes from.",
        scope: { kind: "pod" },
        behaviours: [],
        createdAt: "2026-12-01T00:00:00.000Z",
      },
    },
  });
  ids.hugeRule = await seed({
    name: "The whole handbook",
    slug: "rules/handbook",
    body: "y".repeat(2_100 * 4),
    category: "rule",
  });
  ids.deploy = await seed({
    name: "Deploy runbook",
    slug: "deploy-runbook",
    agentTypes: ["coder"],
  });
  ids.weekly = await seed({
    name: "Weekly review",
    slug: "weekly-review",
    scope: "user",
  });
  ids.persona = await seed({
    name: "Brand checklist",
    slug: "brand-checklist",
  });
  ids.othersOwn = await seed({
    name: "Someone else's notes",
    slug: "their-notes",
    scope: "user",
    userId: OTHER,
  });
  ids.unapproved = await seed({
    name: "Not yet on",
    slug: "not-yet",
    approved: false,
  });
  // A rule whose fact skill is turned off: the edge is the store.
  ids.offFact = await seed({
    name: "Invoice follow-up",
    slug: "invoice-follow-up",
    approved: false,
  });
  ids.chase = await seed({
    name: "Chase an unpaid invoice within 2 days",
    slug: "rules/chase-invoice",
    category: "rule",
  });
  ids.onFact = await seed({ name: "Client tone", slug: "client-tone" });
  ids.tone = await seed({
    name: "Write to clients with vous",
    slug: "rules/vous",
    category: "rule",
  });
  for (const [fact, rule] of [
    [ids.offFact, ids.chase],
    [ids.onFact, ids.tone],
  ]) {
    await h.client!.query(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata, state, created_at)
       values ($1,'skill',$2,'skill',$3,'documents','{}','active', now())`,
      [randomUUID(), fact, rule]
    );
  }
  h.roster = [
    {
      id: RUNS,
      name: "Synap AI",
      createdByUserId: PERSON,
      createdVia: "system",
      isPersonalAgent: true,
      agentType: "assistant",
    },
    {
      id: OUTSIDE,
      name: "Claude Code",
      createdByUserId: PERSON,
      createdVia: "cli",
      isPersonalAgent: false,
      agentType: "claude-code",
    },
  ];
});

const byId = (items: Array<{ id: string }>, id: string) =>
  items.find((i) => i.id === id) as Record<string, unknown> | undefined;

describe("an agent the pod runs: what its turn gets", () => {
  it("rules always (with their strength), a too-long one skipped, other agent types left out", async () => {
    h.personality = {
      slug: "commercial",
      name: "Commercial",
      skills: ["brand-checklist"],
    };
    const r = await readAgentReach({ viewerUserId: PERSON, agentUserId: RUNS });
    expect(r.agent.delivery).toBe("turn");

    const must = byId(r.rules, ids.mustProse);
    expect(must).toMatchObject({
      reaches: "always",
      strength: "must",
      from: { kind: "pod" },
      tier: "rule",
    });
    expect(byId(r.rules, ids.loopRule)).toMatchObject({
      reaches: "always",
      strength: "guidance",
    });
    expect(byId(r.rules, ids.hugeRule)).toMatchObject({ skipped: "too-long" });

    expect(byId(r.skills, ids.deploy)).toMatchObject({
      reaches: "no",
      notBecause: "agent-type",
      agentTypes: ["coder"],
    });
    expect(byId(r.skills, ids.weekly)).toMatchObject({
      from: { kind: "person", userId: PERSON },
      reaches: "when-it-fits",
    });
    expect(byId(r.skills, ids.persona)).toMatchObject({
      reaches: "always",
      fromPersonality: { slug: "commercial", name: "Commercial" },
    });
    expect(r.personality).toEqual({ slug: "commercial", name: "Commercial" });

    // The floors of the row read itself.
    const all = [...r.rules, ...r.skills].map((i) => i.id);
    expect(all).not.toContain(ids.othersOwn);
    expect(all).not.toContain(ids.unapproved);
    expect(r.unavailable).toEqual([]);
  });

  it("the person's own skills are named to the person only", async () => {
    h.personality = null;
    const r = await readAgentReach({ viewerUserId: OTHER, agentUserId: RUNS });
    expect(byId(r.skills, ids.weekly)).toBeUndefined();
    expect(r.hiddenPersonal).toBe(1);
  });
});

describe("a rule whose skill is off", () => {
  it("is marked with the skill, from its real turn-on state; its words still reach", async () => {
    h.personality = null;
    const r = await readAgentReach({ viewerUserId: PERSON, agentUserId: RUNS });
    expect(byId(r.rules, ids.chase)).toMatchObject({
      blockedBy: "skill-off",
      factSkillId: ids.offFact,
      // The IS pushes the rule row whatever its fact skill's state.
      reaches: "always",
    });
    // A rule whose fact skill is on carries no mark.
    const tone = byId(r.rules, ids.tone);
    expect(tone?.reaches).toBe("always");
    expect(tone?.blockedBy).toBeUndefined();
    // The off skill itself reaches no turn (the read is approved-only).
    expect(byId(r.skills, ids.offFact)).toBeUndefined();
  });

  it("Reaches now carries the mark too", async () => {
    const now = await readReachesNow({
      viewerUserId: PERSON,
      skillId: ids.chase,
    });
    expect(now.agents.find((a) => a.agentUserId === RUNS)).toMatchObject({
      blockedBy: "skill-off",
      factSkillId: ids.offFact,
    });
  });
});

describe("an agent that connects from outside: nothing is pushed", () => {
  it("a rule with a slug loads when it fits; a rule with none never reaches it", async () => {
    const r = await readAgentReach({
      viewerUserId: PERSON,
      agentUserId: OUTSIDE,
    });
    expect(r.agent.delivery).toBe("connects");
    expect(byId(r.rules, ids.mustProse)).toMatchObject({
      reaches: "when-it-fits",
      strength: "must",
    });
    expect(byId(r.rules, ids.loopRule)).toMatchObject({
      reaches: "no",
      notBecause: "no-ref",
    });
    // The load door filters nothing by agent type.
    expect(byId(r.skills, ids.deploy)).toMatchObject({
      reaches: "when-it-fits",
    });
    // No rule's words are in its context: nothing reads "always".
    expect([...r.rules, ...r.skills].some((i) => i.reaches === "always")).toBe(
      false
    );
  });

  it("an agent the viewer cannot list is not found", async () => {
    await expect(
      readAgentReach({ viewerUserId: PERSON, agentUserId: "nobody" })
    ).rejects.toThrow(/not found/i);
  });
});

describe("Reaches now: the agents one rule reaches", () => {
  it("a pod-wide Must prose rule reaches both agents, each its own way", async () => {
    h.personality = null;
    const now = await readReachesNow({
      viewerUserId: PERSON,
      skillId: ids.mustProse,
    });
    expect(now.kind).toBe("rule");
    expect(now.spaces).toEqual({ kind: "everywhere" });
    expect(now.agents.map((a) => [a.agentUserId, a.reaches]).sort()).toEqual([
      [OUTSIDE, "when-it-fits"],
      [RUNS, "always"],
    ]);
    // A person's own Synap AI is named as one (drawn as the AI tile); no
    // other agent carries the flag.
    expect(
      now.agents.map((a) => [a.agentUserId, a.synapAi ?? false]).sort()
    ).toEqual([
      [OUTSIDE, false],
      [RUNS, true],
    ]);
    expect(now.unreadAgents).toBe(0);
  });

  it("a rule-loop rule (no slug) reaches only the agent the pod runs", async () => {
    const now = await readReachesNow({
      viewerUserId: PERSON,
      skillId: ids.loopRule,
    });
    expect(now.agents.map((a) => a.agentUserId)).toEqual([RUNS]);
  });

  it("a rule over the tier reaches no one's words: named as skipped", async () => {
    const now = await readReachesNow({
      viewerUserId: PERSON,
      skillId: ids.hugeRule,
    });
    const runs = now.agents.find((a) => a.agentUserId === RUNS);
    expect(runs).toMatchObject({ skipped: "too-long" });
  });
});

describe("Know-how overview", () => {
  const SPACE = randomUUID();
  const extra: Record<string, string> = {};
  const overview = () =>
    readKnowhowOverview({ viewerUserId: PERSON, access: {} as never });

  beforeAll(async () => {
    for (const table of [
      workspaces,
      workspaceMembers,
      users,
      apiKeys,
      podMembers,
      projectMembers,
      spaceAccess,
      governanceRules,
    ]) {
      await h.client!.exec(pgliteTableDdl(table));
    }
    await h.client!.query(
      `insert into workspaces (id, owner_id, name, settings) values ($1,$2,'Builder','{}')`,
      [SPACE, PERSON]
    );
    for (const [revoked, expires] of [
      [null, null],
      [null, null],
      ["2026-01-01", null],
      [null, "2026-01-01"],
    ]) {
      await h.client!.query(
        `insert into governance_rules (id, scope_kind, workspace_id, revoked_at, expires_at) values ($1,'pod',null,$2,$3)`,
        [randomUUID(), revoked, expires]
      );
    }
    extra.ended = await seed({
      name: "Offer the launch discount",
      slug: "rules/discount",
      category: "rule",
      metadata: {
        rule: {
          v: 1,
          intent: "Offer the launch discount.",
          scope: { kind: "pod" },
          behaviours: [],
          createdAt: "2026-01-01T00:00:00.000Z",
          expiresAt: "2026-02-01T00:00:00.000Z",
        },
      },
    });
    extra.spaceRule = await seed({
      name: "Never push to main",
      slug: "rules/no-push",
      category: "rule",
      scope: "workspace",
      workspaceId: SPACE,
    });
    extra.spaceAlways = await seed({
      name: "Brand voice",
      slug: "brand-voice",
      description: "When writing in public",
    });
    h.alwaysRefs[SPACE] = ["brand-voice"];
    h.listed = [{ slug: "dev", name: "Dev", skills: ["Brand checklist"] }];
  });

  it("names the same agents as Reaches now, for every item", async () => {
    h.personality = null;
    const o = await overview();
    expect(o.items.length).toBeGreaterThan(8);
    for (const item of o.items) {
      const now = await readReachesNow({
        viewerUserId: PERSON,
        skillId: item.id,
      });
      expect([item.name, item.reach.map((a) => a.agentUserId)]).toEqual([
        item.name,
        now.agents.map((a) => a.agentUserId),
      ]);
      expect(item.reachCount).toBe(now.agents.length);
    }
    expect(o.unreadAgents).toBe(0);
  });

  it("says how each is delivered, and why", async () => {
    h.personality = null;
    const o = await overview();
    const get = (id: string) => o.items.find((i) => i.id === id)!;

    expect(get(ids.mustProse)).toMatchObject({
      delivery: "every-turn",
      everyTurnBecause: [{ kind: "pod" }],
      strength: "must",
    });
    expect(get(ids.mustProse).reach).toEqual([
      { agentUserId: RUNS, delivery: "pushed" },
      { agentUserId: OUTSIDE, delivery: "on-request" },
    ]);
    expect(get(extra.spaceRule)).toMatchObject({
      delivery: "every-turn",
      everyTurnBecause: [{ kind: "space", workspaceId: SPACE }],
      appliesIn: { kind: "space", workspaceId: SPACE },
    });
    // Declared "always" by a space, though it applies everywhere.
    expect(get(extra.spaceAlways)).toMatchObject({
      delivery: "every-turn",
      everyTurnBecause: [{ kind: "space", workspaceId: SPACE }],
      when: "When writing in public",
    });
    // Named by a personality, by its display name.
    expect(get(ids.persona)).toMatchObject({
      delivery: "every-turn",
      everyTurnBecause: [{ kind: "personality", slug: "dev", name: "Dev" }],
    });
    expect(get(ids.persona).noTrigger).toBe(true);
    expect(get(extra.spaceAlways).noTrigger).toBeUndefined();
    expect(get(ids.mustProse).noTrigger).toBeUndefined();
  });

  it("an ended rule, an off skill, a skipped rule, a rule whose skill is off", async () => {
    const o = await overview();
    const get = (id: string) => o.items.find((i) => i.id === id)!;

    expect(get(extra.ended)).toMatchObject({
      delivery: "ended",
      expiresAt: "2026-02-01T00:00:00.000Z",
      everyTurnBecause: [],
      reachCount: 0,
    });
    expect(get(ids.unapproved)).toMatchObject({
      delivery: "off",
      reachCount: 0,
    });
    expect(get(ids.hugeRule)).toMatchObject({
      delivery: "when-it-fits",
      skipped: "too-long",
    });
    expect(
      get(ids.hugeRule).reach.find((a) => a.agentUserId === RUNS)?.delivery
    ).toBe("not-sent");
    expect(get(ids.chase)).toMatchObject({
      blockedBy: "skill-off",
      factSkillId: ids.offFact,
    });
    // Another person's own rows are not listed.
    expect(o.items.some((i) => i.id === ids.othersOwn)).toBe(false);
  });

  it("room per lens is a ratio, exceptions are the live ones, no size leaves", async () => {
    const o = await overview();
    const room = new Map(o.lenses.map((l) => [l.workspaceId, l.roomUsed]));
    expect([...room.keys()]).toEqual([null, SPACE]);
    for (const used of room.values()) {
      expect(used).toBeGreaterThan(0);
      expect(used).toBeLessThanOrEqual(1);
    }
    expect(room.get(SPACE)!).toBeGreaterThanOrEqual(room.get(null)!);
    expect(o.exceptions).toEqual({ total: 2 });
    expect(JSON.stringify(o)).not.toMatch(/token/i);
  });

  it("a space whose read fails is marked, the rest is answered", async () => {
    h.personality = null;
    h.failSpace = SPACE;
    try {
      const o = await overview();
      const [everywhere, space] = o.lenses;
      expect(space).toEqual({ workspaceId: SPACE, unavailable: true });
      expect(everywhere!.unavailable).toBeUndefined();
      expect(everywhere!.roomUsed).toBeGreaterThan(0);
      expect(o.items.find((i) => i.id === ids.mustProse)).toMatchObject({
        delivery: "every-turn",
      });
      expect(o.unreadAgents).toBe(1);
    } finally {
      h.failSpace = null;
    }
  });

  // LAST: it seeds two long rules that change the room for everything after.
  it("another agent type's rule takes no room from a turn it is not in", async () => {
    h.personality = null;
    const long = (name: string, chars: number, createdAt: string) => ({
      name,
      category: "rule",
      metadata: {
        rule: {
          v: 1,
          intent: "x".repeat(chars),
          scope: { kind: "pod" },
          behaviours: [],
          createdAt,
        },
      },
    });
    // ~1,200 tokens, newer, for another type; ~1,000 tokens for every agent.
    // Together over the 2,000 rules tier; apart, each fits.
    const theirs = await seed({
      ...long("Coder only", 4_800, "2026-12-20T00:00:00.000Z"),
      agentTypes: ["claude-code"],
    });
    const everyones = await seed(
      long("For every agent", 4_000, "2026-12-19T00:00:00.000Z")
    );

    const o = await overview();
    const get = (id: string) => o.items.find((i) => i.id === id)!;
    expect(get(everyones).reach).toContainEqual({
      agentUserId: RUNS,
      delivery: "pushed",
    });
    expect(get(everyones)).toMatchObject({
      delivery: "every-turn",
      everyTurnBecause: [{ kind: "pod" }],
    });
    expect(get(everyones).skipped).toBeUndefined();
    // No agent of its type has a turn: not in every turn, and not "skipped".
    expect(get(theirs).delivery).toBe("when-it-fits");
    expect(get(theirs).skipped).toBeUndefined();
    const used = o.lenses.find((l) => l.workspaceId === null)!.roomUsed!;
    expect(used).toBeGreaterThan(0.5);
    expect(used).toBeLessThan(0.6);
  });
});
