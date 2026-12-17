/**
 * Hub `POST /focus-sessions` from the IS, THROUGH the route: the start's
 * `agentIds` are the named persona's hand-offs, each decided by the real
 * hand-off gate (`gateAgentHandOff`, run by the real `createFocusSession`),
 * and the reply says each decision as PATCH does (`handOffs`): a proposed one
 * with its proposal, a denied one with its reason. A role named on the start
 * reaches the gate (`handedRole`).
 *
 * The request scopes are the ones the auth middleware enters: a pod-signed IS
 * turn (`runWithDelegatedTurnAgent`, `act.sub`), which may name only the agent
 * the pod signed for it; the stored IS key on the legacy delegated-operator
 * path (its own agent set AND entered as the acting agent,
 * `runWithActingAgent`), which governs the start as that agent.
 *
 * Real: the route, `hubActingAgent`, `agentBelongsTo`, `createFocusSession`,
 * `gateAgentHandOff`, the role check, on PGlite with every @synap/database
 * table. Stubbed as in `services/focus-sessions/__tests__/hand-role.pglite.test.ts`
 * (whose harness this copies): `checkPermissionOrPropose` (routed by action and
 * by the handed agent), the room, realtime, project placement, spawn lineage,
 * bind on facts and block guidelines.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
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
vi.mock(
  "../../../services/focus-sessions/ensure-session-channel.js",
  async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return { ...actual, ensureSessionChannel: async () => null };
  }
);
vi.mock(
  "../../../services/messaging/post-message.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    postChannelMessage: async () => ({
      success: true as const,
      messageId: "msg-1",
    }),
  })
);
vi.mock("../../../utils/trigger-auto-respond.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  triggerAutoRespond: async () => true,
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, emitHubRealtimeEvent: () => undefined };
});
vi.mock(
  "../../../services/focus-sessions/bind-on-facts.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    bindOnFacts: async () => ({ decision: "none" }),
  })
);
vi.mock(
  "../../../services/focus-sessions/block-guidelines.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    guidanceForBlockedSlots: vi.fn(async () => undefined),
  })
);

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { OpenAPIHono } from "@hono/zod-openapi";
import * as schema from "@synap/database/schema";
import {
  runWithActingAgent,
  runWithDelegatedTurnAgent,
} from "@synap/database";
import { registerFocusSessionsRoutes } from "./focus-sessions.js";
import type { HubHono, HubVariables } from "./_shared.js";

const USER = "11111111-1111-4111-8111-111111111111";
/** The persona the pod signed the IS turn for (`act.sub`): an agent of USER's. */
const PERSONA = "22222222-2222-4222-8222-222222222222";
/** The agent the start hands the session to: the gate proposes it. */
const WORKER = "33333333-3333-4333-8333-333333333333";
/** An agent the gate refuses. */
const REFUSED = "44444444-4444-4444-8444-444444444444";
/** Another agent of USER's, NOT the one the turn was signed for. */
const SIBLING = "55555555-5555-4555-8555-555555555555";
/** The stored IS key's own agent user (legacy delegated-operator path). */
const IS_KEY_OWNER = "66666666-6666-4666-8666-666666666666";

const PROPOSAL_ID = "77777777-7777-4777-8777-777777777777";
const REVIEWER = { slug: "reviewer", label: "Reviewer" };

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

type As = "is" | "is-turn" | "is-legacy";

function app(as: As): HubHono {
  const a: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  a.use("/*", async (c, next) => {
    c.set("userId", USER);
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    c.set("keyType", "is_internal");
    if (as === "is-turn")
      return runWithDelegatedTurnAgent(
        { operatorUserId: USER, agentUserId: PERSONA },
        () => next()
      );
    if (as === "is-legacy") {
      c.set("agentUserId", IS_KEY_OWNER);
      return runWithActingAgent(IS_KEY_OWNER, () => next());
    }
    await next();
  });
  registerFocusSessionsRoutes(a);
  return a;
}

const start = (as: As, goal: string, extra: Record<string, unknown>) =>
  app(as).request("/focus-sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      userId: USER,
      projectId: randomUUID(),
      goal,
      forceCreate: true,
      // The stored IS key's own agent makes it an agent's start (F11).
      criteria: [
        {
          key: "reviewed",
          statement: "The change is reviewed",
          check: { kind: "evidence", evidenceKey: "review" },
        },
      ],
      ...extra,
    }),
  });

const rowsFor = async (goal: string) =>
  (
    await h.client!.query<{ agent_ids: string[] | null }>(
      `select agent_ids from focus_sessions where goal = $1`,
      [goal]
    )
  ).rows;

const handOffGates = () =>
  permSpy.mock.calls
    .map((c) => c[0])
    .filter((a) => a.action === "assign_agent");

