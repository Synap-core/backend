/**
 * A run-time connection pick reaches a CODE skill's provider calls.
 *
 * ── THE BUG (finding 2bec0cd5, 18 Dec 2026) ─────────────────────────────────
 * A connection sync reads every declared verb pinned to its connection
 * (`readVerbPage`: `connectionSelector: { connectionId }`). The Gmail thread
 * sync's detail read, `gmail_get_thread`, is a code skill (it decodes MIME
 * bodies), and `runResolvedSkill` refused any code skill that carried a
 * selector ("runs as a code skill and does not support run-time connection
 * selection"), because `runSkill` took no selector. Every email.thread sync
 * run failed; no email ever landed as a record.
 *
 * ── THE FIX ─────────────────────────────────────────────────────────────────
 * The sandbox's `callProvider` bridge hands the run's selector to
 * `triggerProviderAction`, the same door a declarative verb's read goes
 * through, which resolves it per call: the selected connection when it is
 * the called tool's capability's, the person's own and live, else a refusal
 * (that resolution is tested on real tables in
 * `connectors/external-dispatch.ways-to-connect.pglite.test.ts`). Where no
 * sandbox bridge runs (a box script, the IS rollback) `runSkill` refuses the
 * pick: never the capability's default account in its place.
 *
 * ── WHAT RUNS FOR REAL ──────────────────────────────────────────────────────
 * `runResolvedSkill` → `runSkill` → `runSkillInSandbox` → the real bridges.
 * Stubbed: the runner (a recorder that calls `callProvider` as
 * `gmail_get_thread` does), the dispatcher (records what it was asked), the
 * db rows, the IS and the box queue.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  return {
    skillRow: null as Record<string, unknown> | null,
    /** `skills.execution_mode` as `runSkill` reads it. */
    modeRows: [] as Array<{ executionMode: string | null }>,
    trigger: vi.fn(),
    runner: { kind: "process" as const, run: vi.fn() },
    viaIS: vi.fn(),
    enqueueBox: vi.fn(),
  };
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  const select = () => {
    const chain = {
      from: () => chain,
      where: () => chain,
      innerJoin: () => chain,
      leftJoin: () => chain,
      orderBy: () => chain,
      limit: async () => h.modeRows,
      then: (r: (v: unknown) => unknown) => r(h.modeRows),
    };
    return chain;
  };
  const update = () => {
    const c = { set: () => c, where: async () => undefined };
    return c;
  };
  return {
    ...actual,
    getDb: async () => ({ select, update }),
    db: {
      select,
      update,
      query: { skills: { findFirst: async () => h.skillRow } },
    },
  };
});
vi.mock("../../connectors/external-dispatch.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  triggerProviderAction: (...a: unknown[]) => h.trigger(...a),
}));
vi.mock("../skills/runner/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getSkillRunner: () => h.runner,
}));
vi.mock("../skills/execute-skill-via-is.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  executeSkillViaIS: (...a: unknown[]) => h.viaIS(...a),
}));
vi.mock("../box-runs/box-runs.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  enqueueBoxRun: (...a: unknown[]) => h.enqueueBox(...a),
}));
vi.mock("../../routers/hub-protocol/utils.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createHubProtocolCallerContext: async () => ({}),
}));
vi.mock("../../routers/hub-protocol/index.js", () => ({
  hubProtocolRouter: { createCaller: () => ({}) },
}));
vi.mock("./send-recipient-consent.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  refuseFlaggedCapabilityRecipient: async () => null,
}));
vi.mock("./file-parameters.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requiredToolIdsOf: async () => ["tool-google"],
  resolvePodFilesAtRun: async (
    _skill: unknown,
    parameters: Record<string, unknown> | undefined
  ) => ({ ok: true, parameters }),
}));

const { runResolvedSkill } = await import("./execute-capability.js");

const OWNER = "owner-1";
/** The person's own second Google account: the sync's connection. */
const MY_CONNECTION = "5ec2e7a1-0000-4000-8000-000000000001";
const GMAIL_HOST = "https://gmail.googleapis.com";
const THREAD_PATH = "/gmail/v1/users/me/threads/t-1?format=full";

const SKILL = {
  id: "skill-gmail-get-thread",
  name: "gmail_get_thread",
  kind: "code",
  providerSpec: null,
  parameters: null,
  executionMode: null,
};
/** What `readVerbPage` hands the runner for a thread's detail read. */
const syncCtx = {
  userId: OWNER,
  workspaceId: null,
  connectionSelector: { connectionId: MY_CONNECTION },
};

