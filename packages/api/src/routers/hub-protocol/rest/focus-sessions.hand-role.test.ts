/**
 * THE ROLE travels with the hand-off (founder, 15 Dec 2026), on the Hub doors:
 *   - `POST /focus-sessions` takes `role` beside `agentIds` and hands it to
 *     `createFocusSession` (which checks it), never silently dropped;
 *   - `PATCH /focus-sessions/:id` takes `role` only with `addAgentId`: a role
 *     with no hand is refused 400, one nobody can wear is refused 400
 *     `UNKNOWN_ROLE` before any hand-off is asked, and an agent's hand-off
 *     carries it to the gate as `handedRole: {slug, label}`.
 * Driven through the real routes; the service seams are stubbed (the role
 * check itself is pinned in `services/focus-sessions/__tests__/hand-role.pglite.test.ts`).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { OpenAPIHono } from "@hono/zod-openapi";
import { db } from "@synap/database";
import type { HubHono, HubVariables } from "./_shared.js";

const USER_ID = "11111111-1111-4111-8111-000000000001";
const AGENT_ID = "22222222-2222-4222-8222-222222222222";
const WORKER_ID = "33333333-3333-4333-8333-333333333333";
const SESSION_ID = "44444444-4444-4444-8444-444444444444";

const h = vi.hoisted(() => ({
  created: [] as Array<Record<string, unknown>>,
  handOffs: [] as Array<Record<string, unknown>>,
}));

// A person's team role is not under test here. Pinned in role-interaction.pglite.test.ts.
vi.mock("../../../utils/role-interaction.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  assertRoleMayInteract: async () => undefined,
}));
vi.mock("../../../utils/permission-check.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));
vi.mock("../../../services/focus-sessions/hand-role.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resolveHandRole: async (_owner: string, role: string | null | undefined) =>
    role === "reviewer"
      ? { ok: true, role: { slug: "reviewer", label: "Reviewer" } }
      : {
          ok: false,
          code: "UNKNOWN_ROLE",
          message: `No personality "${role}" (UNKNOWN_ROLE)`,
        },
}));
vi.mock("../../../services/focus-sessions/agent-hand-off.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  gateAgentHandOff: async (p: Record<string, unknown>) => {
    h.handOffs.push(p);
    return {
      status: "proposed",
      agentId: p.agentId,
      proposalId: "55555555-5555-4555-8555-555555555555",
      proposalType: "assign_agent",
      summary: "Hand session",
      reviewPath: "/open/x",
      reviewUrl: "https://pod.test/open/x",
    };
  },
}));
vi.mock("../../../services/focus-sessions/create-session.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  createFocusSession: async (p: Record<string, unknown>) => {
    h.created.push(p);
    throw new Error("stop after the create call");
  },
}));

const { registerFocusSessionsRoutes } = await import("./focus-sessions.js");

function app(agentUserId: string | null): HubHono {
  const a: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  a.use("/*", async (c, next) => {
    c.set("userId", USER_ID);
    if (agentUserId) c.set("agentUserId", agentUserId);
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    await next();
  });
  registerFocusSessionsRoutes(a);
  return a;
}

const send = (
  method: "POST" | "PATCH",
  path: string,
  body: unknown,
  agentUserId: string | null = AGENT_ID
) =>
  app(agentUserId).request(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

describe("Hub POST /focus-sessions — role rides with agentIds", () => {
  beforeEach(() => {
    h.created = [];
  });

  it("hands `role` to createFocusSession with the agents", async () => {
    await send(
      "POST",
      "/focus-sessions",
      {
        userId: USER_ID,
        projectId: "project-1",
        goal: "Review the change",
        agentIds: [WORKER_ID],
        role: "reviewer",
      },
      null
    );
    expect(h.created).toHaveLength(1);
    expect(h.created[0]).toMatchObject({
      agentIds: [WORKER_ID],
      role: "reviewer",
    });
  });

  it("control: no role named, none handed on", async () => {
    await send(
      "POST",
      "/focus-sessions",
      {
        userId: USER_ID,
        projectId: "project-1",
        goal: "Review the change",
        agentIds: [WORKER_ID],
      },
      null
    );
    expect(h.created[0]).not.toHaveProperty("role");
  });
});

describe("Hub PATCH /focus-sessions/:id — role rides with addAgentId", () => {
  let findFirstSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    h.handOffs = [];
    findFirstSpy = vi
      .spyOn(db.query.focusSessions, "findFirst")
      .mockResolvedValue({
        id: SESSION_ID,
        userId: USER_ID,
        workspaceId: null,
        title: "Hand-off",
        goal: "g",
        status: "active",
        criteria: [],
        expectedOutputs: [],
        agentIds: [AGENT_ID],
        metadata: {},
      } as never);
  });
  afterEach(() => findFirstSpy.mockRestore());

  const patch = (body: unknown) =>
    send("PATCH", `/focus-sessions/${SESSION_ID}`, body);

  it("a role with no addAgentId is refused 400", async () => {
    const res = await patch({ role: "reviewer" });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(
      /HANDED agent/
    );
    expect(h.handOffs).toEqual([]);
  });

  it("a role nobody can wear is refused 400 UNKNOWN_ROLE before any hand-off is asked", async () => {
    const res = await patch({ addAgentId: WORKER_ID, role: "ghost-role" });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "UNKNOWN_ROLE" });
    expect(h.handOffs).toEqual([]);
  });

  it("an agent's hand-off carries the role to the gate as handedRole {slug, label}", async () => {
    const res = await patch({ addAgentId: WORKER_ID, role: "reviewer" });
    expect(await res.json()).toMatchObject({ status: "proposed" });
    expect(h.handOffs).toHaveLength(1);
    expect(h.handOffs[0]).toMatchObject({
      agentId: WORKER_ID,
      handedRole: { slug: "reviewer", label: "Reviewer" },
    });
  });
});
