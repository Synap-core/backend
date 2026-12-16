/**
 * THE ROLE travels with the hand-off (founder, 15 Dec 2026): a start that
 * hands a session to agents, and an `addAgentId`, may name the role the agent
 * wears for that work (a personality the person can wear, `hand-role.ts`).
 *
 * Real: `createFocusSession`, `updateFocusSession`, `attachSessionAgent`,
 * `writeSessionPatch` and the `focus_session/assign_agent`, `/update` and
 * `/create` approval executors, on PGlite with every @synap/database table.
 * Stubbed as in `agent-hand-off.pglite.test.ts` (whose harness this copies):
 * `checkPermissionOrPropose` (routed by action), the room, realtime, project
 * placement and spawn lineage.
 *
 * Asserted, per door: the role is stored with the hand
 * (`metadata.handedRole[agent]`), a proposed hand carries it
 * (`handedRole: {slug, label}`) and its approval stores it, a role nobody can
 * wear is refused (`UNKNOWN_ROLE`) and a role with no hand is refused, both
 * with nothing written; an approval whose role was archived since DROPS it
 * and says so, applying the rest (`roleAtApproval`, every executor); an
 * agent taken off the roster (one detach, or a wholesale roster replace)
 * loses its role. The readers: `readSessionRoster` (`synap_get_session`) and
 * orient's `handedToYou` name each role once, an archived one
 * `available: false`, and a failed role read degrades per item.
 * The tRPC attach door is `routers/focus-sessions.attach-agent.pglite.test.ts`;
 * the run doors `routers/playbooks.run-hand-off.pglite.test.ts`; the Hub doors
 * `rest/focus-sessions.hand-role.test.ts`; the patch bags
 * `rest/focus-sessions.server-owned-metadata.test.ts`.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  /** The session room `ensureSessionChannel` answers (null: none). */
  channel: null as string | null,
  /** The playbook the start's facts bind (`bindOnFacts`); null: none. */
  bindTo: null as string | null,
  /** True: the personalities read fails (a failed role read). */
  failRoles: false,
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return {
    ...actual,
    db: drizzle(client, { schema }),
    recordSessionSpawn: async () => ({
      linked: false,
      suspendedIntentRecorded: false,
    }),
    resolveSessionProjectPlacement: async () => ({ projectId: null }),
  };
});

type PermArgs = Record<string, unknown> & {
  action?: string;
  agentUserId?: string;
  data?: Record<string, unknown>;
};
const { permSpy } = vi.hoisted(() => ({
  permSpy: vi.fn(async (_args: PermArgs) => ({}) as Record<string, unknown>),
}));
vi.mock("../../../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, checkPermissionOrPropose: permSpy };
});
vi.mock("../ensure-session-channel.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, ensureSessionChannel: async () => h.channel };
});
const { postChannelMessage, triggerAutoRespond } = vi.hoisted(() => ({
  postChannelMessage: vi.fn(async (_p: Record<string, unknown>) => ({
    success: true as const,
    messageId: "msg-1",
  })),
  triggerAutoRespond: vi.fn(async (_p: Record<string, unknown>) => true),
}));
vi.mock("../../messaging/post-message.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  postChannelMessage,
}));
vi.mock("../../../utils/trigger-auto-respond.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  triggerAutoRespond,
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, emitHubRealtimeEvent: () => undefined };
});
// BIND ON FACTS, stubbed to its effect: the session follows `h.bindTo`.
vi.mock("../bind-on-facts.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  bindOnFacts: async (input: { sessionId: string }) => {
    if (!h.bindTo) return { decision: "none" };
    await h.client!.query(
      `update focus_sessions set playbook_id = $2 where id = $1`,
      [input.sessionId, h.bindTo]
    );
    return { decision: "bind", line: "Bound on the facts." };
  },
}));
// A FAILED role read, on demand (`h.failRoles`): the readers must degrade.
vi.mock("../../personalities/personalities.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const read = actual.wearablePersonalityRows as (
    ...a: unknown[]
  ) => Promise<unknown>;
  return {
    ...actual,
    wearablePersonalityRows: async (...a: unknown[]) => {
      if (h.failRoles) throw new Error("personalities unreadable");
      return read(...a);
    },
  };
});
vi.mock("../block-guidelines.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  guidanceForBlockedSlots: vi.fn(async () => undefined),
}));

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { createFocusSession } from "../create-session.js";
import { readSessionRoster } from "../hand-role.js";
import { readHandedToYou } from "../../discover/start-here.js";
import { focusSessionsRouter } from "../../../routers/focus-sessions.js";
import { updateFocusSession } from "../update-session.js";
import { registerFocusSessionExecutors } from "../../../routers/proposals/executors/focus-session.js";
import { proposalExecRegistry } from "../../../routers/proposals/execution-registry.js";
import { db, workUnitActorOf, writeSessionPatch } from "@synap/database";

