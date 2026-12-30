/**
 * THE STANDING RULES REACH AN AGENT THAT CONNECTS (K2 W1, founder decision
 * k2-outside-agents, 22 Dec 2026), through the MCP door, on PGlite.
 *
 * Driven through the real `tools.execute` (orient and start_session: the
 * reply's `standing` block, `standing-reply.ts`) and the real
 * `synap_standing` handler, over the real standing read
 * (`readStandingForAgent`: hub `skills.getSkills` over real `skills` rows,
 * placed by the IS mirror) and the real served stamp (the 0564 migration's own
 * table). Each case is the input where a wrong delivery and the right one
 * differ:
 *  - the reply carries the words for the space the work is in (a session's,
 *    the pinned one, else the agent's focus), and the stamp is written;
 *  - an agent the pod runs gets NO block and no stamp (its turn has them);
 *  - a scoped key that may not read the rules gets `unavailable`, no words,
 *    never an error; another person's key gets `unavailable` too;
 *  - another person's "Only me" rule never reaches anyone else's agent;
 *  - `standingVersion` = the current version: `unchanged`, no words, no stamp;
 *  - the budget: rules newest first, whole, the ones left out counted and
 *    named; every-turn skills named up to the cap, the rest counted; a block
 *    that does not fit the reply gives way (`deferred`), unstamped;
 *  - `author: "me"`: only the rules the person wrote, whoever owns the row.
 *
 * Mocked (each the input, not the subject): the adapter's answer for orient
 * and start_session (what the handler said before the block is added), the
 * agent roster floor (`queryAgentUsers`, its own suites), the personality
 * resolution, the agent's focus space, the hub key context and the space read
 * door (as `services/knowhow/agent-reach.pglite.test.ts`), a space's brief.
 */

import {
  describe,
  it,
  expect,
  vi,
  beforeAll,
  beforeEach,
  afterAll,
  afterEach,
} from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  roster: [] as Array<Record<string, unknown>>,
  focus: null as null | string,
  /** The agent the key of an HTTP request acts as. */
  keyAgent: "",
  replies: {} as Record<string, string>,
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
vi.mock("../hub-protocol/utils.js", async (importOriginal) => ({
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
vi.mock("../hub-protocol/guard.js", () => ({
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
vi.mock("../agent-users.js", () => ({
  queryAgentUsers: async () => h.roster,
}));
// `agentDefaultPersonality` is REAL: the agent's `users.agent_role` over real
// `personalities` rows.
vi.mock("../../services/personalities/personalities.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  listPersonalities: async () => [],
  resolveTurnPersonality: async () => ({ ok: true, personality: null }),
}));
vi.mock("../../services/discover/space-brief.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  buildSpaceBrief: async () => ({ skills: [] }),
}));
vi.mock("../../access/door.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  canRead: async () => true,
  userPrincipal: (userId: string) => ({ userId }),
}));
vi.mock("../../services/agent-identity-service.js", () => ({
  getAgentFocusWorkspaceId: async () => h.focus,
}));
vi.mock("../../services/capability-briefs/resolve-skill-door.js", () => ({
  resolveSkillDoor: async () => "pod-mcp",
}));
// The HTTP door's key lookups, for `initialize` (the pointer line).
vi.mock("../../services/api-keys.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiKeyService: {
    validateApiKey: async () => ({
      id: "key-1",
      userId: "person-1",
      scope: ["mcp.read", "mcp.write"],
      keyType: "hub_inbound",
      workspaceId: null,
      linkedUserId: "person-1",
    }),
    isRevokedKey: async () => false,
  },
}));
vi.mock("../../access/key-identity.js", () => ({
  resolveKeyIdentity: async () => ({
    effectiveUserId: "person-1",
    agentUserId: h.keyAgent,
    isAgent: true,
    grant: null,
  }),
}));
vi.mock("../../access/guest-containment.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isGuestPrincipal: async () => false,
}));
vi.mock(
  "../../services/focus-sessions/session-runners.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    reportRunnerState: async () => 0,
  })
);
vi.mock("./tool-access.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadKeyToolAccess: async () => ({ profile: "full" }),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // Delivered after commit on a pod; here the row stays owed, to be read.
  dispatchOwed: async () => 0,
}));
vi.mock("./adapter.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./adapter.js")>()),
  executeMCPToolViaHubProtocol: async (name: string) => ({
    content: [{ type: "text", text: h.replies[name] ?? "{}" }],
  }),
}));

import { eq } from "drizzle-orm";
import type { drizzle } from "drizzle-orm/pglite";
import {
  apiKeys,
  events,
  governanceRules,
  grantRoles,
  personalities,
  podMembers,
  projectMembers,
  skills,
  spaceAccess,
  users,
  workspaceMembers,
  workspaces,
} from "@synap/database/schema";
import { readEvents, type EventsRead } from "@synap/database/read-events";
import {
  runWithClientName,
  runWithGrant,
  setSkillVersionContext,
  type KeyGrant,
} from "@synap/database";
import { pgliteSchemaDdl } from "../../__tests__/pglite-ddl.js";

