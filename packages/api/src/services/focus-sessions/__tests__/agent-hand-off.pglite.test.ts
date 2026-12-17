/**
 * AGENT HAND-OFF — an AI agent putting ANOTHER agent on a session's roster is
 * a governed write of its own (`focus_session/assign_agent`), proposed unless
 * a governance rule says auto (founder, 2026-10-12: "if not overridden, ask
 * for approval for non-cancelable actions").
 *
 * Live defect it closes: an agent's `synap_start_session` with
 * `agentIds:[self, other]` and `synap_update_session` `addAgentId: other` both
 * APPLIED, and the other agent's worker started at once.
 *
 * Real: `updateFocusSession`, `createFocusSession`, `attachSessionAgent` and
 * the `focus_session/assign_agent` approval executor, on PGlite with every
 * @synap/database table.
 * Stubbed: `checkPermissionOrPropose` — routed by ACTION, so the stub answers
 * what the ladder answers for each door (the ladder's own half — assign_agent
 * proposes by default, an `auto` rule executes it — is pinned in
 * `governance-policy/src/agent-hand-off.test.ts`). The session room, realtime,
 * project placement and spawn lineage are stubbed as in the sibling suites.
 *
 * THE route, before governance (`handOffRefusal` → `route()`): a PAUSED
 * agent, and one that does not act for the session's owner, are DENIED by
 * name and never reach the governance gate; a pod agent (the pod runs it, it
 * never picks work up) is refused up front too, at the agent's and the
 * person's door (finding 1342696f), except for a delegated slot, whose turn
 * the pod starts; and approving a hand-off re-asks the route, so an agent
 * paused since the proposal is refused there.
 *
 * THE ORCHESTRATOR PROOF (founder decision 3): the gate hands the ladder
 * `orchestratorOf` only when the acting agent is the person's CURRENT
 * orchestrator (the agent they chose, usable; with no choice, their Synap
 * AI; a chosen agent paused or gone means NOBODY, never Synap AI) and the call is
 * not a reassign. The ladder's half is pinned in `@synap/database`
 * (`resolve-agent-governance-decision.orchestrator.pglite.test.ts`).
 *
 * NOT covered here, measured: the Hub `PATCH /focus-sessions/:id` door (it
 * calls the same `gateAgentHandOff`; typecheck only).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  /** The session room `ensureSessionChannel` answers (null: none). */
  channel: null as string | null,
  /** The playbook the start's facts bind (`bindOnFacts`); null: none. */
  bindTo: null as string | null,
  /**
   * The next session row write throws a lifecycle conflict INSIDE its
   * transaction, as a status that moved between the door's read and its
   * write does: what the rest of a patch failing looks like.
   */
  raceNextWrite: false,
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
    writeSessionPatch: async (...args: unknown[]) => {
      if (h.raceNextWrite) {
        h.raceNextWrite = false;
        const Conflict = actual.LifecycleConflictError as new (
          expected: string,
          actual: string
        ) => Error;
        throw new Conflict("active", "paused");
      }
      return (actual.writeSessionPatch as (...a: unknown[]) => unknown)(
        ...args
      );
    },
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
vi.mock("../block-guidelines.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  guidanceForBlockedSlots: vi.fn(async () => undefined),
}));

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { createFocusSession } from "../create-session.js";
import { updateFocusSession } from "../update-session.js";
import { delegateExpectedOutput } from "../delegate-output.js";
import { registerFocusSessionExecutors } from "../../../routers/proposals/executors/focus-session.js";
import { proposalExecRegistry } from "../../../routers/proposals/execution-registry.js";

const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";
const WORKER = "33333333-3333-4333-8333-333333333333";
/** USER's worker, paused by a person. */
const PAUSED = "44444444-4444-4444-8444-444444444444";
/** A worker that acts for someone else. */
const STRANGER = "55555555-5555-4555-8555-555555555555";
/** USER's house agent (agentType, no key): the pod runs it. */
const HOUSE = "66666666-6666-4666-8666-666666666666";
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

const roster = async (id: string): Promise<string[]> =>
  (
    await h.client!.query<{ agent_ids: string[] | null }>(
      `select agent_ids from focus_sessions where id = $1`,
      [id]
    )
  ).rows[0]!.agent_ids ?? [];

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

const handOffCalls = () =>
  permSpy.mock.calls
    .map((c) => c[0])
    .filter((a) => a.action === "assign_agent");
const removalCalls = () =>
  permSpy.mock.calls
    .map((c) => c[0])
    .filter((a) => a.action === "remove_agent");

