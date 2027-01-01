import { describe, it, expect, beforeEach, vi } from "vitest";
import { databaseMock } from "@synap/database/testing";

/**
 * OUTBOUND SENDS OF AN AUTOMATION THAT ASKS FIRST (founder, 27 Dec 2026,
 * session dacc0961): a person's own automation stamped `forceProposeWrites`
 * makes no write without its owner's yes. A `webhook` POST, a `fetch` that
 * writes and a `channel_message` post are FILED as a proposal holding the
 * plan (vault references unresolved) and nothing leaves; the approval sends
 * it (`utils/asks-first-send.ts`). Unstamped, the same person's run sends
 * exactly as before (the discriminating rows: the run is a person's own into
 * a POD channel, so no other guard holds it). A `fetch` GET is a read and
 * still runs. A post that would wake an agent stays refused.
 *
 * Drives the real step executors; only the network, the channel insert, the
 * proposal filing and the DB edges are stubbed (the harness of
 * `output-agent-outward-guard`).
 */

const {
  resolveDecisionMock,
  safePublicFetchMock,
  insertChannelMessageMock,
  proposeSendMock,
  vaultRefsMock,
} = vi.hoisted(() => ({
  proposeSendMock: vi.fn(async (_opts: Record<string, unknown>) => ({
    proposalId: "proposal-1",
    deduped: false,
  })),
  vaultRefsMock: vi.fn(async (_a: unknown, resolved: unknown) => resolved),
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
  resolveAuthoredVaultRefs: vaultRefsMock,
}));
// The real guards; only the proposal filing is a spy (its own suite:
// `utils/__tests__/asks-first-send.filing.test.ts`).
vi.mock("../../../utils/automation-governance.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../utils/automation-governance.js")
  >()),
  proposeAsksFirstSend: proposeSendMock,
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
  step(
    "webhook",
    {
      url: "https://example.com/hook",
      headers: { Authorization: "vault://secret-1" },
      body: { hello: "world" },
    },
    asksFirst
  );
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
      asksFirstFiling: {
        automationId: "auto-1",
        automationRunId: "run-1",
        nodeId: "n-1",
        stepRunId: "sr-1",
      },
    }
  );

beforeEach(() => {
  safePublicFetchMock.mockClear();
  insertChannelMessageMock.mockClear();
  proposeSendMock.mockClear();
  vaultRefsMock.mockClear();
});

/** The plan the step filed (the one call of the filing door). */
const filedPlan = () => {
  expect(proposeSendMock).toHaveBeenCalledTimes(1);
  return (
    proposeSendMock.mock.calls[0]![0] as { plan: Record<string, unknown> }
  ).plan;
};

describe("an automation that asks first files its outward sends for the owner's yes", () => {
  it("webhook: filed as a proposal with the plan, its secret reference unresolved; nothing sent", async () => {
    await expect(webhook(true)).resolves.toEqual({
      status: "proposed",
      proposalId: "proposal-1",
      url: "https://example.com/hook",
    });
    expect(safePublicFetchMock).not.toHaveBeenCalled();
    expect(vaultRefsMock).not.toHaveBeenCalled();
    expect(filedPlan()).toEqual({
      kind: "http",
      step: "webhook",
      method: "POST",
      url: "https://example.com/hook",
      authoredUrl: "https://example.com/hook",
      headers: {
        "Content-Type": "application/json",
        Authorization: "vault://secret-1",
      },
      authoredHeaders: { Authorization: "vault://secret-1" },
      body: '{"hello":"world"}',
    });
    expect(proposeSendMock.mock.calls[0]![0]).toMatchObject({
      ownerId: "human-owner",
      runWorkspaceId: "ws-1",
      automationId: "auto-1",
      placeKey: "webhook:run-1:n-1:-",
    });
  });

  it("control: unstamped, the person's webhook is sent", async () => {
    await expect(webhook(false)).resolves.toMatchObject({ status: "sent" });
    expect(safePublicFetchMock).toHaveBeenCalledTimes(1);
    expect(proposeSendMock).not.toHaveBeenCalled();
  });

  it("channel_message into a POD channel: filed with its planned room, nothing posted", async () => {
    await expect(post(true)).resolves.toEqual({
      status: "proposed",
      proposalId: "proposal-1",
    });
    expect(insertChannelMessageMock).not.toHaveBeenCalled();
    expect(filedPlan()).toMatchObject({
      kind: "channel_post",
      destination: { kind: "channel", channelId: "c-1" },
      content: "hello",
      metadata: { automationMessage: true, automationRunId: "run-1" },
    });
  });

  it("a post that would wake an agent stays refused under the stamp, nothing filed", async () => {
    await expect(
      step(
        "channel_message",
        { content: "hello", channelId: "c-1", wakeAgent: true },
        true
      )
    ).rejects.toThrow(/a post that wakes an agent cannot wait for your yes/);
    expect(proposeSendMock).not.toHaveBeenCalled();
    expect(insertChannelMessageMock).not.toHaveBeenCalled();
  });

  it("control: unstamped, the person's post lands", async () => {
    await expect(post(false)).resolves.toMatchObject({ status: "sent" });
    expect(insertChannelMessageMock).toHaveBeenCalledTimes(1);
    expect(proposeSendMock).not.toHaveBeenCalled();
  });

  it("fetch POST: filed with its plan, nothing sent", async () => {
    await expect(fetchStep("POST", true)).resolves.toEqual({
      status: "proposed",
      proposalId: "proposal-1",
      url: "https://example.com/api",
    });
    expect(safePublicFetchMock).not.toHaveBeenCalled();
    expect(vaultRefsMock).not.toHaveBeenCalled();
    expect(filedPlan()).toMatchObject({
      kind: "http",
      step: "fetch",
      method: "POST",
      url: "https://example.com/api",
      body: "{}",
    });
  });

  it("fetch GET is a read: it runs under the stamp", async () => {
    await expect(fetchStep("GET", true)).resolves.toMatchObject({
      status: 200,
    });
    expect(safePublicFetchMock).toHaveBeenCalledTimes(1);
    expect(proposeSendMock).not.toHaveBeenCalled();
  });

  it("control: unstamped, the person's fetch POST is sent", async () => {
    await expect(fetchStep("POST", false)).resolves.toMatchObject({
      status: 200,
    });
    expect(safePublicFetchMock).toHaveBeenCalledTimes(1);
    expect(proposeSendMock).not.toHaveBeenCalled();
  });
});