const { tools } = await import("./tools/index.js");
const { ruleHandlers } = await import("./handlers/rule.js");
const { readPersonalityTooLong } =
  await import("../../services/knowhow/agent-reach.js");
const { STANDING_SKILLS_NAMED, standingPointerFor } =
  await import("../../services/knowhow/standing-delivery.js");
const { mcpHttpApp } = await import("./http-handler.js");
// The row read imports the hub skills router on first use: load it at
// collection, as the standing read's own suite does.
await import("../hub-protocol/skills.js");
await import("../hub-protocol/index.js");

const PERSON = "person-1";
const OTHER = "person-2";
const RUNS = "agent-runs"; // the pod runs it (Synap AI)
const OUTSIDE = "agent-outside"; // Claude Code, connects by itself
const CODEX = "agent-codex"; // another agent that connects (the budget cases)
const SPACE_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SPACE_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SESSION = "5e55e55e-5e55-4e55-8e55-5e55e55e5e55";

const MIGRATIONS = [
  "0564_agent_standing_served.sql",
  "0583_agent_standing_channels.sql",
  "0502_event_outbox.sql",
  "0554_skill_versions.sql",
].map((f) => resolve(__dirname, "../../../../database/migrations", f));

type Seed = {
  name: string;
  body: string;
  slug?: string;
  userId?: string;
  scope?: "pod" | "user" | "workspace";
  category?: string | null;
  approved?: boolean;
  metadata?: unknown;
  agentTypes?: string[];
  workspaceId?: string;
  createdAt: string;
};

async function seed(s: Seed): Promise<string> {
  const id = randomUUID();
  await h.client!.query(
    `insert into skills (id, user_id, slug, kind, scope, name, body, status, approved, category, metadata, agent_types, workspace_id, created_at)
     values ($1,$2,$3,'instruction',$4,$5,$6,'active',$7,$8,$9,$10,$11,$12::timestamptz)`,
    [
      id,
      s.userId ?? PERSON,
      s.slug ?? null,
      s.scope ?? "pod",
      s.name,
      s.body,
      s.approved ?? true,
      s.category === undefined ? "rule" : s.category,
      s.metadata === undefined ? null : JSON.stringify(s.metadata),
      s.agentTypes ? JSON.stringify(s.agentTypes) : null,
      s.workspaceId ?? null,
      s.createdAt,
    ]
  );
  return id;
}

beforeAll(async () => {
  // The tables the doors read, and the team roles beside them (`grant_roles`:
  // a person's seats are asked what they may read). Every schema table would
  // also let the session's other owed facts into `event_outbox`, which the
  // delivery history below counts.
  await h.client!.exec(
    pgliteSchemaDdl([
      skills,
      users,
      personalities,
      apiKeys,
      governanceRules,
      workspaces,
      workspaceMembers,
      podMembers,
      projectMembers,
      spaceAccess,
      events,
      grantRoles,
    ])
  );
  // The served stamp's table from its own migrations (primary key, channel
  // check and foreign key included): the upsert needs the key.
  for (const file of MIGRATIONS)
    await h.client!.exec(readFileSync(file, "utf8"));
  for (const id of [PERSON, OTHER, RUNS, OUTSIDE, CODEX])
    await h.client!.query(`insert into users (id) values ($1)`, [id]);
  for (const ws of [SPACE_A, SPACE_B])
    await h.client!.query(
      `insert into workspaces (id, owner_id, name, settings) values ($1,$2,$3,'{}')`,
      [ws, PERSON, ws === SPACE_A ? "Builder" : "Studio"]
    );

  await seed({
    name: "Never delete a client file",
    body: "Never delete a client file.",
    metadata: { strength: "must" },
    createdAt: "2026-12-04T00:00:00.000Z",
  });
  // The person's own rule ("Only me").
  await seed({
    name: "My tone",
    body: "Keep it short.",
    scope: "user",
    createdAt: "2026-12-05T00:00:00.000Z",
  });
  // ANOTHER person's own rule: never served to this person's agent.
  await seed({
    name: "Their own rule",
    body: "OTHER-SECRET-9b1 stays theirs.",
    scope: "user",
    userId: OTHER,
    createdAt: "2026-12-06T00:00:00.000Z",
  });
  // A space's rule: served only where the work is in that space.
  await seed({
    name: "Answer in French",
    body: "Answer in French.",
    scope: "workspace",
    workspaceId: SPACE_A,
    createdAt: "2026-12-07T00:00:00.000Z",
  });
  // Not approved: no standing rule.
  await seed({
    name: "Not yet on",
    body: "UNAPPROVED-4c2 is not in effect.",
    approved: false,
    createdAt: "2026-12-08T00:00:00.000Z",
  });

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
    {
      id: CODEX,
      name: "Codex",
      createdByUserId: PERSON,
      createdVia: "cli",
      isPersonalAgent: false,
      agentType: "codex",
    },
  ];
});