async function approveHandOff(
  sessionId: string,
  data: Record<string, unknown>,
  agentUserId: string | null = null,
  door: "assign_agent" | "remove_agent" = "assign_agent"
) {
  const executor = proposalExecRegistry.resolveExact(`focus_session/${door}`)!;
  expect(executor).toBeTruthy();
  return executor.execute({
    proposal: {
      id: randomUUID(),
      targetId: sessionId,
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

beforeAll(async () => {
  for (const t of Object.values(schema)) {
    if (is(t, PgTable)) await h.client!.exec(ddlFor(t));
  }
  await h.client!.query(
    `insert into users (id, email, name, user_type) values
      ($1, 'a@x.test', 'Antoine', 'human'),
      ($2, 'c@x.test', 'Claude Code', 'agent'),
      ($3, 'w@x.test', 'Worker', 'agent')`,
    [USER, AGENT, WORKER]
  );
  await h.client!.query(
    `insert into users (id, email, name, user_type, agent_type, created_by_user_id, agent_paused_at) values
      ($1, 'p@x.test', 'Paused worker', 'agent', null, $5, now()),
      ($2, 's@x.test', 'Stranger', 'agent', null, $4, null),
      ($3, 'h@x.test', 'Twin', 'agent', 'meta', $5, null),
      ($4, 'o@x.test', 'Other', 'human', null, null, null)`,
    [PAUSED, STRANGER, HOUSE, OTHER_PERSON, USER]
  );
  // A pulling agent acts for the person its key is linked to — THE route's
  // floor for reach 'pull' (`agentsOperatedBy`).
  const key = (agentId: string, personId: string) =>
    h.client!.query(
      `insert into api_keys (id, user_id, key_type, linked_user_id, is_active) values ($1, $2, 'hub_inbound', $3, true)`,
      [randomUUID(), agentId, personId]
    );
  await key(AGENT, USER);
  await key(WORKER, USER);
  await key(PAUSED, USER);
  await key(STRANGER, OTHER_PERSON);
  registerFocusSessionExecutors();
}, 120_000);

beforeEach(() => {
  permSpy.mockReset();
  ladderDefault();
});

describe("update_session addAgentId — an agent handing the session on", () => {
  it("an agent adding ANOTHER agent is PROPOSED; the roster is unchanged until approval, which attaches it", async () => {
    const sessionId = await seedSession();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      addAgentId: WORKER,
    });
    expect(res.status).toBe("proposed");
    expect(await roster(sessionId)).toEqual([AGENT]);

    const [gate] = handOffCalls();
    expect(gate).toMatchObject({
      subjectType: "focus_session",
      action: "assign_agent",
      agentUserId: AGENT,
      // Filed on the session, naming the agent the reviewer hands it to —
      // and the session by its title (`sessionName`), not its goal.
      sessionId,
      data: {
        id: sessionId,
        addAgentId: WORKER,
        agentName: "Worker",
        sessionName: "Hand-off",
      },
    });
    // The roster-only patch never reached the update membrane, which would
    // have auto-approved it.
    expect(permSpy.mock.calls.map((c) => c[0].action)).toEqual([
      "assign_agent",
    ]);

    const approved = await approveHandOff(sessionId, gate!.data!);
    expect(approved).toMatchObject({ success: true });
    expect(await roster(sessionId)).toEqual([AGENT, WORKER]);
  });

  it("the rest of a mixed patch lands; only the hand-off waits, and is said back", async () => {
    const sessionId = await seedSession();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      addAgentId: WORKER,
      progress: 40,
    });
    expect(res.status).toBe("updated");
    if (res.status !== "updated") throw new Error("unreachable");
    expect(res.session.progress).toBe(40);
    expect(res.handOff).toMatchObject({ status: "proposed", agentId: WORKER });
    expect(await roster(sessionId)).toEqual([AGENT]);
    // The update the membrane saw no longer carries the held agent.
    const update = permSpy.mock.calls
      .map((c) => c[0])
      .find((a) => a.action === "update")!;
    expect(update.data?.addAgentId).toBeUndefined();
  });

  it("an `auto` rule for the hand-off door applies it directly", async () => {
    // What the ladder answers when a governance_rules row says auto (rung 2.8).
    permSpy.mockImplementation(async () => ({ granted: true }));
    const sessionId = await seedSession();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      addAgentId: WORKER,
    });
    expect(res.status).toBe("updated");
    expect(handOffCalls()).toHaveLength(1);
    expect(await roster(sessionId)).toEqual([AGENT, WORKER]);
  });

  it("CONTROL — an agent adding ITSELF is not a hand-off: applied, never asked", async () => {
    const sessionId = await seedSession([]);
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      addAgentId: AGENT,
    });
    expect(res.status).toBe("updated");
    expect(handOffCalls()).toHaveLength(0);
    expect(await roster(sessionId)).toEqual([AGENT]);
  });

  it("CONTROL — a PERSON staffing their own session applies directly", async () => {
    const sessionId = await seedSession([]);
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      addAgentId: WORKER,
    });
    expect(res.status).toBe("updated");
    expect(handOffCalls()).toHaveLength(0);
    expect(await roster(sessionId)).toEqual([WORKER]);
  });
});

describe("start_session agentIds — an agent's start naming other agents", () => {
  it("the session starts with the starter only; the named agent waits on a proposal, and approval attaches it", async () => {
    const res = await createFocusSession({
      userId: USER,
      goal: `Hand to the worker ${randomUUID()}`,
      agentUserId: AGENT,
      agentIds: [AGENT, WORKER],
      matchTemplate: false,
      forceCreate: true,
    });
    expect(res.status).toBe("created");
    if (res.status !== "created") throw new Error("unreachable");
    const sessionId = res.session.id;
    expect(await roster(sessionId)).toEqual([AGENT]);
    expect(res.handOffs).toEqual([
      expect.objectContaining({ status: "proposed", agentId: WORKER }),
    ]);

    const [gate] = handOffCalls();
    expect(gate!.data).toMatchObject({ id: sessionId, addAgentId: WORKER });
    await approveHandOff(sessionId, gate!.data!);
    expect(await roster(sessionId)).toEqual([AGENT, WORKER]);
  });

  it("an `auto` rule for the hand-off door puts the named agent on at start", async () => {
    permSpy.mockImplementation(async () => ({ granted: true }));
    const res = await createFocusSession({
      userId: USER,
      goal: `Auto hand-off ${randomUUID()}`,
      agentUserId: AGENT,
      agentIds: [WORKER],
      matchTemplate: false,
      forceCreate: true,
    });
    if (res.status !== "created") throw new Error(`got ${res.status}`);
    expect(res.handOffs).toEqual([
      expect.objectContaining({ status: "granted", agentId: WORKER }),
    ]);
    expect(await roster(res.session.id)).toEqual([AGENT, WORKER]);
  });

  it("CONTROL — a person's start names agents directly, no hand-off asked", async () => {
    const res = await createFocusSession({
      userId: USER,
      goal: `Person hands it ${randomUUID()}`,
      agentIds: [WORKER],
      matchTemplate: false,
      forceCreate: true,
    });
    if (res.status !== "created") throw new Error(`got ${res.status}`);
    expect(handOffCalls()).toHaveLength(0);
    expect(res.handOffs).toBeUndefined();
    expect(await roster(res.session.id)).toEqual([WORKER]);
  });
});