const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";
const WORKER = "33333333-3333-4333-8333-333333333333";
const OTHER_PERSON = "77777777-7777-4777-8777-777777777777";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = t.endsWith("[]") ? t : BASIC.test(t) ? t : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key default gen_random_uuid()" : ""}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const row = async (id: string) =>
  (
    await h.client!.query<{
      agent_ids: string[] | null;
      metadata: Record<string, unknown> | null;
    }>(`select agent_ids, metadata from focus_sessions where id = $1`, [id])
  ).rows[0]!;
const rolesOf = async (id: string) =>
  ((await row(id)).metadata ?? {}).handedRole as
    Record<string, string> | undefined;

async function seedSession(agentIds: string[] = [AGENT]): Promise<string> {
  const id = randomUUID();
  await h.client!.query(
    `insert into focus_sessions
       (id, user_id, title, goal, status, origin, expected_outputs, criteria, metadata, agent_ids, progress, started_at, updated_at)
     values ($1, $2, 'Hand-off', 'Ship the hand-off', 'active', 'agent',
             '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, $3, 0, now(), now())`,
    [id, USER, agentIds]
  );
  return id;
}

/** The ladder's default: the hand-off door proposes, every other door applies. */
function ladderDefault() {
  permSpy.mockImplementation(async (args: PermArgs) =>
    (args.action === "assign_agent" || args.action === "remove_agent") &&
    args.agentUserId
      ? {
          granted: false,
          proposalId: randomUUID(),
          proposalType: args.action,
          summary: "Hand session to an agent",
          reviewPath: "/open/x",
          reviewUrl: "https://pod.test/open/x",
        }
      : { granted: true }
  );
}
const gateCalls = (action: string) =>
  permSpy.mock.calls.map((c) => c[0]).filter((a) => a.action === action);

async function approve(
  door: "assign_agent" | "update" | "create",
  targetId: string,
  data: Record<string, unknown>,
  agentUserId: string | null = AGENT
) {
  const executor = proposalExecRegistry.resolveExact(`focus_session/${door}`)!;
  expect(executor).toBeTruthy();
  return executor.execute({
    proposal: {
      id: randomUUID(),
      targetId,
      workspaceId: null,
      projectId: null,
      subjectUserId: USER,
      agentUserId,
      data: { data },
      targetType: "focus_session",
      proposalType: door,
    },
    payload: null,
    userId: USER,
    input: { proposalId: randomUUID() },
    deps: {
      reportProposalOutcome: () => undefined,
      emitProposalReviewed: () => undefined,
      emitSideEffects: () => undefined,
      notify: async () => undefined,
    },
  } as never);
}

/** The refusal a door throws, or "applied". */
async function refusal(call: Promise<unknown>) {
  try {
    await call;
    return "applied";
  } catch (err) {
    return {
      message: (err as Error).message,
      reasonCode: (err as { cause?: { reasonCode?: unknown } }).cause
        ?.reasonCode,
    };
  }
}