beforeEach(async () => {
  h.focus = null;
  h.replies = {
    synap_orient: JSON.stringify({ startHere: { pendingReview: [] } }),
    synap_start_session: JSON.stringify({
      status: "created",
      session: { id: SESSION, workspaceId: SPACE_A },
      workLoop: ["Steps: …"],
    }),
  };
  await h.client!.exec(`delete from agent_standing_served`);
  await h.client!.exec(`delete from event_outbox`);
});

type Reply = Record<string, unknown> & {
  standing?: Record<string, unknown> & {
    status: string;
    text?: string;
    version?: string;
    everyTurnSkills?: Array<{ name: string; ref: string | null }>;
    leftOut?: {
      rules?: { count: number; names: string[] };
      everyTurnSkills?: number;
    };
  };
};

const grantOf = (...scopes: Array<Record<string, unknown>>): KeyGrant =>
  ({ scopes, clientId: null }) as never;

/** One MCP call through the real door dispatch, as `agent` for `person`. */
async function call(
  tool: "synap_orient" | "synap_start_session",
  args: Record<string, unknown>,
  opts: { agent?: string; person?: string; grant?: KeyGrant } = {}
): Promise<Reply> {
  const run = () =>
    tools.execute(
      tool,
      args,
      opts.person ?? PERSON,
      ["mcp.read", "mcp.write"],
      opts.person ?? PERSON,
      opts.agent ?? OUTSIDE
    );
  const res = opts.grant ? await runWithGrant(opts.grant, run) : await run();
  expect(res.isError).not.toBe(true);
  return JSON.parse((res.content[0] as { text: string }).text) as Reply;
}

/** The `synap_standing` handler, as the adapter dispatches it. */
async function standingTool(
  args: Record<string, unknown>,
  opts: { agent?: string; requestedWorkspaceId?: string } = {}
): Promise<Reply> {
  const res = await ruleHandlers.synap_standing!({
    toolName: "synap_standing",
    args,
    userId: PERSON,
    apiKeyScopes: ["mcp.read"],
    agentUserId: opts.agent ?? OUTSIDE,
    requestedWorkspaceId: opts.requestedWorkspaceId,
  } as never);
  return JSON.parse((res.content[0] as { text: string }).text) as Reply;
}

async function stamps(): Promise<
  Array<{ agent_user_id: string; channel: string; version: string }>
> {
  return (
    await h.client!.query<{
      agent_user_id: string;
      channel: string;
      version: string;
    }>(
      `select agent_user_id, channel, version from agent_standing_served order by channel`
    )
  ).rows;
}