describe("THE route decides which agent may take the session", () => {
  it("update: a PAUSED agent is denied by name and never reaches governance", async () => {
    const sessionId = await seedSession();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      addAgentId: PAUSED,
    });
    expect(res).toMatchObject({ status: "denied" });
    expect((res as { reason: string }).reason).toMatch(
      /^Paused worker is paused/
    );
    expect(handOffCalls()).toHaveLength(0);
    expect(await roster(sessionId)).toEqual([AGENT]);
  });

  it("start: an agent that does not act for the person is denied; the session still starts", async () => {
    const res = await createFocusSession({
      userId: USER,
      goal: `Hand to a stranger ${randomUUID()}`,
      agentUserId: AGENT,
      agentIds: [AGENT, STRANGER],
      matchTemplate: false,
      forceCreate: true,
    });
    if (res.status !== "created") throw new Error(`got ${res.status}`);
    expect(res.handOffs).toEqual([
      expect.objectContaining({
        status: "denied",
        agentId: STRANGER,
        reason: expect.stringMatching(/^Stranger does not act for/),
      }),
    ]);
    expect(handOffCalls()).toHaveLength(0);
    expect(await roster(res.session.id)).toEqual([AGENT]);
  });

  it("an unknown id is denied like a foreign one, never put on the roster", async () => {
    const sessionId = await seedSession();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      addAgentId: randomUUID(),
    });
    expect(res).toMatchObject({ status: "denied" });
    expect(await roster(sessionId)).toEqual([AGENT]);
  });

  it("a pod agent is refused up front, like a foreign one: no person is asked (1342696f)", async () => {
    const sessionId = await seedSession();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      addAgentId: HOUSE,
    });
    expect(res).toMatchObject({ status: "denied" });
    expect((res as { reason: string }).reason).toMatch(
      /^Twin is run by the pod/
    );
    expect(handOffCalls()).toHaveLength(0);
    expect(await roster(sessionId)).toEqual([AGENT]);
  });

  it("a PERSON's add of a pod agent is refused the same way", async () => {
    const sessionId = await seedSession();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      addAgentId: HOUSE,
    });
    expect(res).toMatchObject({ status: "denied" });
    expect((res as { reason: string }).reason).toMatch(
      /^Twin is run by the pod/
    );
    expect(await roster(sessionId)).toEqual([AGENT]);
  });

  it("approving an older hand-off to a pod agent is refused at approval", async () => {
    const sessionId = await seedSession();
    await expect(
      approveHandOff(sessionId, {
        id: sessionId,
        addAgentId: HOUSE,
        agentName: "Twin",
      })
    ).rejects.toThrow(/^Twin is run by the pod/);
    expect(await roster(sessionId)).toEqual([AGENT]);
  });

  it("approval re-asks the route: an agent paused since the proposal is refused, not attached", async () => {
    const sessionId = await seedSession();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      addAgentId: WORKER,
    });
    expect(res.status).toBe("proposed");
    const [gate] = handOffCalls();
    await h.client!.query(
      `update users set agent_paused_at = now() where id = $1`,
      [WORKER]
    );
    try {
      await expect(approveHandOff(sessionId, gate!.data!)).rejects.toThrow(
        /^Worker is paused/
      );
      expect(await roster(sessionId)).toEqual([AGENT]);
    } finally {
      await h.client!.query(
        `update users set agent_paused_at = null where id = $1`,
        [WORKER]
      );
    }
  });
});

