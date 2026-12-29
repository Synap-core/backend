import { describe, it, expect, beforeEach, vi } from "vitest";
import { databaseMock } from "@synap/database/testing";

/**
 * OUTBOUND SENDS OF AN AUTOMATION THAT ASKS FIRST (founder, 27 Dec 2026,
 * session dacc0961): a person's own automation stamped `forceProposeWrites`
 * makes no write without its owner's yes. A `webhook` POST, a `fetch` that
 * writes and a `channel_message` post have no proposal to file, so under the
 * stamp the step REFUSES and nothing leaves; unstamped, the same person's run
 * sends exactly as before (the discriminating rows: the run is a person's own
 * into a POD channel, so no other guard holds it). A `fetch` GET is a read and
 * still runs.
 *
 * Drives the real step executors; only the network, the channel insert and
 * the DB edges are stubbed (the harness of `output-agent-outward-guard`).
 */

const { resolveDecisionMock, safePublicFetchMock, insertChannelMessageMock } =
  vi.hoisted(() => ({
    // No governed agent and no producer in these runs: never an agent.
    resolveDecisionMock: vi.fn(async () => ({
      decision: "not-agent" as const,
    })),
    safePublicFetchMock: vi.fn(async () => new Response("ok", { status: 200 })),
    insertChannelMessageMock: vi.fn(async () => ({ messageId: "msg-1" })),
  }));

vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    db: {
      select: vi.fn(),
      update: vi.fn(),
      insert: vi.fn(),
      query: {
        channels: {
          // A pod (internal) channel in the run's space.
          findFirst: vi.fn(async () => ({ id: "c-1", channelType: "group" })),
        },
      },
    },
    eq: vi.fn(),
    and: vi.fn(),
    or: vi.fn(),
    isNull: vi.fn(),
    insertChannelMessage: insertChannelMessageMock,
    verifyPermission: vi.fn(),
  })
);
vi.mock("@synap/database/agent-governance", () => ({
  resolveAgentGovernanceDecision: resolveDecisionMock,
}));
vi.mock("@synap/events", () => ({}));
vi.mock("@synap/shared-utils", () => ({
  validateExternalUrl: vi.fn(() => ({ valid: true })),
  safePublicFetch: safePublicFetchMock,
}));
vi.mock("../../../utils/authored-vault-refs.js", () => ({
  resolveAuthoredVaultRefs: vi.fn(
    async (_a: unknown, resolved: unknown) => resolved
  ),
}));
vi.mock("../../template-resolve.js", () => ({
  deepResolveTemplates: vi.fn((c: unknown) => c),
  resolveTemplate: vi.fn((s: string) => s),
}));
vi.mock("../../capability-dispatch.js", () => ({
  dispatchOutputVerb: vi.fn(async () => ({ status: "ok" })),
}));
vi.mock("../../automation-executor-logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { executeOutputStep } from "../output.js";
import { executeFetchStep } from "../fetch.js";
import type {
  StepContext,
  RunChainContext,
} from "../../automation-executor-types.js";

const context = () =>
  ({
    trigger: { payload: {} },
    steps: {},
    automation: { id: "auto-1", state: {} },
  }) as unknown as StepContext;

const runCtx = (asksFirstWrites: boolean) =>
  ({
    automationId: "auto-1",
    automationRunId: "run-1",
    actorAgentUserId: null,
    ...(asksFirstWrites ? { asksFirstWrites: true } : {}),
  }) as unknown as RunChainContext;

const step = (
  outputType: string,
  config: Record<string, unknown>,
  asksFirst: boolean
) =>
  executeOutputStep(
    { outputType, config },
    context(),
    "ws-1",
    runCtx(asksFirst),
    "human-owner",
    "human-owner",
    { nodeId: "n-1", stepRunId: "sr-1" },
    null,
    null
  );

const webhook = (asksFirst: boolean) =>
  step("webhook", { url: "https://example.com/hook" }, asksFirst);
const post = (asksFirst: boolean) =>
  step("channel_message", { content: "hello", channelId: "c-1" }, asksFirst);
const fetchStep = (method: string, asksFirst: boolean) =>
  executeFetchStep(
    { method, url: "https://example.com/api", headers: {}, body: "{}" },
    context(),
    "human-owner",
    {
      workspaceId: "ws-1",
      producerAgentUserId: null,
      governedAgentUserId: null,
      asksFirstWrites: asksFirst,
    }
  );

beforeEach(() => {
  safePublicFetchMock.mockClear();
  insertChannelMessageMock.mockClear();
});

describe("an automation that asks first never sends outward on its own", () => {
  it("webhook: refused, nothing sent", async () => {
    await expect(webhook(true)).rejects.toThrow(
      /webhook not sent: this automation asks you before it writes/
    );
    expect(safePublicFetchMock).not.toHaveBeenCalled();
  });

  it("control: unstamped, the person's webhook is sent", async () => {
    await expect(webhook(false)).resolves.toMatchObject({ status: "sent" });
    expect(safePublicFetchMock).toHaveBeenCalledTimes(1);
  });

  it("channel_message into a POD channel: refused, nothing posted", async () => {
    await expect(post(true)).rejects.toThrow(
      /channel_message not posted: this automation asks you before it writes/
    );
    expect(insertChannelMessageMock).not.toHaveBeenCalled();
  });

  it("control: unstamped, the person's post lands", async () => {
    await expect(post(false)).resolves.toMatchObject({ status: "sent" });
    expect(insertChannelMessageMock).toHaveBeenCalledTimes(1);
  });

  it("fetch POST: refused, nothing sent", async () => {
    await expect(fetchStep("POST", true)).rejects.toThrow(
      /fetch not sent: this automation asks you before it writes/
    );
    expect(safePublicFetchMock).not.toHaveBeenCalled();
  });

  it("fetch GET is a read: it runs under the stamp", async () => {
    await expect(fetchStep("GET", true)).resolves.toMatchObject({
      status: 200,
    });
    expect(safePublicFetchMock).toHaveBeenCalledTimes(1);
  });

  it("control: unstamped, the person's fetch POST is sent", async () => {
    await expect(fetchStep("POST", false)).resolves.toMatchObject({
      status: 200,
    });
    expect(safePublicFetchMock).toHaveBeenCalledTimes(1);
  });
});