describe("the reply carries the standing rules", () => {
  it("orient: the words, last in the reply, and the stamp", async () => {
    const out = await call("synap_orient", {});
    expect(Object.keys(out)[0]).toBe("startHere");
    expect(Object.keys(out).at(-1)).toBe("standing");
    const s = out.standing!;
    expect(s.status).toBe("served");
    expect(s.text).toContain(
      "## STANDING RULES — the user's own rules, always in effect"
    );
    expect(s.text).toContain("- Never delete a client file.");
    expect(s.text).toContain("- **My tone** — Keep it short.");
    // No space pinned, no focus: a space's rule is not in.
    expect(s.text).not.toContain("Answer in French");
    expect(JSON.stringify(out)).not.toContain("UNAPPROVED-4c2");
    expect(s.rules).toContainEqual(
      expect.objectContaining({
        name: "Never delete a client file",
        strength: "must",
      })
    );
    expect(s.version).toMatch(/^[0-9a-f]{16}$/);
    expect(await stamps()).toEqual([
      { agent_user_id: OUTSIDE, channel: "orient", version: s.version },
    ]);
  });

  it("orient: the pinned space's rules, else the focus space's", async () => {
    const pinned = await call("synap_orient", { workspaceId: SPACE_A });
    expect(pinned.standing!.text).toContain("- Answer in French.");
    h.focus = SPACE_A;
    const focused = await call("synap_orient", {});
    expect(focused.standing!.text).toContain("- Answer in French.");
    // The words, not the version: the space's generated "how we work here"
    // skill (hub getSkills) is named only when its read beats its wait, and
    // the version covers the every-turn skills too.
    expect(focused.standing!.text).toBe(pinned.standing!.text);
  });

  it("start_session: the rules of the session's own space, stamped session-start", async () => {
    const out = await call("synap_start_session", { goal: "Ship it" });
    expect(out.workLoop).toBeDefined();
    expect(out.standing!.status).toBe("served");
    expect(out.standing!.text).toContain("- Answer in French.");
    expect(await stamps()).toEqual([
      {
        agent_user_id: OUTSIDE,
        channel: "session-start",
        version: out.standing!.version,
      },
    ]);
  });

  it("start_session deduped: the session to continue carries them too", async () => {
    h.replies.synap_start_session = JSON.stringify({
      status: "deduped",
      session: { id: SESSION, workspaceId: SPACE_B },
      sessionId: SESSION,
    });
    const out = await call("synap_start_session", { goal: "Ship it" });
    expect(out.standing!.status).toBe("served");
    expect(out.standing!.text).toContain("- Never delete a client file.");
    expect(out.standing!.text).not.toContain("Answer in French");
  });

  it("start_session that started nothing (proposed, refused, a launch): no block", async () => {
    h.replies.synap_start_session = JSON.stringify({ status: "proposed" });
    expect(
      await call("synap_start_session", { goal: "Ship it" })
    ).not.toHaveProperty("standing");
    h.replies.synap_start_session = JSON.stringify({
      status: "created",
      session: { id: SESSION, workspaceId: SPACE_A },
    });
    expect(
      await call("synap_start_session", {
        launch: true,
        templateId: randomUUID(),
      })
    ).not.toHaveProperty("standing");
    expect(await stamps()).toEqual([]);
  });

  it("the tool: the same words, stamped on-request; a session's space by its id", async () => {
    const viaOrient = await call("synap_orient", { workspaceId: SPACE_A });
    const out = await standingTool({}, { requestedWorkspaceId: SPACE_A });
    expect(out.standing!.status).toBe("served");
    expect(out.standing!.text).toBe(viaOrient.standing!.text);
    const channels = (await stamps()).map((r) => r.channel);
    expect(channels).toEqual(["on-request", "orient"]);
    expect(await standingTool({ sessionId: "not-a-session" })).toMatchObject({
      error: "Focus session not-a-session not found.",
    });
  });
});

describe("delivery history", () => {
  const history = async () =>
    (
      await h.client!.query<{
        type: string;
        payload: {
          delivery: string;
          agentUserId: string | null;
          sessionId: string | null;
          data: {
            skillId?: string;
            revision?: number;
            channel: string;
            version?: string;
            rules?: Array<{ skillId: string; revision: number | null }>;
          };
        };
      }>(`select type, payload from event_outbox order by created_at`)
    ).rows;

  it("one row per send, with each rule's revision; none for `unchanged`", async () => {
    const s = (await call("synap_start_session", { goal: "Ship it" }))
      .standing!;
    await vi.waitFor(async () => expect(await history()).toHaveLength(1));
    const [row] = await history();
    expect(row).toMatchObject({
      type: "standing.send.recorded",
      payload: {
        delivery: "log",
        agentUserId: OUTSIDE,
        // Never the row's session: a delivery is not the session's work.
        sessionId: null,
        data: {
          channel: "session-start",
          version: s.version,
          sessionId: SESSION,
        },
      },
    });
    const sent = s.rules as Array<{ id: string }>;
    expect(row!.payload.data.rules!.map((r) => r.skillId)).toEqual(
      sent.map((r) => r.id)
    );
    expect(
      row!.payload.data.rules!.every((r) => typeof r.revision === "number")
    ).toBe(true);

    await call("synap_start_session", {
      goal: "Ship it",
      standingVersion: s.version,
    });
    await call("synap_start_session", { goal: "Ship it" });
    // The third send is recorded: the second, had it been, would be here too.
    await vi.waitFor(async () => expect(await history()).toHaveLength(2));
  });

  it("no general read returns a record; a read naming its type does", async () => {
    await call("synap_start_session", { goal: "Ship it" });
    await vi.waitFor(async () => expect(await history()).toHaveLength(1));
    const [{ type }] = await history();
    // The row its delivery appends, under the type the door owed.
    await h.client!.query(
      `insert into events (type, subject_id, subject_type, user_id, data)
       values ($1, $2, 'standing', $3, '{}')`,
      [type, OUTSIDE, PERSON]
    );
    const db = h.db as ReturnType<typeof drizzle>;
    const read = (selector: { types?: string[] }) =>
      readEvents(
        { since: new Date(Date.now() - 60_000), ...selector } as EventsRead,
        (ev) => db.select({ type: ev.c.type }).from(ev.from).where(ev.where)
      );
    expect(await read({})).toEqual([]);
    expect(await read({ types: [type] })).toEqual([{ type }]);
  });

  it("a history write that fails still delivers the rules", async () => {
    await h.client!.exec(
      `alter table event_outbox rename to event_outbox_gone`
    );
    try {
      const out = await call("synap_orient", {});
      expect(out.standing!.status).toBe("served");
      expect(await stamps()).toHaveLength(1);
    } finally {
      await h.client!.exec(
        `alter table event_outbox_gone rename to event_outbox`
      );
    }
  });

  it("synap_load_skill: one row, the skill at its revision", async () => {
    const skillId = await seed({
      name: "How we ship",
      body: "Ship in small waves.",
      slug: "team/how-we-ship",
      category: null,
      createdAt: "2026-12-09T00:00:00.000Z",
    });
    try {
      await tools.execute(
        "synap_load_skill",
        { ref: "team/how-we-ship" },
        PERSON,
        ["mcp.read"],
        PERSON,
        OUTSIDE
      );
      await vi.waitFor(async () => expect(await history()).toHaveLength(1));
      expect((await history())[0]).toMatchObject({
        type: "skill.load.recorded",
        payload: {
          agentUserId: OUTSIDE,
          data: {
            skillId,
            revision: expect.any(Number),
            channel: "load-skill",
          },
        },
      });
    } finally {
      await h.client!.query(`delete from skills where id = $1`, [skillId]);
    }
  });
});

