/**
 * THE RUN FENCE at the MCP door (0510, plan d8d386c6 item 1): a worker's run
 * that was replaced is refused every WRITE tool with words that tell it to
 * stop, its wait answers `{superseded: true}`, its reads run; and the worker's
 * poll reply names its replaced runs (`X-Synap-Fenced`).
 *
 * The fence READ is stubbed (its rules are proved on PGlite in
 * `services/focus-sessions/__tests__/run-fence.pglite.test.ts`); what is
 * real here is the door: the tools/call handler and the HTTP handler.
 *
 * Rules out: a replaced run's write reaching the tool (the door not asking,
 * or asking only for gated tools); a read refused; the wait left to hold for
 * 90 s; the poll's live runs not handed to the fence read, or its answer not
 * put on the reply.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  /** The fence the stubbed read answers; null = the run holds its session. */
  fence: null as null | {
    at: string;
    by: string;
    kind: "run" | "handoff" | "closed" | "stop" | "takeover" | "reassign";
    epoch: number | null;
    computer: string | null;
  },
  /** The processes the stubbed poll read says were replaced, and why. */
  fenced: [] as Array<{ process: string; cause?: string }>,
}));

// A person's team role (interaction acts) is not under test here: nobody's
// role says anything. Pinned in role-interaction.pglite.test.ts.
vi.mock("../../../utils/role-interaction.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertRoleMayInteract: async () => undefined,
  assertRoleMayPostToChannel: async () => undefined,
  assertRoleMayAnswerSession: async () => undefined,
}));
// Team roles (0597) are not under test here (the fixture has no seats): a
// request enters the key's grant only. Pinned elsewhere:
// person-grant-reads.pglite.test.ts, person-grant-read-coverage tripwire.
vi.mock("../../../access/person-grant.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../access/person-grant.js")>()),
  runWithPersonGrantOf: (_person: unknown, fn: () => unknown) => fn(),
}));
vi.mock(
  "../../../services/focus-sessions/run-fence.js",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../services/focus-sessions/run-fence.js")
      >();
    return {
      ...actual,
      readRequestRunFence: vi.fn(async () => h.fence),
      fencedProcessesAmong: vi.fn(async (running?: readonly string[]) =>
        h.fenced.filter((f) => (running ?? []).includes(f.process))
      ),
    };
  }
);
vi.mock("../../../services/api-keys.js", () => ({
  apiKeyService: {
    validateApiKey: vi.fn(async () => ({
      id: "key-1",
      userId: "user-1",
      scope: ["mcp.read", "mcp.write"],
      keyType: "hub_inbound",
      workspaceId: null,
      linkedUserId: "user-1",
    })),
  },
}));
vi.mock("../../../access/key-identity.js", () => ({
  resolveKeyIdentity: vi.fn(async () => ({
    effectiveUserId: "user-1",
    agentUserId: "agent-1",
    isAgent: true,
    grant: null,
  })),
}));
vi.mock("../../../access/guest-containment.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isGuestPrincipal: vi.fn(async () => false),
}));
vi.mock("../../../access/pod-access.js", () => ({
  reportNoPodAccess: vi.fn(async () => undefined),
}));
vi.mock("../tool-access.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../tool-access.js")>()),
  loadKeyToolAccess: vi.fn(async () => ({ profile: "full" })),
}));
vi.mock("../tools/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../tools/index.js")>();
  return {
    ...actual,
    tools: {
      ...actual.tools,
      execute: vi.fn(async () => ({
        content: [{ type: "text", text: '{"executed":true}' }],
      })),
    },
  };
});
vi.mock("../resources/index.js", () => ({
  resources: {
    list: vi.fn(async () => []),
    read: vi.fn(async () => ({ contents: [] })),
  },
}));
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: {},
}));

import { mcpHttpApp } from "../http-handler.js";
import { createMCPServer } from "../index.js";
import { tools } from "../tools/index.js";
import { fencedProcessesAmong } from "../../../services/focus-sessions/run-fence.js";
import { NO_UI_RENDERER } from "../ui-tools.js";

const execute = vi.mocked(tools.execute);

beforeEach(() => {
  execute.mockClear();
  vi.mocked(fencedProcessesAmong).mockClear();
  h.fence = null;
  h.fenced = [];
});

type Handler = (req: unknown, extra: unknown) => Promise<unknown>;
type ToolReply = { isError?: boolean; content: Array<{ text: string }> };