describe("delegating a SLOT to another agent — approval finishes the delegation", () => {
  it("proposed with the slot; approving it attaches the agent, delegates the slot, posts the ask and starts the turn", async () => {
    const sessionId = await seedSession();
    await h.client!.query(
      `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
      [
        sessionId,
        JSON.stringify([{ kind: "document", label: "Research brief" }]),
      ]
    );
    h.channel = randomUUID();
    postChannelMessage.mockClear();
    triggerAutoRespond.mockClear();
    try {
      const res = await delegateExpectedOutput({
        sessionId,
        userId: USER,
        expectedLabel: "research brief",
        agentType: "meta",
        actingAgentUserId: AGENT,
      });
      expect(res.status).toBe("proposed");
      expect(postChannelMessage).not.toHaveBeenCalled();
      const [gate] = handOffCalls();
      expect(gate!.data).toMatchObject({
        addAgentId: HOUSE,
        expectedLabel: "Research brief",
        agentType: "meta",
      });

      const approved = await approveHandOff(sessionId, gate!.data!, AGENT);
      expect(approved).toMatchObject({ success: true });
      expect(approved).not.toHaveProperty("refusals");
      expect(await roster(sessionId)).toEqual([AGENT, HOUSE]);
      const slots = (
        await h.client!.query<{
          expected_outputs: Array<Record<string, unknown>>;
        }>(`select expected_outputs from focus_sessions where id = $1`, [
          sessionId,
        ])
      ).rows[0]!.expected_outputs;
      expect(slots[0]).toMatchObject({
        label: "Research brief",
        delegatedTo: "meta",
      });
      expect(postChannelMessage).toHaveBeenCalledTimes(1);
      expect(postChannelMessage.mock.calls[0]![0]).toMatchObject({
        channelId: h.channel,
        agentUserId: AGENT,
      });
      expect(triggerAutoRespond).toHaveBeenCalledTimes(1);
      expect(triggerAutoRespond.mock.calls[0]![0]).toMatchObject({
        agentType: "meta",
        focusSessionId: sessionId,
      });
      // Approving asks governance nothing more: one hand-off, one proposal.
      expect(handOffCalls()).toHaveLength(1);
    } finally {
      h.channel = null;
    }
  });
});

// ── WORK FIT (decision a47cab7b) ────────────────────────────────────────────
// What an agent accepts is declared on its TEMPLATE (`accepts`) and allowed
// per COMPUTER (`agentMetadata.takes`); a hand-off whose session's work
// protocol does not fit both is refused BEFORE governance, and again at
// approval (the computer may have changed since).
const MAC = "88888888-8888-4888-8888-888888888888";
/** USER's agent on MAC, which takes work-folder runs only. */
const MAC_WORKER = "99999999-9999-4999-8999-999999999999";
/** USER's agent whose template accepts work-folder runs only. */
const FOLDER_AGENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
/** USER's agent whose template accepts code only, on MAC (work-folder only). */
const CODE_ON_MAC = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
/** USER's agent whose template row was stored with the old name, "playbook". */
const LEGACY_FOLDER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

/** A playbook row declaring work-folder runs (0501; this DDL sets no defaults). */
async function seedPlaybook(): Promise<string> {
  const id = randomUUID();
  await h.client!.query(
    `insert into playbooks (id, created_by, name, goal_template, work) values ($1, $2, $3, 'Do it', 'work-folder')`,
    [id, USER, `Playbook ${id}`]
  );
  return id;
}

async function seedPlaybookSession(agentIds: string[] = [AGENT]) {
  const id = await seedSession(agentIds);
  await h.client!.query(
    `update focus_sessions set playbook_id = $2 where id = $1`,
    [id, await seedPlaybook()]
  );
  return id;
}

/**
 * A code session: no playbook, and it declares the pull request it makes.
 * With no code deliverable a session with no playbook is general work
 * (founder, 17 Dec 2026), as `seedSession` leaves it.
 */
async function seedCodeSession(
  agentIds: string[] = [AGENT],
  deliverable: Record<string, unknown> = { kind: "pull_request", label: "PR" }
) {
  const id = await seedSession(agentIds);
  await h.client!.query(
    `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
    [id, JSON.stringify([deliverable])]
  );
  return id;
}

const setMacTakes = (takes: string[] | null) =>
  h.client!.query(`update users set agent_metadata = $2::jsonb where id = $1`, [
    MAC,
    JSON.stringify(takes ? { takes } : {}),
  ]);

describe("work fit: the template's accepts ∩ the computer's takes", () => {
  beforeAll(async () => {
    await h.client!.query(
      `insert into users (id, email, name, user_type, agent_type, created_by_user_id, agent_metadata) values
        ($1, 'mac@x.test', 'Mac', 'agent', 'machine', $2, '{"takes":["work-folder"]}'::jsonb)`,
      [MAC, USER]
    );
    await h.client!.query(
      `insert into agent_templates (id, slug, name, harness, aliases, worker, accepts) values
        ($1, 'folder-only', 'Folder only', 'folder-only', '[]'::jsonb, false, '["work-folder"]'::jsonb),
        ($2, 'code-only', 'Code only', 'code-only', '[]'::jsonb, false, '["code"]'::jsonb),
        ($3, 'legacy-folder', 'Legacy folder', 'legacy-folder', '[]'::jsonb, false, '["playbook"]'::jsonb)`,
      [randomUUID(), randomUUID(), randomUUID()]
    );
    await h.client!.query(
      `insert into users (id, email, name, user_type, created_by_user_id, host_user_id, agent_template_slug) values
        ($1, 'mw@x.test', 'Claude Code on Mac', 'agent', $4, $5, null),
        ($2, 'fa@x.test', 'Folder agent', 'agent', $4, null, 'folder-only'),
        ($3, 'cm@x.test', 'Code agent on Mac', 'agent', $4, $5, 'code-only'),
        ($6, 'lf@x.test', 'Legacy folder agent', 'agent', $4, null, 'legacy-folder')`,
      [MAC_WORKER, FOLDER_AGENT, CODE_ON_MAC, USER, MAC, LEGACY_FOLDER]
    );
    for (const agentId of [
      MAC_WORKER,
      FOLDER_AGENT,
      CODE_ON_MAC,
      LEGACY_FOLDER,
    ]) {
      await h.client!.query(
        `insert into api_keys (id, user_id, key_type, linked_user_id, is_active) values ($1, $2, 'hub_inbound', $3, true)`,
        [randomUUID(), agentId, USER]
      );
    }
  });

  it("the computer's takes: code work to a work-folder-only computer is refused before governance, by name", async () => {
    const sessionId = await seedCodeSession();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      addAgentId: MAC_WORKER,
    });
    expect(res).toMatchObject({ status: "denied" });
    expect((res as { reason: string }).reason).toBe(
      "Claude Code on Mac does not take code work: it takes playbook runs over pod data only. Hand it to an agent that takes it (synap_list_agents)."
    );
    expect(handOffCalls()).toHaveLength(0);
    expect(await roster(sessionId)).toEqual([AGENT]);
  });

  it("general work (no playbook, no code deliverable) fits a work-folder-only computer: governance decides (founder, 17 Dec 2026)", async () => {
    const sessionId = await seedSession();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      addAgentId: MAC_WORKER,
    });
    // The reply says the work type handed: a code hand-off that reads
    // work-folder has not declared its pull request yet.
    expect(res).toMatchObject({ status: "proposed", work: "work-folder" });
    expect(handOffCalls()).toHaveLength(1);
  });

  it("a design deliverable is code work (the worker runs it in the code protocol): refused on a work-folder-only computer, by name", async () => {
    const sessionId = await seedCodeSession([AGENT], {
      kind: "design",
      label: "Design",
    });
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      addAgentId: MAC_WORKER,
    });
    expect(res).toMatchObject({ status: "denied" });
    expect((res as { reason: string }).reason).toMatch(
      /^Claude Code on Mac does not take code work: it takes playbook runs over pod data only\./
    );
    expect(handOffCalls()).toHaveLength(0);
  });

  it("CONTROL — a design or PR session is offered to an agent that takes code work, and the reply says code", async () => {
    for (const deliverable of [
      { kind: "design", label: "Design" },
      // A template slot names its kind as `type` (slotKindOf).
      { type: "pull_request", label: "PR" },
    ]) {
      const sessionId = await seedCodeSession([AGENT], deliverable);
      const res = await updateFocusSession({
        sessionId,
        userId: USER,
        agentUserId: AGENT,
        addAgentId: WORKER,
      });
      expect(res, JSON.stringify(deliverable)).toMatchObject({
        status: "proposed",
        work: "code",
      });
    }
  });

  it("CONTROL — a playbook run over pod data fits the same computer: governance decides", async () => {
    const sessionId = await seedPlaybookSession();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      addAgentId: MAC_WORKER,
    });
    expect(res.status).toBe("proposed");
    expect(handOffCalls()).toHaveLength(1);
  });

  it("the template's accepts: a work-folder-only template is refused code work, with no computer at all", async () => {
    const sessionId = await seedCodeSession();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      addAgentId: FOLDER_AGENT,
    });
    expect(res).toMatchObject({ status: "denied" });
    expect((res as { reason: string }).reason).toMatch(
      /^Folder agent does not take code work: it takes playbook runs over pod data only\./
    );
    expect(handOffCalls()).toHaveLength(0);
  });

  it("nothing in common (code template on a work-folder computer) is said as such, for any work", async () => {
    const sessionId = await seedPlaybookSession();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      addAgentId: CODE_ON_MAC,
    });
    expect(res).toMatchObject({ status: "denied" });
    expect((res as { reason: string }).reason).toMatch(
      /^Code agent on Mac does not take playbook runs over pod data: what its program accepts and what its computer takes have nothing in common\./
    );
  });

  it("approval re-checks the fit: a computer that stopped taking the work refuses it, nothing attached", async () => {
    const sessionId = await seedPlaybookSession();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      addAgentId: MAC_WORKER,
    });
    expect(res.status).toBe("proposed");
    const [gate] = handOffCalls();
    await setMacTakes(["code"]);
    try {
      await expect(approveHandOff(sessionId, gate!.data!)).rejects.toThrow(
        /^Claude Code on Mac does not take playbook runs over pod data: it takes code work only\./
      );
      expect(await roster(sessionId)).toEqual([AGENT]);
    } finally {
      await setMacTakes(["work-folder"]);
    }
  });

  it("start: the fit is judged AFTER the bind — a session the facts bind to a playbook fits a work-folder-only agent", async () => {
    h.bindTo = await seedPlaybook();
    try {
      const res = await createFocusSession({
        userId: USER,
        goal: `Bound on facts ${randomUUID()}`,
        agentUserId: AGENT,
        agentIds: [AGENT, FOLDER_AGENT],
        matchTemplate: false,
        forceCreate: true,
        bindOnFacts: true,
      });
      if (res.status !== "created") throw new Error(`got ${res.status}`);
      expect(res.binding).toBe("Bound on the facts.");
      expect(res.handOffs).toEqual([
        expect.objectContaining({
          status: "proposed",
          agentId: FOLDER_AGENT,
          work: "work-folder",
        }),
      ]);
    } finally {
      h.bindTo = null;
    }
  });

  it("start: unbound with no code deliverable is general work, so it fits that agent too", async () => {
    const res = await createFocusSession({
      userId: USER,
      goal: `Not bound ${randomUUID()}`,
      agentUserId: AGENT,
      agentIds: [AGENT, FOLDER_AGENT],
      matchTemplate: false,
      forceCreate: true,
      bindOnFacts: true,
    });
    if (res.status !== "created") throw new Error(`got ${res.status}`);
    expect(res.handOffs).toEqual([
      expect.objectContaining({ status: "proposed", agentId: FOLDER_AGENT }),
    ]);
  });

  it("CONTROL — start: unbound and declaring its pull request, the session is code work, refused for that agent", async () => {
    const res = await createFocusSession({
      userId: USER,
      goal: `Not bound, a PR ${randomUUID()}`,
      agentUserId: AGENT,
      agentIds: [AGENT, FOLDER_AGENT],
      expectedOutputs: [{ kind: "pull_request", label: "PR" }],
      matchTemplate: false,
      forceCreate: true,
      bindOnFacts: true,
    });
    if (res.status !== "created") throw new Error(`got ${res.status}`);
    expect(res.handOffs).toEqual([
      expect.objectContaining({ status: "denied", agentId: FOLDER_AGENT }),
    ]);
  });

  it("a PERSON's own add of an agent that does not take the work is refused in the same words, nothing written", async () => {
    const sessionId = await seedCodeSession([]);
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      addAgentId: FOLDER_AGENT,
    });
    expect(res).toMatchObject({ status: "denied" });
    expect((res as { reason: string }).reason).toBe(
      "Folder agent does not take code work: it takes playbook runs over pod data only. Hand it to an agent that takes it (synap_list_agents)."
    );
    expect(await roster(sessionId)).toEqual([]);
    expect(permSpy).not.toHaveBeenCalled();
  });

  it("CONTROL — a PERSON's own add of an agent that takes the work applies, never asked", async () => {
    const sessionId = await seedPlaybookSession([]);
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      addAgentId: FOLDER_AGENT,
    });
    expect(res.status).toBe("updated");
    expect(handOffCalls()).toHaveLength(0);
    expect(await roster(sessionId)).toEqual([FOLDER_AGENT]);
  });

  it('a template row stored with "playbook" (the old name) takes work-folder runs', async () => {
    const sessionId = await seedPlaybookSession();
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      addAgentId: LEGACY_FOLDER,
    });
    expect(res.status).toBe("proposed");
    expect(handOffCalls()).toHaveLength(1);
  });

  it("CONTROL — a computer with no takes takes every protocol", async () => {
    await setMacTakes(null);
    try {
      const sessionId = await seedSession();
      const res = await updateFocusSession({
        sessionId,
        userId: USER,
        agentUserId: AGENT,
        addAgentId: MAC_WORKER,
      });
      expect(res.status).toBe("proposed");
    } finally {
      await setMacTakes(["work-folder"]);
    }
  });
});