describe("the channel says how the client gets them", () => {
  it.each([
    ["synap-bridge/0.7.0", "prompt"],
    ["synap-worker/1.14.0", "run"],
    ["synap-cli/1.14.0", "on-request"],
    [undefined, "on-request"],
  ])("synap_standing from %s is stamped %s", async (client, channel) => {
    const out = await runWithClientName(client, () => standingTool({}));
    expect(out.standing!.status).toBe("served");
    expect((await stamps()).map((r) => r.channel)).toEqual([channel]);
  });

  it("orient keeps its own channel, whoever calls it", async () => {
    await runWithClientName("synap-bridge/0.7.0", () =>
      call("synap_orient", {})
    );
    expect((await stamps()).map((r) => r.channel)).toEqual(["orient"]);
  });
});

describe('author: "me": only the rules the person wrote', () => {
  const mine = { author: "me" };
  const made: string[] = [];
  const add = async (over: Partial<Seed> & { name: string; body: string }) => {
    const id = await seed({ createdAt: "2026-12-10T00:00:00.000Z", ...over });
    made.push(id);
    return id;
  };
  /** Someone changes the rule's words; the row stays on its owner. */
  const rewrite = (id: string, body: string, authorId: string) =>
    (h.db as ReturnType<typeof drizzle>).transaction(async (tx) => {
      await setSkillVersionContext(tx, { authorId });
      await tx.update(skills).set({ body }).where(eq(skills.id, id));
    });

  afterEach(async () => {
    for (const id of made.splice(0))
      await h.client!.query(`delete from skills where id = $1`, [id]);
  });

  it("another person's pod-wide rule is left out; without author it is served as before", async () => {
    await add({ name: "Theirs", body: "THEIRS-1 for all.", userId: OTHER });
    const all = await standingTool({});
    expect(all.standing!.text).toContain("THEIRS-1");
    expect(all.standing).not.toHaveProperty("author");

    const own = await standingTool(mine);
    expect(own.standing).toMatchObject({ author: "me", status: "served" });
    expect(own.standing!.text).toContain("- Never delete a client file.");
    expect(own.standing!.text).toContain("Keep it short.");
    expect(JSON.stringify(own)).not.toContain("THEIRS-1");
  });

  it("other people's rules take no room: the person's own still fits", async () => {
    // ~580 tokens each: three newer ones leave no room for a fourth.
    const big = (tag: string) => `${"z".repeat(2_300)} ${tag}`;
    await add({
      name: "Mine",
      body: big("MINE-BIG"),
      createdAt: "2026-12-09T00:00:00.000Z",
    });
    for (const n of [1, 2, 3])
      await add({ name: `Big ${n}`, body: big(`BIG-${n}`), userId: OTHER });
    const all = (await standingTool({})).standing!;
    expect(all.leftOut!.rules!.names).toEqual(["Mine"]);
    const own = (await standingTool(mine)).standing!;
    expect(own.text).toContain("MINE-BIG");
    expect(own).not.toHaveProperty("leftOut");
  });

  it("a rule another person reworded is not theirs, also once turned off and on; their own rewrite is", async () => {
    const id = await add({ name: "Tidy", body: "Tidy up." });
    const text = async () => (await standingTool(mine)).standing!.text!;
    expect(await text()).toContain("Tidy up.");

    await rewrite(id, "REWORDED-1", OTHER);
    expect(await text()).not.toContain("REWORDED-1");
    // Two more versions, on the row owner's name.
    for (const approved of [false, true])
      await h.client!.query(`update skills set approved = $2 where id = $1`, [
        id,
        approved,
      ]);
    expect((await standingTool({})).standing!.text).toContain("REWORDED-1");
    expect(await text()).not.toContain("REWORDED-1");

    await rewrite(id, "Tidy up, please.", PERSON);
    expect(await text()).toContain("Tidy up, please.");
  });

  it("written by an agent of theirs: theirs; by someone else's, an unknown author or a package: not", async () => {
    await h.client!.query(
      `insert into users (id, user_type, created_by_user_id) values ('my-agent','agent',$1), ('their-agent','agent',$2)`,
      [PERSON, OTHER]
    );
    await rewrite(await add({ name: "A", body: "x" }), "BY-MINE", "my-agent");
    await rewrite(await add({ name: "B", body: "x" }), "BY-B", "their-agent");
    await rewrite(await add({ name: "C", body: "x" }), "BY-C", "gone");
    await add({
      name: "D",
      body: "BY-D",
      metadata: { cameWith: { slug: "p", name: "P", at: "2026-12-10" } },
    });
    const { text } = (await standingTool(mine)).standing!;
    expect(text).toContain("BY-MINE");
    for (const no of ["BY-B", "BY-C", "BY-D"]) expect(text).not.toContain(no);
  });

  it("every answer names the author, and a part of the rules is never stamped as all of them", async () => {
    const first = (await standingTool(mine)).standing!;
    expect(await stamps()).toEqual([]);
    expect(
      (await standingTool({ ...mine, standingVersion: first.version })).standing
    ).toEqual({ author: "me", status: "unchanged", version: first.version });
    expect(
      (await standingTool(mine, { agent: "not-listed" })).standing
    ).toMatchObject({ author: "me", status: "unavailable", why: "agent" });
  });
});