beforeAll(async () => {
  for (const t of Object.values(schema)) {
    if (is(t, PgTable)) await h.client!.exec(ddlFor(t));
  }
  await h.client!.query(
    `insert into users (id, email, name, user_type) values
      ($1, 'a@x.test', 'Antoine', 'human'),
      ($2, 'c@x.test', 'Claude Code', 'agent'),
      ($3, 'w@x.test', 'Worker', 'agent'),
      ($4, 'o@x.test', 'Other', 'human')`,
    [USER, AGENT, WORKER, OTHER_PERSON]
  );
  for (const agentId of [AGENT, WORKER]) {
    await h.client!.query(
      `insert into api_keys (id, user_id, key_type, linked_user_id, is_active) values ($1, $2, 'hub_inbound', $3, true)`,
      [randomUUID(), agentId, USER]
    );
  }
  await h.client!.query(
    `insert into personalities (id, slug, name, instructions, skills, scope, owner_user_id, origin)
     values ($1, 'reviewer', 'Reviewer', 'Review it', ARRAY['code-review'], 'pod', null, 'system'),
            ($2, 'their-role', 'Theirs', 'Not yours', ARRAY[]::text[], 'person', $3, 'person')`,
    [randomUUID(), randomUUID(), OTHER_PERSON]
  );
  // Archived: proposed while live, archived before the approval.
  await h.client!.query(
    `insert into personalities (id, slug, name, instructions, skills, scope, owner_user_id, origin, archived_at)
     values ($1, 'retired-role', 'Retired', 'Gone', ARRAY[]::text[], 'pod', null, 'system', now())`,
    [randomUUID()]
  );
  registerFocusSessionExecutors();
}, 120_000);

beforeEach(() => {
  permSpy.mockReset();
  ladderDefault();
  h.failRoles = false;
});

const REVIEWER = { slug: "reviewer", label: "Reviewer" };

describe("start_session: the role the handed agents wear", () => {
  it("a person's start stores it for each agent it is handed to", async () => {
    const res = await createFocusSession({
      userId: USER,
      goal: `Person hands it ${randomUUID()}`,
      agentIds: [WORKER],
      role: "reviewer",
      matchTemplate: false,
      forceCreate: true,
    });
    if (res.status !== "created") throw new Error(`got ${res.status}`);
    expect(await rolesOf(res.session.id)).toEqual({ [WORKER]: "reviewer" });
  });

  it("an agent's start carries it on the hand-off proposal; approval stores it, never on the starter", async () => {
    const res = await createFocusSession({
      userId: USER,
      goal: `Agent hands it ${randomUUID()}`,
      agentUserId: AGENT,
      agentIds: [AGENT, WORKER],
      role: "reviewer",
      matchTemplate: false,
      forceCreate: true,
    });
    if (res.status !== "created") throw new Error(`got ${res.status}`);
    const sessionId = res.session.id;
    expect(await rolesOf(sessionId)).toBeUndefined();
    const [gate] = gateCalls("assign_agent");
    expect(gate!.data).toMatchObject({
      addAgentId: WORKER,
      handedRole: REVIEWER,
    });
    expect(gate!.data).not.toHaveProperty("role");
    await approve("assign_agent", sessionId, gate!.data!);
    expect((await row(sessionId)).agent_ids).toEqual([AGENT, WORKER]);
    expect(await rolesOf(sessionId)).toEqual({ [WORKER]: "reviewer" });
  });

  it("an `auto` rule hands it at start, in the role", async () => {
    permSpy.mockImplementation(async () => ({ granted: true }));
    const res = await createFocusSession({
      userId: USER,
      goal: `Auto hand-off ${randomUUID()}`,
      agentUserId: AGENT,
      agentIds: [WORKER],
      role: "reviewer",
      matchTemplate: false,
      forceCreate: true,
    });
    if (res.status !== "created") throw new Error(`got ${res.status}`);
    expect(await rolesOf(res.session.id)).toEqual({ [WORKER]: "reviewer" });
  });

  it("a PROPOSED start carries the role; its approval stores it for the handed agents only", async () => {
    const goal = `Proposed start ${randomUUID()}`;
    permSpy.mockImplementation(async (args: PermArgs) =>
      args.action === "create"
        ? {
            granted: false,
            proposalId: randomUUID(),
            proposalType: "create",
            summary: "Start a session",
            reviewPath: "/open/x",
            reviewUrl: "https://pod.test/open/x",
          }
        : { granted: true }
    );
    const res = await createFocusSession({
      userId: USER,
      goal,
      agentUserId: AGENT,
      agentIds: [WORKER],
      role: "reviewer",
      matchTemplate: false,
      forceCreate: true,
    });
    expect(res.status).toBe("proposed");
    const [create] = gateCalls("create");
    expect(create!.data).toMatchObject({ handedRole: REVIEWER });
    expect(create!.data).not.toHaveProperty("role");
    const targetId = randomUUID();
    await approve("create", targetId, { ...create!.data!, goal });
    expect(await rolesOf(targetId)).toEqual({ [WORKER]: "reviewer" });
  });

  it.each([
    ["a role that does not exist", "ghost-role"],
    ["another person's own role", "their-role"],
  ])("%s is refused (UNKNOWN_ROLE); nothing is started", async (_l, role) => {
    const goal = `Refused ${randomUUID()}`;
    expect(
      await refusal(
        createFocusSession({
          userId: USER,
          goal,
          agentIds: [WORKER],
          role,
          matchTemplate: false,
          forceCreate: true,
        })
      )
    ).toMatchObject({ reasonCode: "UNKNOWN_ROLE" });
    const { rows } = await h.client!.query(
      `select id from focus_sessions where goal = $1`,
      [goal]
    );
    expect(rows).toEqual([]);
  });

  it("a role with nobody handed is refused", async () => {
    expect(
      await refusal(
        createFocusSession({
          userId: USER,
          goal: `No hand ${randomUUID()}`,
          agentUserId: AGENT,
          agentIds: [AGENT],
          role: "reviewer",
          matchTemplate: false,
          forceCreate: true,
        })
      )
    ).toMatchObject({ message: expect.stringMatching(/HANDED agent/) });
  });
});

