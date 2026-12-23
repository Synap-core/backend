/**
 * POST /api/hub/commands/:id/run: an AI command run for an app, bounded like a
 * chat turn (founder, 22 Dec 2026: "Like a chat turn: runs at once").
 *
 * Driven through the REAL route (`registerCommandsRoutes`), the REAL grant
 * check of the chat turn (`chatStreamPermitted`), the REAL caller rule
 * (`turnCaller`) and turn context (`appTurnContext`), under the real
 * request-grant scope (`runWithGrant`), as `chat.turns.grant.test.ts` drives
 * `/chat/turns`. Mocked at the boundaries: `intelligence.runCommand` (it
 * records the context and input it is called with: the door must call THE
 * run door, never a copy), the Synap AI gate, the outside AI's limit and turn
 * count, and who the person's own Synap AI is. The fence's classification is
 * asked through its real functions (`hubRouteClass`, `restDoorAllowed`,
 * `restDoorRefusal`) and the write wrapper's (`unguardedHubRoute`).
 *
 * Rows rule out:
 *  - a person's run not reaching `intelligence.runCommand`, or reaching it
 *    with another space, command or arguments, or without `appTurn` (the AI
 *    must read under the person's Synap AI ceiling);
 *  - a key with `chat.stream` in the space refused; a key with it only in
 *    ANOTHER space let through (403 naming `chat.stream`, nothing gated or
 *    run);
 *  - bad input reaching the run (400);
 *  - an outside AI running without its bounds (its grant on the turn, its
 *    cap), and the AI service's or Synap AI's own key running one;
 *  - a run before Synap AI is connected;
 *  - the route missing from the fence (a read-class POST admitted on
 *    `chat.stream`) or left unguarded by the write wrapper.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { TRPCError } from "@trpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  return {
    calls: [] as Array<{
      ctx: Record<string, unknown>;
      input: Record<string, unknown>;
    }>,
    runError: null as Error | null,
    gate: vi.fn(async () => ({ open: true }) as Record<string, unknown>),
    recentTurns: vi.fn(async () => 0),
  };
});

vi.mock("@synap/database", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getDb: async () => ({}),
}));
vi.mock("../../intelligence.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  intelligenceRouter: {
    createCaller: (ctx: Record<string, unknown>) => ({
      runCommand: async (input: Record<string, unknown>) => {
        h.calls.push({ ctx, input });
        if (h.runError) throw h.runError;
        return { runId: RUN, threadId: THREAD };
      },
    }),
  },
}));
vi.mock("../../../services/synap-ai-ceiling.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  synapAiGate: (...a: unknown[]) =>
    (h.gate as (...x: unknown[]) => unknown)(...a),
}));
vi.mock("../../../services/chat-turns/outside-agent-turn.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  countRecentOutsideAgentTurns: (...a: unknown[]) =>
    (h.recentTurns as (...x: unknown[]) => unknown)(...a),
  readOutsideAgentLimit: async () => ({
    source: "grant",
    permissions: ["*"],
  }),
}));
vi.mock("../../../services/agent-dispatch/binding-call.js", () => ({
  agentDisplayName: async () => "Claude Code",
  fenceUntrustedData: (text: string) => text,
}));
vi.mock("../../../services/messaging/turn-principal.js", () => ({
  // The person's own Synap AI.
  resolveTurnAgentUserId: async () => SYNAP_AI,
}));

const USER = "11111111-1111-4111-8111-111111111111";
const WS_A = "22222222-2222-4222-8222-222222222222";
const WS_B = "33333333-3333-4333-8333-333333333333";
const COMMAND = "44444444-4444-4444-8444-444444444444";
const RUN = "55555555-5555-4555-8555-555555555555";
const THREAD = "66666666-6666-4666-8666-666666666666";
const AGENT = "77777777-7777-4777-8777-777777777777";
const SYNAP_AI = "99999999-9999-4999-8999-999999999999";

import { runWithGrant, type KeyGrant } from "@synap/database";
import {
  hubRouteClass,
  restDoorAllowed,
  restDoorRefusal,
} from "../../../access/grant-door-fence.js";
import {
  GUARDED_FENCE_READ_ROUTES,
  unguardedHubRoute,
} from "../_middleware/guarded-write.js";
import type { HubHono, HubVariables } from "./_shared.js";
import { registerCommandsRoutes } from "./commands.js";

function app(opts: { agentUserId?: string; keyType?: string } = {}): HubHono {
  const a: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  a.use("*", async (c, next) => {
    c.set("scopes", ["hub-protocol.write", "hub-protocol.read"]);
    c.set("userId", USER);
    if (opts.agentUserId) c.set("agentUserId", opts.agentUserId);
    if (opts.keyType) c.set("keyType", opts.keyType);
    await next();
  });
  registerCommandsRoutes(a);
  return a;
}

const grantWith = (
  permissions: string[],
  workspaceIds: string[] | null
): KeyGrant => ({
  scopes: [{ permissions, workspaceIds, projectIds: null, entityIds: null }],
  clientId: "app-1",
});

function run(
  body: unknown,
  opts: {
    grant?: KeyGrant;
    app?: HubHono;
    id?: string;
  } = {}
): Promise<Response> {
  const send = () =>
    Promise.resolve(
      (opts.app ?? app()).request(
        `https://pod.test/commands/${opts.id ?? COMMAND}/run`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: typeof body === "string" ? body : JSON.stringify(body),
        }
      )
    );
  return opts.grant ? runWithGrant(opts.grant, send) : send();
}

const okBody = (extra: Record<string, unknown> = {}) => ({
  workspaceId: WS_A,
  argumentValues: { topic: "launch" },
  ...extra,
});

beforeEach(() => {
  h.calls.length = 0;
  h.runError = null;
  h.gate.mockReset().mockResolvedValue({ open: true });
  h.recentTurns.mockReset().mockResolvedValue(0);
});

describe("POST /api/hub/commands/:id/run: an AI command, run like a chat turn", () => {
  it("a person runs it: THE run door, in the space, with appTurn set by the door", async () => {
    const res = await run(okBody({ appTurn: false }));
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toEqual({
      status: "started",
      runId: RUN,
      threadId: THREAD,
    });
    expect(h.calls).toHaveLength(1);
    const { ctx, input } = h.calls[0]!;
    expect(ctx).toMatchObject({
      userId: USER,
      authenticated: true,
      workspaceId: WS_A,
      appTurn: true,
    });
    expect(ctx.outsideAgentTurn).toBeUndefined();
    expect(input).toEqual({
      commandId: COMMAND,
      argumentValues: { topic: "launch" },
    });
    expect(h.gate).toHaveBeenCalledTimes(1);
  });

  it("a key with chat.stream in that space runs it", async () => {
    const res = await run(okBody(), {
      grant: grantWith(["chat.stream"], [WS_A]),
    });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]!.ctx).toMatchObject({ workspaceId: WS_A, appTurn: true });
  });

  it("a key without chat.stream there (only in another space): 403 naming it, nothing gated or run", async () => {
    for (const grant of [
      grantWith(["chat.stream"], [WS_B]),
      grantWith(["entity.read"], [WS_A]),
    ]) {
      const res = await run(okBody(), { grant });
      expect(res.status).toBe(403);
      const body = (await res.json()) as { missing?: string[] };
      expect(body.missing).toEqual(["chat.stream"]);
    }
    expect(h.gate).not.toHaveBeenCalled();
    expect(h.calls).toEqual([]);
  });

  it("bad input is a 400, nothing run", async () => {
    for (const [body, id] of [
      [{ argumentValues: {} }, COMMAND], // no space
      [{ workspaceId: "not-a-uuid" }, COMMAND],
      [{ workspaceId: WS_A, argumentValues: { n: 3 } }, COMMAND],
      [{ workspaceId: WS_A, selectionContext: { type: "nope" } }, COMMAND],
      ["{not json", COMMAND],
      [okBody(), "not-a-uuid"],
    ] as const) {
      const res = await run(body, { id });
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect(h.calls).toEqual([]);
  });

  it("the run door's own refusal keeps its status (a command the person cannot see: 404)", async () => {
    h.runError = new TRPCError({
      code: "NOT_FOUND",
      message: "Command not found",
    });
    const res = await run(okBody());
    expect(res.status).toBe(404);
  });

  it("Synap AI not connected: the gate's refusal, before any run", async () => {
    h.gate.mockResolvedValue({
      open: false,
      status: 409,
      body: { error: "Connect Synap AI first" },
    });
    const res = await run(okBody());
    expect(res.status).toBe(409);
    expect(h.calls).toEqual([]);
  });
});

describe("an outside AI's key runs it with a chat turn's bounds", () => {
  it("the context carries the agent and its grant beside appTurn", async () => {
    const grant = grantWith(["chat.stream"], [WS_A]);
    const res = await run(okBody(), {
      grant,
      app: app({ agentUserId: AGENT }),
    });
    expect(res.status, await res.clone().text()).toBe(200);
    const ctx = h.calls[0]!.ctx as {
      appTurn?: boolean;
      outsideAgentTurn?: { agentUserId: string; callerGrant: unknown };
    };
    expect(ctx.appTurn).toBe(true);
    expect(ctx.outsideAgentTurn?.agentUserId).toBe(AGENT);
    expect(ctx.outsideAgentTurn?.callerGrant).toBeTruthy();
  });

  it("past its turn cap: 429, nothing run", async () => {
    h.recentTurns.mockResolvedValue(3);
    const res = await run(okBody(), {
      grant: grantWith(["chat.stream"], [WS_A]),
      app: app({ agentUserId: AGENT }),
    });
    expect(res.status).toBe(429);
    expect(h.calls).toEqual([]);
  });

  it("the AI service's own key and Synap AI's own key never run one: 403", async () => {
    for (const a of [
      app({ keyType: "is_internal" }),
      app({ agentUserId: SYNAP_AI }),
    ]) {
      const res = await run(okBody(), { app: a });
      expect(res.status).toBe(403);
    }
    expect(h.calls).toEqual([]);
  });
});

describe("the route's classification", () => {
  const path = `/commands/${COMMAND}/run`;

  it("the fence classes it a read-class POST admitted on chat.stream (the chat turn's gate)", () => {
    expect(hubRouteClass("POST", path)).toBe("read");
    // Admitted on chat.stream anywhere: the route then judges the space.
    expect(
      restDoorAllowed("POST", path, grantWith(["chat.stream"], [WS_B]))
    ).toBe(true);
    const without = grantWith(["entity.read"], [WS_A]);
    expect(restDoorAllowed("POST", path, without)).toBe(false);
    expect(restDoorRefusal("POST", path, without).missing).toEqual([
      "chat.stream",
    ]);
  });

  it("the write wrapper guards it (a timed-out retry never runs it twice)", () => {
    expect(GUARDED_FENCE_READ_ROUTES).toContain("POST /commands/:id/run");
    expect(unguardedHubRoute("POST", "/commands/:id/run")).toBeNull();
  });
});