describe("who gets nothing, and what they are told", () => {
  it("an agent the pod runs: no block at all, no stamp", async () => {
    const out = await call("synap_orient", {}, { agent: RUNS });
    expect(out).not.toHaveProperty("standing");
    const started = await call("synap_start_session", {}, { agent: RUNS });
    expect(started).not.toHaveProperty("standing");
    expect((await standingTool({}, { agent: RUNS })).standing).toBeNull();
    expect(await stamps()).toEqual([]);
  });

  it("a key that may not read the rules: unavailable, no words, not an error", async () => {
    // The work is in space B.
    h.replies.synap_start_session = JSON.stringify({
      status: "created",
      session: { id: SESSION, workspaceId: SPACE_B },
    });
    for (const grant of [
      // No live permission: may not load a skill at all.
      grantOf({ permissions: [] }),
      // Reads skills, pinned to space A only.
      grantOf({ permissions: ["skill.read"], workspaceIds: [SPACE_A] }),
    ]) {
      const out = await call("synap_start_session", {}, { grant });
      expect(out.standing).toMatchObject({
        status: "unavailable",
        why: "grant",
      });
      expect(JSON.stringify(out)).not.toContain("Never delete");
    }
    expect(await stamps()).toEqual([]);
  });

  it("another person's 'Only me' rule never reaches this person's agent", async () => {
    const out = await call("synap_orient", { workspaceId: SPACE_A });
    expect(out.standing!.status).toBe("served");
    expect(JSON.stringify(out)).not.toContain("OTHER-SECRET-9b1");
    expect(JSON.stringify(out)).not.toContain("Their own rule");
  });

  it("another person's key on this agent: unavailable, none of either person's rules", async () => {
    const out = await call("synap_orient", {}, { person: OTHER });
    expect(out.standing).toMatchObject({
      status: "unavailable",
      why: "person",
    });
    const json = JSON.stringify(out);
    expect(json).not.toContain("OTHER-SECRET-9b1");
    expect(json).not.toContain("Keep it short");
  });
});

describe("standingVersion: no repeat", () => {
  it("the current version: unchanged, no words, the stamp left as it was", async () => {
    // A session in no space: the version covers only what this test pins.
    h.replies.synap_start_session = JSON.stringify({
      status: "created",
      session: { id: SESSION, workspaceId: null },
    });
    const first = await call("synap_orient", {});
    const version = first.standing!.version!;
    await h.client!.query(
      `update agent_standing_served set served_at = '2026-01-01T00:00:00Z'`
    );
    const again = await call("synap_orient", { standingVersion: version });
    expect(again.standing).toEqual({ status: "unchanged", version });
    const started = await call("synap_start_session", {
      goal: "Ship it",
      standingVersion: (await call("synap_start_session", { goal: "Ship it" }))
        .standing!.version,
    });
    expect(started.standing!.status).toBe("unchanged");
    const tool = await standingTool({ standingVersion: version });
    expect(tool.standing).toEqual({ status: "unchanged", version });
    const orientStamp = (
      await h.client!.query<{ served_at: Date }>(
        `select served_at from agent_standing_served where channel = 'orient'`
      )
    ).rows[0]!;
    expect(new Date(orientStamp.served_at).toISOString()).toBe(
      "2026-01-01T00:00:00.000Z"
    );
  });

  it("an older version: the words again", async () => {
    const out = await call("synap_orient", {
      standingVersion: "0123456789abcdef",
    });
    expect(out.standing!.status).toBe("served");
    expect(out.standing!.text).toContain("- Never delete a client file.");
  });
});