describe("update_session addAgentId: the role the added agent wears", () => {
  it("a person's add stores it", async () => {
    const sessionId = await seedSession([]);
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      addAgentId: WORKER,
      role: "reviewer",
    });
    expect(res.status).toBe("updated");
    expect(await rolesOf(sessionId)).toEqual({ [WORKER]: "reviewer" });
  });

  it("an agent's hand-off carries it on the proposal; approval stores it", async () => {
    const sessionId = await seedSession();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      addAgentId: WORKER,
      role: "reviewer",
    });
    expect(res.status).toBe("proposed");
    expect(await rolesOf(sessionId)).toBeUndefined();
    const [gate] = gateCalls("assign_agent");
    expect(gate!.data).toMatchObject({
      addAgentId: WORKER,
      handedRole: REVIEWER,
    });
    expect(gate!.data).not.toHaveProperty("role");
    await approve("assign_agent", sessionId, gate!.data!);
    expect(await rolesOf(sessionId)).toEqual({ [WORKER]: "reviewer" });
  });

  it("an add that rides a proposed UPDATE stores its role on approval", async () => {
    const sessionId = await seedSession([]);
    await approve("update", sessionId, {
      id: sessionId,
      addAgentId: WORKER,
      handedRole: REVIEWER,
    });
    expect((await row(sessionId)).agent_ids).toEqual([WORKER]);
    expect(await rolesOf(sessionId)).toEqual({ [WORKER]: "reviewer" });
  });

  it("an approved hand-off whose role was archived since hands the agent without it, and says so", async () => {
    const sessionId = await seedSession();
    const out = await approve("assign_agent", sessionId, {
      id: sessionId,
      addAgentId: WORKER,
      handedRole: { slug: "retired-role", label: "Retired" },
    });
    expect(out).toMatchObject({
      success: true,
      refusals: [expect.stringContaining('without its role "retired-role"')],
    });
    expect((await row(sessionId)).agent_ids).toEqual([AGENT, WORKER]);
    expect(await rolesOf(sessionId)).toBeUndefined();
  });

  it("an approved UPDATE whose role was archived since applies the rest of the patch and the add, without the role, and says so", async () => {
    const sessionId = await seedSession([]);
    const out = await approve("update", sessionId, {
      id: sessionId,
      title: "Renamed with the hand",
      progress: 40,
      addAgentId: WORKER,
      handedRole: { slug: "retired-role", label: "Retired" },
    });
    expect(out).toMatchObject({
      refusals: [expect.stringContaining('without its role "retired-role"')],
    });
    const { rows } = await h.client!.query<{
      title: string;
      progress: number;
      agent_ids: string[];
    }>(`select title, progress, agent_ids from focus_sessions where id = $1`, [
      sessionId,
    ]);
    expect(rows[0]).toMatchObject({
      title: "Renamed with the hand",
      progress: 40,
      agent_ids: [WORKER],
    });
    expect(await rolesOf(sessionId)).toBeUndefined();
  });

  it("an approved START whose role was archived since starts handed, without it, and says so", async () => {
    const goal = `Archived role start ${randomUUID()}`;
    permSpy.mockImplementation(async (args: PermArgs) =>
      args.action === "create"
        ? {
            granted: false,
            proposalId: randomUUID(),
            proposalType: "create",
            summary: "Start a session",
            reviewPath: "/open/x",
            reviewUrl: "https://pod.test/open/x",
          }
        : { granted: true }
    );
    await createFocusSession({
      userId: USER,
      goal,
      agentUserId: AGENT,
      agentIds: [WORKER],
      role: "reviewer",
      matchTemplate: false,
      forceCreate: true,
    });
    const [create] = gateCalls("create");
    const targetId = randomUUID();
    // The role was archived between the proposal and its approval.
    const out = await approve("create", targetId, {
      ...create!.data!,
      goal,
      handedRole: { slug: "retired-role", label: "Retired" },
    });
    expect(out).toMatchObject({
      refusals: [expect.stringContaining('without its role "retired-role"')],
    });
    expect((await row(targetId)).agent_ids).toContain(WORKER);
    expect(await rolesOf(targetId)).toBeUndefined();
  });

  it("an unknown role is refused before anything is asked or written", async () => {
    const sessionId = await seedSession([]);
    expect(
      await refusal(
        updateFocusSession({
          sessionId,
          userId: USER,
          addAgentId: WORKER,
          role: "ghost-role",
        })
      )
    ).toMatchObject({ reasonCode: "UNKNOWN_ROLE" });
    expect((await row(sessionId)).agent_ids).toEqual([]);
    expect(permSpy).not.toHaveBeenCalled();
  });

  it("a role with no addAgentId is refused", async () => {
    const sessionId = await seedSession([]);
    expect(
      await refusal(
        updateFocusSession({ sessionId, userId: USER, role: "reviewer" })
      )
    ).toMatchObject({ message: expect.stringMatching(/HANDED agent/) });
  });
});

