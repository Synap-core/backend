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
 * space, and the hub key context (as `prose-rule.pglite.test.ts`). Not
 * covered here: a space's brief (`buildSpaceBrief` has its own suites; the
 * mirror's space tier is pinned in `turn-tiers.is-mirror.tripwire.test.ts`).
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
  createHubProtocolCallerContext: async (userId: string) => ({
    db: h.db,
    authenticated: true,
    userId,
    user: null,
    session: null,
    req: undefined,
    workspaceId: null,
    agentUserId: null,
  }),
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
vi.mock("../agent-identity-service.js", () => ({
  getAgentFocusWorkspaceId: async () => null,
}));

import { links, skills } from "@synap/database/schema";
import { pgliteTableDdl } from "../../__tests__/pglite-ddl.js";

const { readAgentReach, readReachesNow } = await import("./agent-reach.js");
// The read imports the hub skills router on first use (the whole skills
// router behind it): load it at collection, so a cold import under a busy
// runner never spends the first test's 30 s (measured: 5 s idle, 30 s on a
// loaded devbox).
await import("../../routers/hub-protocol/skills.js");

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
};

async function seed(s: Seed): Promise<string> {
  const id = randomUUID();
  await h.client!.query(
    `insert into skills (id, user_id, slug, kind, scope, name, body, status, approved, category, metadata, agent_types)
     values ($1,$2,$3,$4,$5,$6,$7,'active',$8,$9,$10,$11)`,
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