describe("the personality a connected agent wears outside a hand", () => {
  // Founder decision k2-persona-outside-hand, 25 Dec 2026.
  const PERSONA = "9e9e9e9e-9e9e-4e9e-8e9e-9e9e9e9e9e9e";
  const WORDS = "Check every number against its source.";
  const setWords = (words: string) =>
    h.client!.query(
      `update personalities set instructions = $2 where id = $1`,
      [PERSONA, words]
    );
  const read = async () =>
    (await standingTool({})).standing as NonNullable<Reply["standing"]> & {
      personality: { slug: string; name: string; instructions?: string } | null;
      how: string;
      leftOut?: { personality?: true };
    };
  let bare: Awaited<ReturnType<typeof read>>;
  /** The boolean Know-how reads. */
  const tooLong = () =>
    readPersonalityTooLong(
      PERSON,
      h.roster.find((a) => a.id === OUTSIDE) as never
    );

  beforeAll(async () => {
    h.focus = null;
    bare = await read();
    await h.client!.query(
      `insert into personalities (id, slug, name, instructions, scope)
       values ($1,'reviewer','Reviewer',$2,'pod')`,
      [PERSONA, WORDS]
    );
    await h.client!.query(
      `update users set agent_role = 'reviewer' where id = $1`,
      [OUTSIDE]
    );
  });
  beforeEach(async () => {
    await h.client!.query(
      `update personalities set archived_at = null where id = $1`,
      [PERSONA]
    );
    await setWords(WORDS);
  });
  afterAll(async () => {
    await h.client!.query(`update users set agent_role = null where id = $1`, [
      OUTSIDE,
    ]);
  });

  it("its default is served with its words, beside `text`, byte for byte the same", async () => {
    expect(bare.personality).toBeNull();
    const s = await read();
    expect(s.personality).toEqual({
      slug: "reviewer",
      name: "Reviewer",
      instructions: WORDS,
    });
    expect(s.text).toBe(bare.text);
    expect(s.version).not.toBe(bare.version);
    expect(s.how).toContain("a role handed to you");
    const orient = await call("synap_orient", {});
    expect(orient.standing).toMatchObject({
      personality: { instructions: WORDS },
    });
  });

  it("changed words move the version; archived, it wears none", async () => {
    const before = await read();
    await setWords("Say what you did not check.");
    const after = await read();
    expect(after.version).not.toBe(before.version);
    expect(after.text).toBe(before.text);

    await h.client!.query(
      `update personalities set archived_at = now() where id = $1`,
      [PERSONA]
    );
    const gone = await read();
    expect(gone.personality).toBeNull();
    expect(gone.version).toBe(bare.version);
  });

  it("words no reply can hold: the rules are served, and it is said too long", async () => {
    await setWords("q".repeat(18_000));
    for (const s of [
      (await call("synap_orient", {})).standing as never,
      await read(),
    ] as Array<Awaited<ReturnType<typeof read>>>) {
      expect(s.status).toBe("served");
      expect(s.text).toContain("- Never delete a client file.");
      expect(s.personality).toEqual({ slug: "reviewer", name: "Reviewer" });
      expect(s.leftOut?.personality).toBe(true);
      expect(s.how).toContain("too long to send");
      // `standing` cannot hold them either: never sent there for them.
      expect(s.how).not.toContain("`standing`");
      expect(s.version).toEqual(expect.any(String));
      expect(JSON.stringify(s)).not.toContain("qqqq");
    }
    expect(await stamps()).not.toEqual([]);
    expect(await tooLong()).toBe(true);
  });

  it("words that only this reply cannot hold: `standing` carries them", async () => {
    await setWords("q".repeat(8_000));
    h.replies.synap_orient = JSON.stringify({ pad: "p".repeat(9_000) });
    const s = (await call("synap_orient", {})).standing as Awaited<
      ReturnType<typeof read>
    >;
    expect(s.text).toContain("- Never delete a client file.");
    expect(s.leftOut?.personality).toBe(true);
    expect(s.how).toContain("`standing`");
    // Passed back, a version would answer `unchanged`: the words never sent.
    expect(s.version).toBeUndefined();
    expect((await read()).personality?.instructions).toHaveLength(8_000);
    expect(await tooLong()).toBe(false);
  });
});

/** The `instructions` a real `initialize` answers for `agent`'s key. */
async function instructionsFor(agent: string): Promise<string> {
  h.keyAgent = agent;
  const res = await mcpHttpApp.request("/", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: "Bearer synap_test_key",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "t", version: "1" },
      },
    }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { result: { instructions: string } };
  return body.result.instructions;
}