describe("taken off the roster, an agent loses its role", () => {
  it("removeAgentId clears it", async () => {
    const sessionId = await seedSession([]);
    await updateFocusSession({
      sessionId,
      userId: USER,
      addAgentId: WORKER,
      role: "reviewer",
    });
    await updateFocusSession({
      sessionId,
      userId: USER,
      removeAgentId: WORKER,
    });
    expect((await row(sessionId)).agent_ids).toEqual([]);
    expect(await rolesOf(sessionId)).toBeUndefined();
  });

  it("a wholesale roster replace clears the dropped agent's role and keeps the kept one's", async () => {
    const sessionId = await seedSession([]);
    await updateFocusSession({
      sessionId,
      userId: USER,
      addAgentId: WORKER,
      role: "reviewer",
    });
    await updateFocusSession({
      sessionId,
      userId: USER,
      addAgentId: AGENT,
      role: "reviewer",
    });
    await writeSessionPatch(db as never, {
      sessionId,
      set: { agentIds: [AGENT] },
      actor: workUnitActorOf(USER, null),
    });
    expect(await rolesOf(sessionId)).toEqual({ [AGENT]: "reviewer" });
  });
});

describe("tRPC focusSessions.create: role rides with agentIds", () => {
  const caller = () =>
    focusSessionsRouter.createCaller({
      db,
      authenticated: true,
      userId: USER,
    } as never);

  it("stores the role for the agents it hands the session to", async () => {
    const res = (await caller().create({
      goal: `tRPC start ${randomUUID()}`,
      agentIds: [WORKER],
      role: "reviewer",
      forceCreate: true,
    })) as { id: string };
    expect(await rolesOf(res.id)).toEqual({ [WORKER]: "reviewer" });
  });

  it("a role nobody can wear is refused (UNKNOWN_ROLE); nothing is started", async () => {
    const goal = `tRPC refused ${randomUUID()}`;
    expect(
      await refusal(
        caller().create({
          goal,
          agentIds: [WORKER],
          role: "ghost-role",
          forceCreate: true,
        })
      )
    ).toMatchObject({ reasonCode: "UNKNOWN_ROLE" });
    const { rows } = await h.client!.query(
      `select id from focus_sessions where goal = $1`,
      [goal]
    );
    expect(rows).toEqual([]);
  });
});