describe("update_session removeAgentId — one agent off the roster", () => {
  it("an agent removing ITSELF applies at once, never asked; the others stay", async () => {
    const sessionId = await seedSession([AGENT, WORKER]);
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: WORKER,
      removeAgentId: WORKER,
    });
    expect(res.status).toBe("updated");
    if (res.status !== "updated") throw new Error("unreachable");
    expect(res.session.agentIds).toEqual([AGENT]);
    expect(handOffCalls()).toHaveLength(0);
    expect(permSpy).not.toHaveBeenCalled();
    expect(await roster(sessionId)).toEqual([AGENT]);
  });

  it("an agent removing ANOTHER agent is PROPOSED on its own door; approval takes it off", async () => {
    const sessionId = await seedSession([AGENT, WORKER]);
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      removeAgentId: WORKER,
    });
    expect(res.status).toBe("proposed");
    expect(await roster(sessionId)).toEqual([AGENT, WORKER]);
    expect(handOffCalls()).toHaveLength(0);
    const [gate] = removalCalls();
    expect(gate).toMatchObject({
      subjectType: "focus_session",
      action: "remove_agent",
      agentUserId: AGENT,
      sessionId,
      data: { id: sessionId, removeAgentId: WORKER, agentName: "Worker" },
    });
    expect(gate!.data!.addAgentId).toBeUndefined();
    await expect(
      approveHandOff(sessionId, gate!.data!, AGENT, "remove_agent")
    ).resolves.toMatchObject({ success: true, agentIds: [AGENT] });
    expect(await roster(sessionId)).toEqual([AGENT]);
  });

  it("SECURITY: an `auto` rule for hand-offs never lets an agent take another agent off", async () => {
    // What the ladder answers when a person's rule says auto for
    // `focus_session.assign_agent` ("Always allow hand-offs") and nothing
    // for removals (security review of #1761).
    permSpy.mockImplementation(async (args: PermArgs) =>
      args.action === "remove_agent" && args.agentUserId
        ? {
            granted: false,
            proposalId: randomUUID(),
            proposalType: "remove_agent",
            summary: "Take Worker off",
          }
        : { granted: true }
    );
    const sessionId = await seedSession([AGENT, WORKER]);
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      removeAgentId: WORKER,
    });
    expect(res.status).toBe("proposed");
    expect(await roster(sessionId)).toEqual([AGENT, WORKER]);
  });

  it("a removal filed under the hand-off door before it had its own still approves", async () => {
    const sessionId = await seedSession([AGENT, WORKER]);
    await expect(
      approveHandOff(sessionId, { id: sessionId, removeAgentId: WORKER })
    ).resolves.toMatchObject({ success: true, agentIds: [AGENT] });
    expect(await roster(sessionId)).toEqual([AGENT]);
  });

  it("a PERSON removes directly; removing an agent not on the roster writes nothing", async () => {
    const sessionId = await seedSession([AGENT, WORKER]);
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      removeAgentId: AGENT,
    });
    expect(res.status).toBe("updated");
    expect(await roster(sessionId)).toEqual([WORKER]);
    const again = await updateFocusSession({
      sessionId,
      userId: USER,
      removeAgentId: AGENT,
    });
    expect(again.status).toBe("updated");
    expect(await roster(sessionId)).toEqual([WORKER]);
    expect(handOffCalls()).toHaveLength(0);
  });

  it("the rest of a mixed patch lands with a self-removal", async () => {
    const sessionId = await seedSession([AGENT, WORKER]);
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: WORKER,
      removeAgentId: WORKER,
      progress: 30,
    });
    expect(res.status).toBe("updated");
    if (res.status !== "updated") throw new Error("unreachable");
    expect(res.session.progress).toBe(30);
    expect(res.session.agentIds).toEqual([AGENT]);
    // The update the membrane saw never carried the removal.
    const update = permSpy.mock.calls
      .map((c) => c[0])
      .find((a) => a.action === "update")!;
    expect(update.data?.removeAgentId).toBeUndefined();
  });
});

/**
 * CHILD ACTS (plan 50e1ee8e W2): a person, or their orchestrator within
 * governance, stops a session's running agent, takes the session over, or
 * hands it to another agent. Each act fences the old run with its cause
 * (`fenced_by`), records who (0538: the person, and the agent that asked),
 * and says it in the room. An agent's REASSIGN is ONE hand-off proposal
 * carrying both halves, never auto-granted (lead's default, 16 Dec 2026).
 */