let prevRuntime: string | undefined;
beforeEach(() => {
  prevRuntime = process.env.SKILL_RUNTIME;
  delete process.env.SKILL_RUNTIME;
  h.skillRow = {
    id: SKILL.id,
    name: SKILL.name,
    kind: "code",
    status: "active",
    approved: true,
    code: "/* gmail_get_thread */",
    timeoutSeconds: 10,
    metadata: { allowedHosts: ["gmail.googleapis.com"] },
    parameters: null,
  };
  h.modeRows = [{ executionMode: null }];
  // The recorder runner calls the bridge exactly as gmail_get_thread's code
  // does, and returns what the skill would build from the answer.
  h.runner.run.mockReset().mockImplementation(async (_job, bridges) => {
    const res = (await bridges.callProvider(
      "google",
      "GET",
      THREAD_PATH,
      undefined,
      { baseUrlOverride: GMAIL_HOST }
    )) as { status: number; body: { id: string; messages: unknown[] } };
    return { id: res.body.id, messageCount: res.body.messages.length };
  });
  h.trigger.mockReset().mockResolvedValue({
    success: true,
    status: 200,
    headers: {},
    body: { id: "t-1", messages: [{ id: "m-1" }, { id: "m-2" }] },
  });
  h.viaIS.mockReset();
  h.enqueueBox.mockReset();
});
afterEach(() => {
  if (prevRuntime === undefined) delete process.env.SKILL_RUNTIME;
  else process.env.SKILL_RUNTIME = prevRuntime;
});

describe("a connection sync's code-skill read runs on the selected connection", () => {
  it("the thread-detail read with the person's selected connection reaches the skill, and its provider call carries the pick", async () => {
    const out = await runResolvedSkill(SKILL as never, { id: "t-1" }, syncCtx);
    expect(out.kind, JSON.stringify(out)).toBe("run");
    expect((out as { result: unknown }).result).toEqual({
      id: "t-1",
      messageCount: 2,
    });
    expect(h.trigger).toHaveBeenCalledOnce();
    expect(h.trigger.mock.calls[0]![0]).toMatchObject({
      userId: OWNER,
      provider: "google",
      method: "GET",
      path: THREAD_PATH,
      baseUrlOverride: GMAIL_HOST,
      connectionSelector: { connectionId: MY_CONNECTION },
    });
  });

  it("a pick the dispatcher refuses (another member's or another tool's connection) fails the run: nothing is read from a default account", async () => {
    h.trigger.mockResolvedValueOnce({
      success: false,
      status: 400,
      errorCode: "bad_request",
      error: `Connection "${MY_CONNECTION}" is not a valid connection for "google".`,
    });
    const out = await runResolvedSkill(SKILL as never, { id: "t-1" }, syncCtx);
    expect(out.kind).toBe("error");
    expect((out as { message: string }).message).toContain(
      "is not a valid connection"
    );
    // ONE call, the selected one; never a second try without the pick.
    expect(h.trigger).toHaveBeenCalledOnce();
    expect(h.trigger.mock.calls[0]![0].connectionSelector).toEqual({
      connectionId: MY_CONNECTION,
    });
  });

  it("with no pick the call carries none (the capability's default, as before)", async () => {
    const out = await runResolvedSkill(
      SKILL as never,
      { id: "t-1" },
      { userId: OWNER, workspaceId: null }
    );
    expect(out.kind).toBe("run");
    expect(h.trigger.mock.calls[0]![0]).not.toHaveProperty(
      "connectionSelector"
    );
  });
});

describe("where no sandbox bridge runs, a pick is refused, never dropped", () => {
  it("the IS rollback: refused, the IS is never called", async () => {
    process.env.SKILL_RUNTIME = "is";
    const out = await runResolvedSkill(SKILL as never, { id: "t-1" }, syncCtx);
    expect(out.kind).toBe("error");
    expect((out as { message: string }).message).toMatch(
      /picks a connection, which the Intelligence Service runtime cannot use\. Nothing ran/
    );
    expect(h.viaIS).not.toHaveBeenCalled();
    expect(h.trigger).not.toHaveBeenCalled();
  });

  it("a box script: refused, nothing queued", async () => {
    h.modeRows = [{ executionMode: "box" }];
    const out = await runResolvedSkill(SKILL as never, { id: "t-1" }, syncCtx);
    expect(out.kind).toBe("error");
    expect((out as { message: string }).message).toMatch(
      /picks a connection, which a box script cannot use\. Nothing ran/
    );
    expect(h.enqueueBox).not.toHaveBeenCalled();
  });
});
