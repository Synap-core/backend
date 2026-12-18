import { describe, it, expect, beforeEach, vi } from "vitest";
import { databaseMock } from "@synap/database/testing";

/**
 * OUTWARD STEPS OF AN AGENT'S AUTOMATION (H2, Simple/Careful research).
 *
 * A run judged under its agent's rules (`RunChainContext.actorAgentUserId`,
 * set by `resolveAutomationPrincipal`) used to send its webhook, its `fetch`
 * and its post into an external channel with no rung of that agent's ladder
 * consulted. These drive the real step executors with the REAL engine behind
 * the mocked resolver, so the outward floor (`NAMED_RULE_ONLY_EVENT_KEYS`)
 * decides, and assert the send is reached or not:
 *   - no rule → held, nothing sent;
 *   - a BROAD auto rule ("Everything, always") → still held (the discriminating
 *     row: a guard that merely honoured the agent's ladder would send here);
 *   - a rule NAMING the send → still held: a send outside is an irreversible
 *     act type, floored at rung 2.52 (act types, plan f051d7d0);
 *   - a person's run (no governed agent) → sent, the ladder never read;
 *   - a post into a pod channel → posted (internal, unchanged).
 */

const state = vi.hoisted(() => ({
  /** The governed agent's best rule for the key: verdict + does it name it. */
  rule: null as null | { verdict: "auto" | "propose"; namesWrite: boolean },
  destinationType: "group" as string,
}));

const { resolveDecisionMock, safePublicFetchMock, insertChannelMessageMock } =
  vi.hoisted(() => ({
    resolveDecisionMock: vi.fn(),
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
          findFirst: vi.fn(async () => ({
            id: "c-1",
            channelType: state.destinationType,
          })),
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
vi.mock("@synap/events", () => ({ emitSideEffects: vi.fn() }));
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

import { decideAgentPolicy } from "@synap/governance-policy";
import { executeOutputStep } from "../output.js";
import { executeFetchStep } from "../fetch.js";
import type {
  StepContext,
  RunChainContext,
} from "../../automation-executor-types.js";

const AGENT = "governed-agent";

/** The resolver, reduced to the engine: an agent gets the ladder's verdict. */
resolveDecisionMock.mockImplementation(
  async (input: {
    agentUserId: string;
    subjectType: string;
    action: string;
  }) => {
    if (input.agentUserId !== AGENT) return { decision: "not-agent" as const };
    const v = decideAgentPolicy({
      subjectType: input.subjectType,
      action: input.action,
      ...(state.rule
        ? {
            governanceRuleVerdict: state.rule.verdict,
            governanceRuleNamesWrite: state.rule.namesWrite,
          }
        : {}),
    });
    return v.verdict === "execute"
      ? { decision: "execute" as const }
      : v.verdict === "deny"
        ? { decision: "deny" as const, reason: v.reason ?? "denied" }
        : { decision: "propose" as const, reason: v.reason };
  }
);

const context = () =>
  ({
    trigger: { payload: {} },
    steps: {},
    automation: { id: "auto-1", state: {} },
  }) as unknown as StepContext;

const runCtx = (actorAgentUserId: string | null) =>
  ({
    automationId: "auto-1",
    automationRunId: "run-1",
    actorAgentUserId,
  }) as unknown as RunChainContext;

const webhook = (actor: string | null) =>
  executeOutputStep(
    { outputType: "webhook", config: { url: "https://example.com/hook" } },
    context(),
    "ws-1",
    runCtx(actor),
    "human-owner",
    "human-owner",
    { nodeId: "n-1", stepRunId: "sr-1" },
    null,
    null
  );

const post = (actor: string | null) =>
  executeOutputStep(
    {
      outputType: "channel_message",
      config: { content: "hello", channelId: "c-1" },
    },
    context(),
    "ws-1",
    runCtx(actor),
    "human-owner",
    "human-owner",
    { nodeId: "n-1", stepRunId: "sr-1" },
    null,
    null
  );

const fetchStep = (actor: string | null) =>
  executeFetchStep(
    {
      method: "POST",
      url: "https://example.com/api",
      headers: {},
      body: "{}",
    },
    context(),
    "human-owner",
    {
      workspaceId: "ws-1",
      producerAgentUserId: null,
      governedAgentUserId: actor,
    }
  );

beforeEach(() => {
  state.rule = null;
  state.destinationType = "group";
  resolveDecisionMock.mockClear();
  safePublicFetchMock.mockClear();
  insertChannelMessageMock.mockClear();
});

describe("webhook step of an agent's automation", () => {
  it("no rule → held, nothing sent", async () => {
    await expect(webhook(AGENT)).rejects.toThrow(/webhook not sent/);
    expect(safePublicFetchMock).not.toHaveBeenCalled();
  });

  it("a broad auto rule ('Everything, always') → still held", async () => {
    state.rule = { verdict: "auto", namesWrite: false };
    await expect(webhook(AGENT)).rejects.toThrow(/webhook not sent/);
    expect(safePublicFetchMock).not.toHaveBeenCalled();
  });

  it("a rule naming webhook.send → still held (a send outside always asks)", async () => {
    state.rule = { verdict: "auto", namesWrite: true };
    await expect(webhook(AGENT)).rejects.toThrow(/webhook not sent/);
    expect(safePublicFetchMock).not.toHaveBeenCalled();
  });

  it("control: a person's run (no governed agent) sends, the ladder never read", async () => {
    await expect(webhook(null)).resolves.toMatchObject({ status: "sent" });
    expect(safePublicFetchMock).toHaveBeenCalledTimes(1);
    expect(resolveDecisionMock).not.toHaveBeenCalled();
  });
});

describe("fetch step of an agent's automation", () => {
  it("no rule → held, nothing sent", async () => {
    await expect(fetchStep(AGENT)).rejects.toThrow(/fetch not sent/);
    expect(safePublicFetchMock).not.toHaveBeenCalled();
  });

  it("control: a person's run sends", async () => {
    await expect(fetchStep(null)).resolves.toMatchObject({ status: 200 });
    expect(safePublicFetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("channel_message step of an agent's automation", () => {
  it("into an EXTERNAL channel, no rule → held, nothing posted", async () => {
    state.destinationType = "external";
    await expect(post(AGENT)).rejects.toThrow(/channel_message not posted/);
    expect(insertChannelMessageMock).not.toHaveBeenCalled();
  });

  it("into an external channel with a rule naming channel_message.send → still held", async () => {
    state.destinationType = "external";
    state.rule = { verdict: "auto", namesWrite: true };
    await expect(post(AGENT)).rejects.toThrow(/channel_message not posted/);
    expect(insertChannelMessageMock).not.toHaveBeenCalled();
  });

  it("control: into a pod channel → posted, unchanged", async () => {
    await expect(post(AGENT)).resolves.toMatchObject({ status: "sent" });
    expect(insertChannelMessageMock).toHaveBeenCalledTimes(1);
    expect(resolveDecisionMock).not.toHaveBeenCalled();
  });
});