describe("the readers: each role named once, an archived one unavailable", () => {
  const sessionRow = async (id: string) =>
    (
      await h.client!.query<{
        user_id: string;
        agent_ids: string[];
        metadata: unknown;
      }>(
        `select user_id, agent_ids, metadata from focus_sessions where id = $1`,
        [id]
      )
    ).rows[0]!;
  const rosterOf = async (id: string) => {
    const r = await sessionRow(id);
    return readSessionRoster({
      userId: r.user_id,
      agentIds: r.agent_ids,
      metadata: r.metadata,
    });
  };

  it("readSessionRoster: each agent names its role; the role's words are served once", async () => {
    const sessionId = await seedSession([]);
    for (const agentId of [WORKER, AGENT]) {
      await updateFocusSession({
        sessionId,
        userId: USER,
        addAgentId: agentId,
        role: "reviewer",
      });
    }
    await updateFocusSession({ sessionId, userId: USER, addAgentId: AGENT });
    expect(await rosterOf(sessionId)).toEqual({
      agents: [
        { agentId: WORKER, role: REVIEWER },
        { agentId: AGENT, role: REVIEWER },
      ],
      roles: {
        reviewer: {
          instructions: "Review it",
          skills: ["code-review"],
          available: true,
        },
      },
    });
  });

  it("a role archived after the hand reads available: false, the slug kept, no instructions", async () => {
    await h.client!.query(
      `insert into personalities (id, slug, name, instructions, skills, scope, owner_user_id, origin)
       values ($1, 'fleeting', 'Fleeting', 'Brief', ARRAY['x']::text[], 'pod', null, 'system')`,
      [randomUUID()]
    );
    const sessionId = await seedSession([]);
    await updateFocusSession({
      sessionId,
      userId: USER,
      addAgentId: WORKER,
      role: "fleeting",
    });
    await h.client!.query(
      `update personalities set archived_at = now() where slug = 'fleeting'`
    );
    expect(await rosterOf(sessionId)).toEqual({
      agents: [
        { agentId: WORKER, role: { slug: "fleeting", label: "fleeting" } },
      ],
      roles: {
        fleeting: { instructions: null, skills: [], available: false },
      },
    });
  });

  it("a failed role read degrades each item's role to unavailable, never the roster", async () => {
    const sessionId = await seedSession([]);
    await updateFocusSession({
      sessionId,
      userId: USER,
      addAgentId: WORKER,
      role: "reviewer",
    });
    h.failRoles = true;
    expect(await rosterOf(sessionId)).toEqual({
      agents: [
        { agentId: WORKER, role: { slug: "reviewer", status: "unavailable" } },
      ],
      roles: {},
    });
  });

  it("orient handedToYou: a failed role read degrades the item's role, never the section", async () => {
    // Its own agent: the read is capped (HANDED_TO_YOU_READ_CAP), and the
    // other tests hand WORKER many sessions.
    const reader = randomUUID();
    await h.client!.query(
      `insert into users (id, email, name, user_type) values ($1, $2, 'Reader', 'agent')`,
      [reader, `${reader}@x.test`]
    );
    await h.client!.query(
      `insert into api_keys (id, user_id, key_type, linked_user_id, is_active) values ($1, $2, 'hub_inbound', $3, true)`,
      [randomUUID(), reader, USER]
    );
    const sessionId = await seedSession([]);
    await updateFocusSession({
      sessionId,
      userId: USER,
      addAgentId: reader,
      role: "reviewer",
    });
    h.failRoles = true;
    const handed = (await readHandedToYou(USER, reader)) as {
      count?: number;
      roles?: unknown;
      items?: Array<{ id: string; role?: unknown }>;
    };
    expect(handed).not.toHaveProperty("status");
    expect(handed).not.toHaveProperty("roles");
    expect(handed.items!.map((i) => i.id)).toEqual([sessionId]);
    expect(handed.items![0]!.role).toEqual({
      slug: "reviewer",
      status: "unavailable",
    });
  });
});