const pointer = (agentUserId = OUTSIDE) =>
  standingPointerFor({
    agentUserId,
    personUserId: PERSON,
    workspaceId: undefined,
  });

describe("the instructions pointer line (K2 W5)", () => {
  it("initialize says how many rules wait, for the agent's space", async () => {
    expect(await instructionsFor(OUTSIDE)).toContain(
      "2 standing rules apply to you: they come in orient and start_session as standing."
    );
    h.focus = SPACE_A;
    expect(await instructionsFor(OUTSIDE)).toContain(
      "3 standing rules apply to you"
    );
    // A pointer is not the rules: nothing was sent, nothing is stamped.
    expect(await instructionsFor(OUTSIDE)).not.toContain("Never delete");
    expect(await stamps()).toEqual([]);
  });

  it("an agent the pod runs: no line", async () => {
    expect(await instructionsFor(RUNS)).not.toContain("standing rule");
  });

  it("one rule is said in the singular; none says nothing", async () => {
    const off = (where: string) =>
      h.client!.query(`update skills set status = 'inactive' where ${where}`);
    try {
      await off(`name = 'My tone'`);
      expect(await pointer()).toBe(
        "1 standing rule applies to you: it comes in orient and start_session as standing."
      );
      await off(`true`);
      expect(await pointer()).toBeUndefined();
    } finally {
      await h.client!.query(`update skills set status = 'active'`);
    }
  });

  it("a refused or failed read says nothing and fails nothing", async () => {
    expect(
      await runWithGrant(grantOf({ permissions: [] }), () => pointer())
    ).toBeUndefined();
    const roster = h.roster;
    h.roster = null as never;
    try {
      expect(await pointer()).toBeUndefined();
      expect(await instructionsFor(OUTSIDE)).not.toContain("standing rule");
    } finally {
      h.roster = roster;
    }
  });
});

describe("the budget", () => {
  // LAST: it seeds rules and skills for the codex agent type only.
  beforeAll(async () => {
    // Four ~580-token rules, newest first: three fit the 2,000-token tier,
    // the oldest is left out whole.
    for (const [n, day] of [
      [1, 20],
      [2, 21],
      [3, 22],
      [4, 23],
    ] as const) {
      await seed({
        name: `Big ${n}`,
        body: `${"z".repeat(2_300)} ${n}`,
        agentTypes: ["codex"],
        createdAt: `2026-12-${day}T00:00:00.000Z`,
      });
    }
    // Twelve core skills in every codex turn: named up to the cap.
    for (let i = 1; i <= 12; i++) {
      await seed({
        name: `Core ${String(i).padStart(2, "0")}`,
        slug: `core-${String(i).padStart(2, "0")}`,
        body: "Core.",
        category: null,
        metadata: { autoLoad: true },
        agentTypes: ["codex"],
        createdAt: "2026-12-01T00:00:00.000Z",
      });
    }
  });

  it("rules newest first and whole; the one left out is counted and named; skills past the cap counted", async () => {
    const out = await call("synap_orient", {}, { agent: CODEX });
    const s = out.standing as Record<string, unknown> & {
      text: string;
      everyTurnSkills: Array<{ name: string; ref: string | null }>;
      leftOut: {
        rules: { count: number; names: string[] };
        everyTurnSkills: number;
      };
    };
    expect(s.status).toBe("served");
    for (const n of [2, 3, 4]) expect(s.text).toContain(`z ${n}`);
    expect(s.text).not.toContain("z 1");
    // The small rules still fit after the one left out.
    expect(s.text).toContain("- Never delete a client file.");
    expect(s.leftOut.rules).toEqual({ count: 1, names: ["Big 1"] });
    expect(s.everyTurnSkills).toHaveLength(STANDING_SKILLS_NAMED);
    expect(s.leftOut.everyTurnSkills).toBe(12 - STANDING_SKILLS_NAMED);
    expect(s.everyTurnSkills[0]).toMatchObject({ ref: expect.any(String) });
    expect(JSON.stringify(out)).not.toContain("Core.");
  });

  it("a block that does not fit the reply gives way first: deferred, no version, no stamp", async () => {
    h.replies.synap_orient = JSON.stringify({
      startHere: { pendingReview: [] },
      pad: "p".repeat(13_000),
    });
    const out = await call("synap_orient", {}, { agent: CODEX });
    // The reply's own content is whole.
    expect((out.pad as string).length).toBe(13_000);
    expect(out.standing).toEqual({
      status: "deferred",
      message: expect.stringContaining("`standing`"),
    });
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(16_000);
    expect(await stamps()).toEqual([]);
    // The tool still serves it whole.
    const tool = await standingTool({}, { agent: CODEX });
    expect(tool.standing!.status).toBe("served");
    expect(tool.standing!.text).toContain("z 4");
  });
});