beforeAll(async () => {
  for (const t of Object.values(schema)) {
    if (is(t, PgTable)) await h.client!.exec(ddlFor(t));
  }
  await h.client!.query(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'Antoine', 'human')`,
    [USER]
  );
  for (const [id, name] of [
    [PERSONA, "Persona"],
    [WORKER, "Worker"],
    [REFUSED, "Refused"],
    [SIBLING, "Sibling"],
    [IS_KEY_OWNER, "Intelligence"],
  ] as const) {
    await h.client!.query(
      `insert into users (id, email, name, user_type, created_by_user_id) values ($1, $2, $3, 'agent', $4)`,
      [id, `${name.toLowerCase()}@x.test`, name, USER]
    );
    await h.client!.query(
      `insert into api_keys (id, user_id, key_type, linked_user_id, is_active) values ($1, $2, 'hub_inbound', $3, true)`,
      [randomUUID(), id, USER]
    );
  }
  await h.client!.query(
    `insert into personalities (id, slug, name, instructions, skills, scope, owner_user_id, origin)
     values ($1, 'reviewer', 'Reviewer', 'Review it', ARRAY['code-review'], 'pod', null, 'system')`,
    [randomUUID()]
  );
}, 120_000);

beforeEach(() => {
  permSpy.mockReset();
  // The hand-off door: WORKER is proposed, REFUSED is denied; every other
  // door applies.
  permSpy.mockImplementation(async (args: PermArgs) => {
    if (args.action !== "assign_agent" || !args.agentUserId)
      return { granted: true };
    if (args.data?.addAgentId === REFUSED)
      return { granted: false, denied: true, reason: "Not their work." };
    return {
      granted: false,
      proposalId: PROPOSAL_ID,
      proposalType: "assign_agent",
      summary: "Hand session to Worker",
      reviewPath: "/open/x",
      reviewUrl: "https://pod.test/open/x",
    };
  });
});

describe("Hub POST /focus-sessions: the IS's hand-offs, through the real gate", () => {
  it("a pod-signed turn's start hands as its persona: proposed and denied are said back, the role reaches the gate, neither agent is on the row", async () => {
    const goal = `Signed turn hands it ${randomUUID()}`;
    const res = await start("is-turn", goal, {
      agentUserId: PERSONA,
      agentIds: [WORKER, REFUSED],
      role: "reviewer",
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.handOffs).toEqual([
      expect.objectContaining({
        status: "proposed",
        agentId: WORKER,
        proposalId: PROPOSAL_ID,
        reviewUrl: "https://pod.test/open/x",
      }),
      { status: "denied", agentId: REFUSED, reason: "Not their work." },
    ]);
    const gates = handOffGates();
    expect(gates.map((g) => g.agentUserId)).toEqual([PERSONA, PERSONA]);
    expect(gates[0]!.data).toMatchObject({
      addAgentId: WORKER,
      handedRole: REVIEWER,
    });
    const [row] = await rowsFor(goal);
    expect(row!.agent_ids ?? []).not.toContain(WORKER);
    expect(row!.agent_ids ?? []).not.toContain(REFUSED);
  });

  it("a pod-signed turn naming another agent of the same person is refused 403: no session, no hand-off asked", async () => {
    const goal = `Signed turn names a sibling ${randomUUID()}`;
    const res = await start("is-turn", goal, {
      agentUserId: SIBLING,
      agentIds: [WORKER],
    });
    expect(res.status).toBe(403);
    expect(await rowsFor(goal)).toEqual([]);
    expect(handOffGates()).toEqual([]);
  });

  it("the stored IS key (legacy): the hand-off is governed as its own agent, never the person's ungoverned add", async () => {
    const goal = `Legacy key hands it ${randomUUID()}`;
    const res = await start("is-legacy", goal, {
      agentUserId: PERSONA,
      agentIds: [WORKER],
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.handOffs).toEqual([
      expect.objectContaining({ status: "proposed", agentId: WORKER }),
    ]);
    expect(handOffGates().map((g) => g.agentUserId)).toEqual([IS_KEY_OWNER]);
    const [row] = await rowsFor(goal);
    expect(row!.agent_ids ?? []).not.toContain(WORKER);
  });

  it("control: the IS naming no agent and holding no signed turn is the person's start: the agent is on the row, no gate", async () => {
    const goal = `Person's start ${randomUUID()}`;
    const res = await start("is", goal, { agentIds: [WORKER] });
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json).not.toHaveProperty("handOffs");
    expect(handOffGates()).toEqual([]);
    const [row] = await rowsFor(goal);
    expect(row!.agent_ids).toContain(WORKER);
  });
});
