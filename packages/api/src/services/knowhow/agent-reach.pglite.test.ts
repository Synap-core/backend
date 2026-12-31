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
 *  - an agent that connects from outside is SENT the standing rules at start
 *    (the standing read's, slug or not) and no skill body; a send older than a
 *    rule's edit reads "not sent since your edit";
 *  - the standing read itself: the exact STANDING RULES bytes the IS writes
 *    (an oracle written here from the IS's rules, not from the mirror), the
 *    same text a pod-run turn's inputs give, its fences (house agent, the
 *    key's grant, another person's key), its version stamp and its budget
 *    (rules tier only,
 *    every-turn skills named, never their bodies);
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
  /** The connected agent's own default (`users.agent_role`). */
  agentDefault: null as null | {
    slug: string;
    name: string;
    skills: string[];
  },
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
const asTurnPersonality = (
  p: null | { slug: string; name: string; skills: string[] }
) =>
  p
    ? {
        ...p,
        instructions: "",
        contextRefs: [],
        toolEmphasis: [],
        modelTier: null,
      }
    : null;
vi.mock("../personalities/personalities.js", () => ({
  agentDefaultPersonality: async () => asTurnPersonality(h.agentDefault),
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
  agentStandingServed,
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
import type { KeyGrant } from "@synap/database";
import { estimateSkillTokens } from "@synap-core/types/space-brief";
import { STANDING_RULES_TIER_TOKENS } from "../rules/index.js";
import { pgliteTableDdl } from "../../__tests__/pglite-ddl.js";
import { placeTurnSkills } from "./turn-tiers.js";

const { readAgentReach, readReachesNow, readTurnInputs } =
  await import("./agent-reach.js");
const { readStandingForAgent } = await import("./standing-for-agent.js");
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
  /** The row's `created_at` (a rule's order in the block); default now. */
  createdAt?: string;
  workspaceId?: string;
  description?: string;
};

async function seed(s: Seed): Promise<string> {
  const id = randomUUID();
  await h.client!.query(
    `insert into skills (id, user_id, slug, kind, scope, name, body, status, approved, category, metadata, agent_types, workspace_id, description, created_at)
     values ($1,$2,$3,$4,$5,$6,$7,'active',$8,$9,$10,$11,$12,$13,coalesce($14::timestamptz, now()))`,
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
      s.createdAt ?? null,
    ]
  );
  return id;
}

const ids: Record<string, string> = {};

beforeAll(async () => {
  await h.client!.exec(pgliteTableDdl(skills));
  await h.client!.exec(pgliteTableDdl(links));
  await h.client!.exec(pgliteTableDdl(agentStandingServed));
  ids.mustProse = await seed({
    name: "Never delete a client file",
    slug: "rules/never-delete",
    body: "Never delete a client file.",
    category: "rule",
    metadata: { strength: "must" },
    createdAt: "2026-12-04T00:00:00.000Z",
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
    createdAt: "2026-12-01T00:00:00.000Z",
  });
  ids.hugeRule = await seed({
    name: "The whole handbook",
    slug: "rules/handbook",
    body: "y".repeat(2_100 * 4),
    category: "rule",
    createdAt: "2026-12-07T00:00:00.000Z",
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
    createdAt: "2026-12-05T00:00:00.000Z",
  });
  ids.onFact = await seed({ name: "Client tone", slug: "client-tone" });
  ids.tone = await seed({
    name: "Write to clients with vous",
    slug: "rules/vous",
    category: "rule",
    createdAt: "2026-12-06T00:00:00.000Z",
  });
  // For one agent type only (the connected agent's): in ITS standing text.
  ids.testsRule = await seed({
    name: "Run the tests before a push",
    slug: "rules/tests-before-push",
    category: "rule",
    agentTypes: ["claude-code"],
    createdAt: "2026-12-09T00:00:00.000Z",
  });
  // The person's own rule, its words not starting with its name.
  ids.myTone = await seed({
    name: "My tone",
    body: "Keep it short.",
    category: "rule",
    scope: "user",
    createdAt: "2026-12-08T00:00:00.000Z",
  });
  // Core DNA: in every turn, its body never in the standing read.
  ids.core = await seed({
    name: "Where the work is",
    slug: "where-the-work-is",
    body: "CORE-BODY-7f3a",
    metadata: { autoLoad: true },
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
    expect(byId(r.rules, ids.myTone)).toBeUndefined();
    expect(r.hiddenPersonal).toBe(2);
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

describe("an agent that connects from outside: sent its rules at start", () => {
  it("its standing rules always reach, slug or not; skills load by name", async () => {
    const r = await readAgentReach({
      viewerUserId: PERSON,
      agentUserId: OUTSIDE,
    });
    expect(r.agent.delivery).toBe("connects");
    expect(byId(r.rules, ids.mustProse)).toMatchObject({
      reaches: "always",
      sentBy: "session-start",
      strength: "must",
    });
    expect(byId(r.rules, ids.loopRule)).toMatchObject({
      reaches: "always",
      sentBy: "session-start",
    });
    // Never sent anything yet: no time, and nothing to call stale.
    expect(r.lastSentAt).toBeUndefined();
    expect(r.rules.some((i) => i.editedSinceSent)).toBe(false);
    expect(byId(r.rules, ids.hugeRule)).toMatchObject({ skipped: "too-long" });
    expect(byId(r.rules, ids.hugeRule)?.sentBy).toBeUndefined();
    // Core DNA is named at start, never pushed.
    expect(byId(r.skills, ids.core)).toMatchObject({
      reaches: "when-it-fits",
      namedAtStart: true,
    });
    // The load door filters nothing by agent type.
    expect(byId(r.skills, ids.deploy)).toMatchObject({
      reaches: "when-it-fits",
    });
    // No skill's body is in its context.
    expect(r.skills.some((i) => i.reaches === "always")).toBe(false);
  });

  it("a send older than a rule's edit: not sent since your edit", async () => {
    h.personality = null;
    const current = await standingFor();
    if (!current.served) throw new Error(`refused: ${current.why}`);
    const stamp = async (version: string, at: string) => {
      await h.client!.exec(`delete from agent_standing_served`);
      await h.client!.query(
        `insert into agent_standing_served (agent_user_id, channel, version, served_at)
         values ($1, 'orient', $2, $3)`,
        [OUTSIDE, version, at]
      );
      return readReachesNow({
        viewerUserId: PERSON,
        skillId: ids.mustProse,
      });
    };
    const outside = (now: Awaited<ReturnType<typeof readReachesNow>>) =>
      now.agents.find((a) => a.agentUserId === OUTSIDE);
    try {
      const long = "2026-01-01T00:00:00.000Z";
      const stale = await stamp("an-older-version", long);
      expect(outside(stale)).toMatchObject({
        sentBy: "session-start",
        lastSentAt: long,
        editedSinceSent: true,
      });
      // The CURRENT words were sent, however long ago: nothing is stale.
      const held = await stamp(current.standing.version, long);
      expect(outside(held)?.editedSinceSent).toBeUndefined();
      // Sent after the rule's last change.
      const later = await stamp("an-older-version", "2099-01-01T00:00:00.000Z");
      expect(outside(later)?.editedSinceSent).toBeUndefined();
      expect(outside(later)?.lastSentAt).toBe("2099-01-01T00:00:00.000Z");
    } finally {
      await h.client!.exec(`delete from agent_standing_served`);
    }
  });

  it("says the most frequent way it gets them, from that way's own stamp", async () => {
    h.personality = null;
    const at = (day: string) => `2099-01-${day}T00:00:00.000Z`;
    const stamp = (channel: string, served: string) =>
      h.client!.query(
        `insert into agent_standing_served (agent_user_id, channel, version, served_at)
         values ($1, $2, 'an-older-version', $3)`,
        [OUTSIDE, channel, served]
      );
    const read = () =>
      readAgentReach({ viewerUserId: PERSON, agentUserId: OUTSIDE });
    try {
      await h.client!.exec(`delete from agent_standing_served`);
      // Older than every rule's last change.
      await stamp("run", "2026-01-01T00:00:00.000Z");
      await stamp("orient", at("03"));
      const run = await read();
      expect(run).toMatchObject({
        sentBy: "run",
        lastSentAt: "2026-01-01T00:00:00.000Z",
      });
      expect(byId(run.rules, ids.mustProse)).toMatchObject({
        sentBy: "run",
        editedSinceSent: true,
      });
      await stamp("prompt", at("01"));
      const prompt = await read();
      expect(prompt).toMatchObject({ sentBy: "prompt", lastSentAt: at("01") });
      expect(byId(prompt.rules, ids.mustProse)).toMatchObject({
        sentBy: "prompt",
      });
      expect(
        byId(prompt.rules, ids.mustProse)?.editedSinceSent
      ).toBeUndefined();
      const now = await readReachesNow({
        viewerUserId: PERSON,
        skillId: ids.mustProse,
      });
      expect(now.agents.find((a) => a.agentUserId === OUTSIDE)).toMatchObject({
        sentBy: "prompt",
        lastSentAt: at("01"),
      });
    } finally {
      await h.client!.exec(`delete from agent_standing_served`);
    }
  });

  it("a bridge or worker stamp stops counting once newer words went out another way", async () => {
    h.personality = null;
    const stamp = (channel: string, version: string, served: string) =>
      h.client!.query(
        `insert into agent_standing_served (agent_user_id, channel, version, served_at)
         values ($1, $2, $3, $4)`,
        [OUTSIDE, channel, version, served]
      );
    try {
      await h.client!.exec(`delete from agent_standing_served`);
      await stamp("prompt", "v1", "2099-01-01T00:00:00.000Z");
      // The same words again at start: the bridge still holds them.
      await stamp("orient", "v1", "2099-01-02T00:00:00.000Z");
      expect(
        await readAgentReach({ viewerUserId: PERSON, agentUserId: OUTSIDE })
      ).toMatchObject({ sentBy: "prompt" });
      // New words at start, none by the bridge since: it is gone.
      await stamp("session-start", "v2", "2099-01-05T00:00:00.000Z");
      expect(
        await readAgentReach({ viewerUserId: PERSON, agentUserId: OUTSIDE })
      ).toMatchObject({
        sentBy: "session-start",
        lastSentAt: "2099-01-05T00:00:00.000Z",
      });
    } finally {
      await h.client!.exec(`delete from agent_standing_served`);
    }
  });

  it("the agent the pod runs is never said to be sent anything", async () => {
    const r = await readAgentReach({ viewerUserId: PERSON, agentUserId: RUNS });
    expect(r.lastSentAt).toBeUndefined();
    expect([...r.rules, ...r.skills].some((i) => i.sentBy)).toBe(false);
  });

  it("the agent the pod runs does not get a rule scoped to another type", async () => {
    const r = await readAgentReach({ viewerUserId: PERSON, agentUserId: RUNS });
    expect(byId(r.rules, ids.testsRule)).toMatchObject({
      reaches: "no",
      notBecause: "agent-type",
    });
  });

  it("an agent the viewer cannot list is not found", async () => {
    await expect(
      readAgentReach({ viewerUserId: PERSON, agentUserId: "nobody" })
    ).rejects.toThrow(/not found/i);
  });
});

describe("Reaches now: the agents one rule reaches", () => {
  it("a pod-wide Must prose rule reaches both agents, each its own way", async () => {
    // One in its turn, the other sent at start.
    h.personality = null;
    const now = await readReachesNow({
      viewerUserId: PERSON,
      skillId: ids.mustProse,
    });
    expect(now.kind).toBe("rule");
    expect(now.spaces).toEqual({ kind: "everywhere" });
    expect(now.agents.map((a) => [a.agentUserId, a.reaches]).sort()).toEqual([
      [OUTSIDE, "always"],
      [RUNS, "always"],
    ]);
    expect(now.agents.map((a) => [a.agentUserId, a.sentBy]).sort()).toEqual([
      [OUTSIDE, "session-start"],
      [RUNS, undefined],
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

  it("a rule-loop rule (no slug) reaches both: its words are sent", async () => {
    const now = await readReachesNow({
      viewerUserId: PERSON,
      skillId: ids.loopRule,
    });
    expect(now.agents.map((a) => a.agentUserId).sort()).toEqual([
      OUTSIDE,
      RUNS,
    ]);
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

// ── The standing read (K2 W0) ───────────────────────────────────────────────

const SPACE_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SPACE_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const grantOf = (...scopes: Array<Record<string, unknown>>): KeyGrant =>
  ({ scopes, clientId: null }) as never;
const outsideRow = () =>
  h.roster.find((a) => a.id === OUTSIDE) as unknown as Parameters<
    typeof readStandingForAgent
  >[0]["agent"];
const standingFor = (
  over: Partial<Parameters<typeof readStandingForAgent>[0]> = {}
) =>
  readStandingForAgent({
    agent: outsideRow(),
    workspaceId: null,
    grant: null,
    keyPersonUserId: PERSON,
    ...over,
  });

/**
 * THE ORACLE: the STANDING RULES section the IS writes
 * (`dynamic-skill-loader.ts` `loadInstructionSkillsContent`), by ITS rules,
 * for the fixture above, written by hand: the header, then each rule that
 * fits, newest first, `- <intent>` when the intent starts with the name, else
 * `- **<name>** — <intent>`. The 2,100-token handbook is over the tier.
 */
const IS_HEADER =
  "## STANDING RULES — the user's own rules, always in effect\n" +
  "Follow these on every turn unless the user says otherwise.\n\n";
const ORACLE_LINES = [
  "- Run the tests before a push.", // 12-09, claude-code only
  "- **My tone** — Keep it short.", // 12-08, the person's own
  "- Write to clients with vous.", // 12-06
  "- Chase an unpaid invoice within 2 days.", // 12-05
  "- Never delete a client file.", // 12-04
  "- Cite where a number comes from.", // 12-01, the loop rule's intent
];

describe("the standing read: the bytes a pod-run turn receives", () => {
  it("is the IS's STANDING RULES section, byte for byte, for the agent's type", async () => {
    h.personality = null;
    h.agentDefault = null;
    const read = await standingFor();
    if (!read.served) throw new Error(`refused: ${read.why}`);
    expect(read.standing.text).toBe(IS_HEADER + ORACLE_LINES.join("\n"));
    expect(read.standing.version).toMatch(/^[0-9a-f]{16}$/);
    expect(read.standing.rules.find((r) => r.id === ids.mustProse)).toEqual({
      id: ids.mustProse,
      name: "Never delete a client file",
      strength: "must",
    });
  });

  it("parity: the pod-run turn's own inputs and placement give the same text", async () => {
    h.personality = null;
    h.agentDefault = null;
    const turn = await readTurnInputs(PERSON, null);
    const podRun = placeTurnSkills({
      rows: turn.rows,
      agentType: "claude-code",
      spaceAlwaysSlugs: turn.spaceAlwaysSlugs,
      personality: turn.personality,
    });
    const read = await standingFor();
    if (!read.served) throw new Error(`refused: ${read.why}`);
    expect(read.standing.text).toBe(podRun.standingText);
    // The agent the pod runs (another type) gets the same rules, less the one
    // scoped to claude-code: its always-reaching rules are the oracle's.
    const runs = await readAgentReach({
      viewerUserId: PERSON,
      agentUserId: RUNS,
    });
    expect(
      runs.rules
        .filter((r) => r.reaches === "always")
        .map((r) => r.id)
        .sort()
    ).toEqual(
      read.standing.rules
        .map((r) => r.id)
        .filter((id) => id !== ids.testsRule)
        .sort()
    );
  });

  it("the version moves when the served words move", async () => {
    const before = await standingFor();
    await h.client!.query(`update skills set body = $1 where id = $2`, [
      "Never delete a client file, ever.",
      ids.mustProse,
    ]);
    const after = await standingFor();
    await h.client!.query(`update skills set body = $1 where id = $2`, [
      "Never delete a client file.",
      ids.mustProse,
    ]);
    if (!before.served || !after.served) throw new Error("refused");
    expect(after.standing.text).toContain(
      "- Never delete a client file, ever."
    );
    expect(after.standing.version).not.toBe(before.standing.version);
  });

  it("the version moves when a rule's strength moves, its words unchanged", async () => {
    const strength = (value: string) =>
      h.client!.query(`update skills set metadata = $1 where id = $2`, [
        JSON.stringify({ strength: value }),
        ids.mustProse,
      ]);
    const before = await standingFor();
    await strength("guidance");
    const after = await standingFor();
    await strength("must");
    if (!before.served || !after.served) throw new Error("refused");
    expect(after.standing.text).toBe(before.standing.text);
    expect(after.standing.version).not.toBe(before.standing.version);
  });
});

describe("the standing read's fences", () => {
  it("never for an agent the pod runs: its turn already carries the words", async () => {
    const runs = h.roster.find((a) => a.id === RUNS) as never;
    expect(await standingFor({ agent: runs })).toEqual({
      served: false,
      why: "house-agent",
    });
  });

  it("a key that could not load a skill is served nothing", async () => {
    expect(await standingFor({ grant: grantOf({ permissions: [] }) })).toEqual({
      served: false,
      why: "grant",
    });
  });

  it("a key pinned to another space: refused, never an empty block", async () => {
    const inA = grantOf({
      permissions: ["skill.read"],
      workspaceIds: [SPACE_A],
    });
    // Asked in a space its grant does not reach.
    expect(await standingFor({ grant: inA, workspaceId: SPACE_B })).toEqual({
      served: false,
      why: "grant",
    });
    // Asked outside any space: pod-wide and personal rules, which a space
    // pin does not read.
    expect(await standingFor({ grant: inA })).toEqual({
      served: false,
      why: "grant",
    });
  });

  it("a full-access key is served what the agent's own read gives", async () => {
    const open = await standingFor({ grant: grantOf({ permissions: ["*"] }) });
    const bare = await standingFor();
    expect(open).toEqual(bare);
  });

  it("another person's key is served nothing: the read runs as the agent's person", async () => {
    for (const workspaceId of [null, SPACE_A]) {
      expect(
        await standingFor({ keyPersonUserId: OTHER, workspaceId })
      ).toEqual({ served: false, why: "person" });
    }
    // Its own person's key gets the person's own rules.
    const own = await standingFor();
    if (!own.served) throw new Error(`refused: ${own.why}`);
    expect(own.standing.rules.map((r) => r.id)).toContain(ids.myTone);
  });
});

describe("the standing read's budget", () => {
  it("the rules tier only; every-turn skills named, never their bodies", async () => {
    // The space's personality is NOT what it wears; its own default is.
    h.personality = {
      slug: "commercial",
      name: "Commercial",
      skills: ["weekly-review"],
    };
    h.agentDefault = {
      slug: "reviewer",
      name: "Reviewer",
      skills: ["brand-checklist"],
    };
    const read = await standingFor();
    h.personality = null;
    h.agentDefault = null;
    if (!read.served) throw new Error(`refused: ${read.why}`);
    const { standing } = read;

    const lines = standing.text.slice(IS_HEADER.length).split("\n");
    expect(
      lines.reduce((n, l) => n + estimateSkillTokens(l), 0)
    ).toBeLessThanOrEqual(STANDING_RULES_TIER_TOKENS);
    expect(standing.skipped).toEqual([
      { id: ids.hugeRule, name: "The whole handbook", why: "too-long" },
    ]);
    expect(standing.text).not.toContain("yyyy");

    expect(standing.everyTurnSkills).toEqual(
      expect.arrayContaining([
        {
          id: ids.core,
          name: "Where the work is",
          ref: "where-the-work-is",
          why: "core",
        },
        {
          id: ids.persona,
          name: "Brand checklist",
          ref: "brand-checklist",
          why: "personality",
        },
      ])
    );
    expect(standing.everyTurnSkills.map((s) => s.id)).not.toContain(ids.weekly);
    expect(JSON.stringify(read)).not.toContain("CORE-BODY-7f3a");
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
    for (const [verdict, revoked, expires] of [
      ["deny", null, null],
      ["auto", null, null],
      ["propose", "2026-01-01", null],
      ["propose", null, "2026-01-01"],
    ]) {
      await h.client!.query(
        `insert into governance_rules (id, scope_kind, workspace_id, verdict, revoked_at, expires_at) values ($1,'pod',null,$2,$3,$4)`,
        [randomUUID(), verdict, revoked, expires]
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
      { agentUserId: OUTSIDE, delivery: "pushed" },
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
      description: "When writing in public",
    });
    // The row's own words, or null: never left out.
    expect(get(ids.mustProse).description).toBeNull();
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
    // Counted per verdict too: an ended one is in no count.
    expect(o.exceptions).toEqual({
      total: 2,
      byVerdict: { auto: 1, propose: 0, deny: 1 },
    });
    // Every agent was walked: the roster's size is the agents named.
    expect(o.capped).toBe(false);
    expect(o.agentsTotal).toBe(o.agents.length);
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
      // Both: the connected agent's standing read reads that space too.
      expect(o.unreadAgents).toBe(2);
    } finally {
      h.failSpace = null;
    }
  });

  it("a rule that expires leaves both readers, and moves the version, with no write", async () => {
    h.personality = null;
    const id = await seed({
      name: "Offer the winter price",
      category: "rule",
      metadata: {
        rule: {
          v: 1,
          intent: "Offer the winter price.",
          scope: { kind: "pod" },
          behaviours: [],
          expiresAt: "2099-01-01T00:00:00.000Z",
        },
      },
    });
    const both = async () => {
      const read = await standingFor();
      if (!read.served) throw new Error(`refused: ${read.why}`);
      const turn = await readTurnInputs(PERSON, null);
      return {
        version: read.standing.version,
        connected: read.standing.text.includes("Offer the winter price."),
        turn: turn.rows.some((r) => r.id === id),
      };
    };
    try {
      const before = await both();
      expect(before).toMatchObject({ connected: true, turn: true });
      vi.useFakeTimers({ toFake: ["Date"], now: new Date("2099-01-02") });
      const after = await both();
      expect(after).toMatchObject({ connected: false, turn: false });
      expect(after.version).not.toBe(before.version);
    } finally {
      vi.useRealTimers();
      await h.client!.query(`delete from skills where id = $1`, [id]);
    }
  });

  it("a rule kept for coding agents reaches the one that writes code only", async () => {
    h.personality = null;
    const id = await seed({
      name: "Name a branch after its lane",
      category: "rule",
      agentTypes: ["coding-agent"],
    });
    try {
      const o = await overview();
      expect(o.items.find((i) => i.id === id)!.reach).toEqual([
        { agentUserId: OUTSIDE, delivery: "pushed" },
      ]);
    } finally {
      await h.client!.query(`delete from skills where id = $1`, [id]);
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