describe("child acts — stop, take over, reassign", () => {
  const ROOM = "88888888-8888-4888-8888-888888888888";

  /** A session in a room, with `HOUSE`'s worker run on it (when `run`). */
  async function childSession(
    agentIds: string[],
    run: boolean
  ): Promise<string> {
    const id = await seedSession(agentIds);
    await h.client!.query(
      `update focus_sessions set channel_id = $2 where id = $1`,
      [id, ROOM]
    );
    if (run) {
      await h.client!.query(
        `insert into session_runners (session_id, client_key, user_id, agent_user_id, api_key_id, harness, conversation_id, process_key, run_epoch, state, first_seen_at, last_seen_at)
         values ($1, $2, $3, $4, $5, 'claude-code', 'conv-1', 'mac:1:1765400000000', 1, 'busy', now(), now())`,
        [
          id,
          `key:${randomUUID()}|conv:claude-code:conv-1`,
          USER,
          HOUSE,
          randomUUID(),
        ]
      );
    }
    return id;
  }

  const fence = async (sessionId: string) =>
    (
      await h.client!.query<{
        fenced_by: string | null;
        fenced_by_user_id: string | null;
        fenced_by_agent_id: string | null;
      }>(
        `select fenced_by, fenced_by_user_id, fenced_by_agent_id from session_runners where session_id = $1`,
        [sessionId]
      )
    ).rows[0];

  const roomLines = () =>
    postChannelMessage.mock.calls
      .map((c) => c[0])
      .filter((m) => m.channelId === ROOM && m.role === "system")
      .map((m) => m.content);

  beforeAll(async () => {
    // The derived DDL carries no index: an attach into a room enrols the
    // agent `on conflict (channel_id, member_id)`, which needs the real one
    // (0000_baseline_schema.sql).
    await h.client!.exec(
      `create unique index if not exists "channel_members_channel_member_unique"
         on "channel_members" ("channel_id", "member_id");`
    );
  });
  beforeEach(() => postChannelMessage.mockClear());

  it("an agent's REASSIGN files ONE hand-off proposal carrying both halves, forced; nothing moves until the person approves", async () => {
    const sessionId = await childSession([HOUSE], true);
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      addAgentId: WORKER,
      removeAgentId: HOUSE,
    });
    expect(res.status).toBe("proposed");
    expect(await roster(sessionId)).toEqual([HOUSE]);
    expect(handOffCalls()).toHaveLength(1);
    expect(handOffCalls()[0]).toMatchObject({
      forcePropose: true,
      data: {
        addAgentId: WORKER,
        agentName: "Worker",
        removeAgentId: HOUSE,
        removedAgentName: "Twin",
      },
    });
    // Never a second proposal for the removal half.
    expect(removalCalls()).toHaveLength(0);
    expect((await fence(sessionId))!.fenced_by).toBeNull();
  });

  it("THE RULE does not apply to a reassign: a rule that hands work on without asking grants a pure hand-off, never one that takes an agent off", async () => {
    // The ladder with an `auto` rule for hand-offs: granted, unless the door
    // forces a proposal (rung 2.1, above every rule).
    permSpy.mockImplementation(async (args: PermArgs) =>
      args.forcePropose === true
        ? {
            granted: false,
            proposalId: randomUUID(),
            proposalType: String(args.action),
            summary: "Hand session",
          }
        : { granted: true }
    );
    const pure = await seedSession([AGENT]);
    const handed = await updateFocusSession({
      sessionId: pure,
      userId: USER,
      agentUserId: AGENT,
      addAgentId: WORKER,
    });
    expect(handed.status).toBe("updated");
    expect(await roster(pure)).toEqual([AGENT, WORKER]);

    const reassigned = await childSession([HOUSE], true);
    const res = await updateFocusSession({
      sessionId: reassigned,
      userId: USER,
      agentUserId: AGENT,
      addAgentId: WORKER,
      removeAgentId: HOUSE,
    });
    expect(res.status).toBe("proposed");
    expect(await roster(reassigned)).toEqual([HOUSE]);
    expect((await fence(reassigned))!.fenced_by).toBeNull();
  });

  it("approving the reassign puts the new agent on and takes the old off in one act: its run fenced `reassign`, the approver and the asking agent recorded, the room told", async () => {
    const sessionId = await childSession([HOUSE], true);
    await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      addAgentId: WORKER,
      removeAgentId: HOUSE,
    });
    const [gate] = handOffCalls();
    await expect(
      approveHandOff(sessionId, gate!.data!, AGENT)
    ).resolves.toMatchObject({ success: true, agentIds: [WORKER] });
    expect(await roster(sessionId)).toEqual([WORKER]);
    expect(await fence(sessionId)).toEqual({
      fenced_by: "reassign",
      fenced_by_user_id: USER,
      fenced_by_agent_id: AGENT,
    });
    expect(roomLines()).toEqual(["Handed to Worker"]);
  });

  it("a PERSON's stop fences the run `stop`, names the person, and the room says Stopped by", async () => {
    const sessionId = await childSession([HOUSE], true);
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      removeAgentId: HOUSE,
      removeAs: "stop",
    });
    expect(res.status).toBe("updated");
    expect(await roster(sessionId)).toEqual([]);
    expect(await fence(sessionId)).toEqual({
      fenced_by: "stop",
      fenced_by_user_id: USER,
      fenced_by_agent_id: null,
    });
    expect(roomLines()).toEqual(["Stopped by Antoine"]);
    // Governance is never asked of the person's own act.
    expect(removalCalls()).toHaveLength(0);
  });

  it("a stop with no live run says nothing in the room; a take over always says it", async () => {
    const stopped = await childSession([HOUSE], false);
    await updateFocusSession({
      sessionId: stopped,
      userId: USER,
      removeAgentId: HOUSE,
      removeAs: "stop",
    });
    expect(await roster(stopped)).toEqual([]);
    expect(roomLines()).toEqual([]);

    const taken = await childSession([HOUSE], true);
    await updateFocusSession({
      sessionId: taken,
      userId: USER,
      removeAgentId: HOUSE,
      removeAs: "take_over",
    });
    expect(await fence(taken)).toEqual({
      fenced_by: "takeover",
      fenced_by_user_id: USER,
      fenced_by_agent_id: null,
    });
    expect(roomLines()).toEqual(["Taken over by Antoine"]);
  });

  it("an agent's stop of another agent asks the removal door with what it is; approving it fences `stop` with the approver and the agent", async () => {
    const sessionId = await childSession([HOUSE], true);
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      removeAgentId: HOUSE,
      removeAs: "stop",
    });
    expect(res.status).toBe("proposed");
    const [gate] = removalCalls();
    expect(gate!.data).toMatchObject({
      removeAgentId: HOUSE,
      removeAs: "stop",
    });
    expect((await fence(sessionId))!.fenced_by).toBeNull();
    await approveHandOff(sessionId, gate!.data!, AGENT, "remove_agent");
    expect(await fence(sessionId)).toEqual({
      fenced_by: "stop",
      fenced_by_user_id: USER,
      fenced_by_agent_id: AGENT,
    });
    expect(roomLines()).toEqual(["Stopped by Antoine"]);
  });

  it("a PERSON's reassign (an add and a removal in one patch) fences `reassign` and the room names the new agent", async () => {
    const sessionId = await childSession([HOUSE], true);
    await updateFocusSession({
      sessionId,
      userId: USER,
      addAgentId: WORKER,
      removeAgentId: HOUSE,
    });
    expect(await roster(sessionId)).toEqual([WORKER]);
    expect(await fence(sessionId)).toEqual({
      fenced_by: "reassign",
      fenced_by_user_id: USER,
      fenced_by_agent_id: null,
    });
    expect(roomLines()).toEqual(["Handed to Worker"]);
  });

  /** The Hub door, called by the person, or by `agentUserId`'s key. */
  async function hubPatch(agentUserId?: string) {
    const { OpenAPIHono } = await import("@hono/zod-openapi");
    const { registerFocusSessionsRoutes } =
      await import("../../../routers/hub-protocol/rest/focus-sessions.js");
    const app = new OpenAPIHono();
    app.use("*", async (c, next) => {
      c.set("userId" as never, USER as never);
      c.set("scopes" as never, ["hub-protocol.write"] as never);
      if (agentUserId) c.set("agentUserId" as never, agentUserId as never);
      await next();
    });
    registerFocusSessionsRoutes(app as never);
    return (sessionId: string, body: Record<string, unknown>) =>
      app.request(`/focus-sessions/${sessionId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
  }

  it("the WHOLESALE roster replace (Hub PATCH agentIds) says it in the room like every other door: Handed to …", async () => {
    const hub = await hubPatch();
    const patch = (sessionId: string, agentIds: string[]) =>
      hub(sessionId, { agentIds });

    const sessionId = await childSession([HOUSE], true);
    const res = await patch(sessionId, [WORKER]);
    expect(res.status).toBe(200);
    expect(await roster(sessionId)).toEqual([WORKER]);
    expect(await fence(sessionId)).toEqual({
      fenced_by: "reassign",
      fenced_by_user_id: USER,
      fenced_by_agent_id: null,
    });
    expect(roomLines()).toEqual(["Handed to Worker"]);

    // CONTROL: a replace that only takes an agent off is a plain hand-off,
    // silent on this door as on the others.
    postChannelMessage.mockClear();
    const dropped = await childSession([HOUSE, WORKER], true);
    expect((await patch(dropped, [WORKER])).status).toBe(200);
    expect(await fence(dropped)).toMatchObject({ fenced_by: "handoff" });
    expect(roomLines()).toEqual([]);
  });

  it("an AGENT's wholesale roster that swaps one agent for another is the reassign: ONE forced hand-off proposal, nothing moves, even under a rule that hands work on without asking", async () => {
    // An `auto` rule for hand-offs: granted, unless the door forces a proposal.
    permSpy.mockImplementation(async (args: PermArgs) =>
      args.forcePropose === true
        ? {
            granted: false,
            proposalId: randomUUID(),
            proposalType: String(args.action),
            summary: "Hand session",
          }
        : { granted: true }
    );
    const hub = await hubPatch(AGENT);
    const sessionId = await childSession([AGENT, HOUSE], true);
    const res = await hub(sessionId, { agentIds: [AGENT, WORKER] });
    expect(res.status).toBe(202);
    expect(await roster(sessionId)).toEqual([AGENT, HOUSE]);
    expect((await fence(sessionId))!.fenced_by).toBeNull();
    expect(handOffCalls()).toHaveLength(1);
    expect(handOffCalls()[0]).toMatchObject({
      forcePropose: true,
      data: { addAgentId: WORKER, removeAgentId: HOUSE },
    });
    expect(removalCalls()).toHaveLength(0);
    expect(roomLines()).toEqual([]);
  });

  it("an AGENT's wholesale roster that only leaves another agent out is refused, nothing written (take it off with removeAgentId)", async () => {
    const hub = await hubPatch(AGENT);
    const sessionId = await childSession([AGENT, HOUSE], true);
    const res = await hub(sessionId, { agentIds: [AGENT] });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(
      /removeAgentId/
    );
    expect(await roster(sessionId)).toEqual([AGENT, HOUSE]);
    expect((await fence(sessionId))!.fenced_by).toBeNull();
    // Two out for one in is no swap: refused too.
    const two = await childSession([AGENT, HOUSE, PAUSED], true);
    expect((await hub(two, { agentIds: [AGENT, WORKER] })).status).toBe(400);
    expect(await roster(two)).toEqual([AGENT, HOUSE, PAUSED]);
  });

  it("CONTROL — an AGENT's wholesale roster that leaves only ITSELF out applies: an agent may take itself off", async () => {
    ladderDefault();
    const hub = await hubPatch(AGENT);
    const sessionId = await childSession([AGENT, HOUSE], true);
    expect((await hub(sessionId, { agentIds: [HOUSE] })).status).toBe(200);
    expect(await roster(sessionId)).toEqual([HOUSE]);
    expect((await fence(sessionId))!.fenced_by).toBeNull();
  });

  it("a PERSON's reassign whose rest of the patch fails inside its write changes nothing: roster kept, no fence, no room line (MCP)", async () => {
    const sessionId = await childSession([HOUSE], true);
    h.raceNextWrite = true;
    const res = await updateFocusSession({
      sessionId,
      userId: USER,
      addAgentId: WORKER,
      removeAgentId: HOUSE,
      progress: 40,
    });
    expect(res.status).toBe("conflict");
    expect(await roster(sessionId)).toEqual([HOUSE]);
    expect((await fence(sessionId))!.fenced_by).toBeNull();
    expect(roomLines()).toEqual([]);
  });

  it("a PERSON's reassign whose rest of the patch fails inside its write changes nothing: roster kept, no fence, no room line (Hub)", async () => {
    const hub = await hubPatch();
    const sessionId = await childSession([HOUSE], true);
    h.raceNextWrite = true;
    const res = await hub(sessionId, {
      addAgentId: WORKER,
      removeAgentId: HOUSE,
      progress: 40,
    });
    expect(res.status).toBe(409);
    expect(await roster(sessionId)).toEqual([HOUSE]);
    expect((await fence(sessionId))!.fenced_by).toBeNull();
    expect(roomLines()).toEqual([]);
  });

  it("CONTROL — a PERSON's reassign with the rest of its patch lands in one act on the Hub door: roster swapped, `reassign` fenced, the room told once", async () => {
    const hub = await hubPatch();
    const sessionId = await childSession([HOUSE], true);
    const res = await hub(sessionId, {
      addAgentId: WORKER,
      removeAgentId: HOUSE,
      progress: 40,
    });
    expect(res.status).toBe(200);
    expect(await roster(sessionId)).toEqual([WORKER]);
    expect(await fence(sessionId)).toEqual({
      fenced_by: "reassign",
      fenced_by_user_id: USER,
      fenced_by_agent_id: null,
    });
    expect(roomLines()).toEqual(["Handed to Worker"]);
  });

  it("CONTROL — a plain removal stays a `handoff` and says nothing in the room", async () => {
    const sessionId = await childSession([HOUSE], true);
    await updateFocusSession({
      sessionId,
      userId: USER,
      removeAgentId: HOUSE,
    });
    expect(await fence(sessionId)).toMatchObject({ fenced_by: "handoff" });
    expect(roomLines()).toEqual([]);
  });

  it("removeAs with no removal is refused, nothing written", async () => {
    const sessionId = await childSession([HOUSE], true);
    await expect(
      updateFocusSession({ sessionId, userId: USER, removeAs: "stop" })
    ).rejects.toThrow(/removeAs says why an agent comes off/);
    expect(await roster(sessionId)).toEqual([HOUSE]);
  });
});

describe("the orchestrator proof — the gate tells the ladder who is the person's orchestrator", () => {
  /** USER's own agent (lineage: created by USER), named orchestrator below. */
  const ORCH = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  /** Another of USER's own agents. */
  const ORCH2 = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

  const proofs = () => handOffCalls().map((a) => a.orchestratorOf ?? null);
  const pointTo = (agentId: string | null) =>
    h.client!.query(
      `insert into user_preferences (user_id, orchestrator_agent_id, updated_at) values ($1, $2, now())
       on conflict (user_id) do update set orchestrator_agent_id = excluded.orchestrator_agent_id`,
      [USER, agentId]
    );

  beforeAll(async () => {
    await h.client!.exec(
      `create unique index if not exists user_preferences_user_id_uq on user_preferences (user_id)`
    );
    await h.client!.query(
      `insert into users (id, email, name, user_type, agent_type, created_by_user_id, is_personal_agent) values
        ($1, 'or@x.test', 'Orchestrator', 'agent', 'claude-code', $3, false),
        ($2, 'or2@x.test', 'Codex', 'agent', 'codex', $3, false)`,
      [ORCH, ORCH2, USER]
    );
    for (const id of [ORCH, ORCH2]) {
      await h.client!.query(
        `insert into api_keys (id, user_id, key_type, linked_user_id, is_active) values ($1, $2, 'hub_inbound', $3, true)`,
        [randomUUID(), id, USER]
      );
    }
  });

  beforeEach(async () => {
    await pointTo(ORCH);
    await h.client!.query(
      `update users set is_personal_agent = false, agent_paused_at = null where id in ($1, $2)`,
      [ORCH, ORCH2]
    );
  });

  it("the person's orchestrator handing on: the proof names it and the person", async () => {
    const sessionId = await seedSession([ORCH]);
    await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: ORCH,
      addAgentId: WORKER,
    });
    expect(proofs()).toEqual([{ agentUserId: ORCH, forUserId: USER }]);
  });

  it("another agent handing on: no proof", async () => {
    const sessionId = await seedSession([AGENT]);
    await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      addAgentId: WORKER,
    });
    expect(proofs()).toEqual([null]);
  });

  it("a switched orchestrator: the old one is no longer proven", async () => {
    await pointTo(ORCH2);
    const sessionId = await seedSession([ORCH]);
    await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: ORCH,
      addAgentId: WORKER,
    });
    expect(proofs()).toEqual([null]);
  });

  it("a paused orchestrator: the pointer reads as none, so it is not proven", async () => {
    await h.client!.query(
      `update users set agent_paused_at = now() where id = $1`,
      [ORCH]
    );
    const sessionId = await seedSession([ORCH]);
    await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: ORCH,
      addAgentId: WORKER,
    });
    expect(proofs()).toEqual([null]);
  });

  it("a CHOSEN orchestrator that is paused: nobody orchestrates, Synap AI is NOT proven in its place", async () => {
    // ORCH2 is the person's Synap AI; they chose ORCH, which is now paused.
    await h.client!.query(
      `update users set is_personal_agent = true where id = $1`,
      [ORCH2]
    );
    await h.client!.query(
      `update users set agent_paused_at = now() where id = $1`,
      [ORCH]
    );
    const sessionId = await seedSession([ORCH2]);
    await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: ORCH2,
      addAgentId: WORKER,
    });
    expect(proofs()).toEqual([null]);
    // CONTROL: with no choice at all, the same Synap AI IS the orchestrator.
    permSpy.mockClear();
    await pointTo(null);
    const own = await seedSession([ORCH2]);
    await updateFocusSession({
      sessionId: own,
      userId: USER,
      agentUserId: ORCH2,
      addAgentId: WORKER,
    });
    expect(proofs()).toEqual([{ agentUserId: ORCH2, forUserId: USER }]);
  });

  it("no pointer: the person's Synap AI is the orchestrator, unless it is paused", async () => {
    await pointTo(null);
    await h.client!.query(
      `update users set is_personal_agent = true where id = $1`,
      [ORCH]
    );
    const first = await seedSession([ORCH]);
    await updateFocusSession({
      sessionId: first,
      userId: USER,
      agentUserId: ORCH,
      addAgentId: WORKER,
    });
    expect(proofs()).toEqual([{ agentUserId: ORCH, forUserId: USER }]);

    permSpy.mockClear();
    await h.client!.query(
      `update users set agent_paused_at = now() where id = $1`,
      [ORCH]
    );
    const second = await seedSession([ORCH]);
    await updateFocusSession({
      sessionId: second,
      userId: USER,
      agentUserId: ORCH,
      addAgentId: WORKER,
    });
    expect(proofs()).toEqual([null]);
  });

  it("a reassign (add one, take another off in the same call) never carries the proof", async () => {
    const sessionId = await seedSession([ORCH, AGENT]);
    await updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: ORCH,
      addAgentId: WORKER,
      removeAgentId: AGENT,
    });
    expect(proofs()).toEqual([null]);
    // CONTROL: taking ITSELF off is not a reassign of another agent's work.
    permSpy.mockClear();
    const own = await seedSession([ORCH]);
    await updateFocusSession({
      sessionId: own,
      userId: USER,
      agentUserId: ORCH,
      addAgentId: WORKER,
      removeAgentId: ORCH,
    });
    expect(proofs()).toEqual([{ agentUserId: ORCH, forUserId: USER }]);
  });
});