function callTool(name: string, args: Record<string, unknown> = {}) {
  const server = createMCPServer(
    undefined,
    "user-1",
    undefined,
    undefined,
    "agent-1",
    ["mcp.read", "mcp.write"],
    "hub_inbound",
    null,
    undefined,
    "full",
    NO_UI_RENDERER,
    { keyType: "hub_inbound", linkedUserId: "user-1", isAgent: true }
  ) as unknown as { _requestHandlers: Map<string, Handler> };
  const call = server._requestHandlers.get("tools/call");
  if (!call) throw new Error("SDK no longer exposes _requestHandlers");
  return call(
    { method: "tools/call", params: { name, arguments: args } },
    { signal: new AbortController().signal, sendNotification: vi.fn() }
  ) as Promise<ToolReply>;
}

const REPLACED = {
  at: "2026-12-11T14:02:00.000Z",
  by: "devbox:77:1765400000000",
  kind: "run" as const,
  epoch: 2,
  computer: "devbox",
};

describe("MCP tools/call door: the run fence", () => {
  it("a replaced run's WRITE tool is refused with words that tell it to stop; the tool never runs", async () => {
    h.fence = REPLACED;
    const reply = await callTool("synap_post_message", {
      channelId: "00000000-0000-4000-8000-000000000001",
      content: "done",
    });
    expect(reply.isError).toBe(true);
    expect(reply.content[0]!.text).toBe(
      "This run was replaced (run 2 took over on devbox at 2026-12-11T14:02:00.000Z). Stop now: do not retry, do not post, do not push. End."
    );
    expect(execute).not.toHaveBeenCalled();
  });

  it("a gate-less write (the session update) is refused the same way", async () => {
    h.fence = { ...REPLACED, kind: "closed", by: "closed" };
    const reply = await callTool("synap_update_session", {
      sessionId: "00000000-0000-4000-8000-000000000002",
      completeOutput: "fix-pr",
    });
    expect(reply.isError).toBe(true);
    expect(reply.content[0]!.text).toMatch(/the session was closed at/);
    expect(execute).not.toHaveBeenCalled();
  });

  it("its wait answers superseded at once, never an error, never a held wait", async () => {
    h.fence = { ...REPLACED, kind: "handoff", by: "handoff" };
    const reply = await callTool("synap_wait_for_answer", {
      sessionId: "00000000-0000-4000-8000-000000000002",
    });
    expect(reply.isError).toBeUndefined();
    expect(JSON.parse(reply.content[0]!.text)).toMatchObject({
      superseded: true,
      code: "RUN_SUPERSEDED",
      by: "handoff",
      epoch: 2,
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it("its reads run", async () => {
    h.fence = REPLACED;
    await callTool("synap_ask", { query: "q" });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("CONTROL: a run that holds its session writes", async () => {
    await callTool("synap_post_message", {
      channelId: "00000000-0000-4000-8000-000000000001",
      content: "done",
    });
    expect(execute).toHaveBeenCalledTimes(1);
  });
});

describe("MCP HTTP door: the poll reply names the replaced runs", () => {
  const LIVE = "mac-a:1:1765400000000";
  const GONE = "mac-a:2:1765400000001";
  const poll = () =>
    mcpHttpApp.request("/", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: "Bearer synap_test_key",
        "mcp-protocol-version": "2025-06-18",
        "x-synap-running": `${LIVE},${GONE}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "synap_orient", arguments: {} },
      }),
    });

  it("X-Synap-Fenced names the replaced ones among the runs the poll names", async () => {
    h.fenced = [{ process: GONE, cause: "run" }];
    const res = await poll();
    expect(res.status).toBe(200);
    expect(res.headers.get("x-synap-fenced")).toBe(GONE);
    expect(vi.mocked(fencedProcessesAmong)).toHaveBeenCalledWith([LIVE, GONE]);
  });

  it("X-Synap-Fence-Cause says why, in the same order, beside an unchanged X-Synap-Fenced", async () => {
    h.fenced = [
      { process: GONE, cause: "stop" },
      { process: LIVE, cause: "reassign" },
    ];
    const res = await poll();
    expect(res.headers.get("x-synap-fenced")).toBe(`${GONE},${LIVE}`);
    expect(res.headers.get("x-synap-fence-cause")).toBe("stop,reassign");
  });

  it("a cause that was never recorded is an empty item, the order kept: never a guess", async () => {
    h.fenced = [{ process: GONE }, { process: LIVE, cause: "stop" }];
    const res = await poll();
    expect(res.headers.get("x-synap-fenced")).toBe(`${GONE},${LIVE}`);
    expect(res.headers.get("x-synap-fence-cause")).toBe(",stop");
  });

  it("no header when none was replaced", async () => {
    const res = await poll();
    expect(res.status).toBe(200);
    expect(res.headers.get("x-synap-fenced")).toBeNull();
    expect(res.headers.get("x-synap-fence-cause")).toBeNull();
  });
});
