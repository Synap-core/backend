import { describe, it, expect, beforeEach, vi } from "vitest";
import { databaseMock } from "@synap/database/testing";

/**
 * An automation that ASKS FIRST (founder, 27 Dec 2026, session dacc0961):
 * every write its steps make through the capability router is filed for its
 * owner's yes, and the step reports it waiting, not failed.
 *
 * Drives the REAL step executors (`executeCapabilityNode`, `executeSkillNode`,
 * `dispatchOutputVerb`) through the REAL `dispatchViaCapabilityRouter`; only
 * the router's far side (the IoC slot apps/api fills with `executeCapability`)
 * is a stand-in, and it answers exactly as that door does for an owner's
 * write verb the gate proposes: filed (`proposed`) when the run asks first,
 * else the unattended refusal (`deny`), since the executor always suppresses.
 *
 * Guards three fixes:
 *   - the flag reaches the router on its own field, with or without a run
 *     session (`automationRun` null);
 *   - a `proposed` answer under asks-first is a node output, never a throw;
 *   - the facet/relation output verbs (`dispatchOutputVerb`) carry the flag.
 * NOT covered here: the api door's filing itself
 * (`execute-capability.asks-first.test.ts`) and the gate's rule
 * (`capability-gate/src/asks-first-owner-bypass.test.ts`).
 */

const { routerInputs } = vi.hoisted(() => ({
  routerInputs: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    db: { select: vi.fn(), update: vi.fn() },
    eq: vi.fn(),
    and: vi.fn(),
    proposals: {},
    verifyPermission: vi.fn(),
    ProposalStatus: { PENDING: "pending" },
    insertPendingProposal: vi.fn(),
    automationStepRuns: {},
  })
);
vi.mock("@synap/database/agent-governance", () => ({
  // No producer agent in these runs: the confused-deputy guard never asks.
  resolveAgentGovernanceDecision: vi.fn(async () => ({
    decision: "not-agent" as const,
  })),
}));
vi.mock("@synap/events", () => ({}));
vi.mock("../../../utils/realtime-broadcast.js", () => ({
  broadcastNotification: vi.fn(),
}));
vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap-core/core")>()),
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("@synap/intelligence-client", () => ({
  getDefaultActiveService: vi.fn(),
  requestTaskExecute: vi.fn(),
}));

import {
  dispatchOutputVerb,
  registerCapabilityExecutor,
} from "../../capability-dispatch.js";
import {
  executeCapabilityNode,
  executeSkillNode,
} from "../command-skill-capability.js";
import type { StepContext } from "../../automation-executor-types.js";

const context = () =>
  ({
    trigger: { payload: {} },
    steps: {},
    automation: { id: "auto-1", state: {} },
  }) as unknown as StepContext;

const RUN = { sessionId: "run-session-1", agentUserId: null };

beforeEach(() => {
  routerInputs.length = 0;
  registerCapabilityExecutor(async (input) => {
    routerInputs.push(input as Record<string, unknown>);
    return input.asksFirstWrites === true
      ? { kind: "proposed", proposalId: "prop-1" }
      : {
          kind: "deny",
          reason:
            "Capability requires approval and no review surface is available (unattended run); approve the skill to run it.",
        };
  });
});

describe("capability node of an automation that asks first", () => {
  it("files the write and reports it waiting for the owner's yes", async () => {
    const out = await executeCapabilityNode(
      { verbId: "mail.send" },
      context(),
      {
        workspaceId: "ws-1",
        ownerId: "owner-1",
        automationRun: RUN,
        asksFirstWrites: true,
      }
    );
    expect(out).toMatchObject({
      status: "proposed",
      proposed: true,
      proposalId: "prop-1",
    });
    expect(routerInputs).toHaveLength(1);
    expect(routerInputs[0]).toMatchObject({
      asksFirstWrites: true,
      suppressProposal: true,
    });
  });

  it("holds for a run with NO session (automationRun null)", async () => {
    const out = await executeCapabilityNode(
      { verbId: "mail.send" },
      context(),
      {
        workspaceId: "ws-1",
        ownerId: "owner-1",
        automationRun: null,
        asksFirstWrites: true,
      }
    );
    expect(out).toMatchObject({ status: "proposed", proposalId: "prop-1" });
    expect(routerInputs[0]).toMatchObject({ asksFirstWrites: true });
  });

  it("control: an unstamped run's refused write still FAILS the node", async () => {
    await expect(
      executeCapabilityNode({ verbId: "mail.send" }, context(), {
        workspaceId: "ws-1",
        ownerId: "owner-1",
        automationRun: RUN,
      })
    ).rejects.toThrow(/refused by capability gate/);
    expect(routerInputs[0]!.asksFirstWrites).toBeUndefined();
  });

  it("control: a `proposed` answer for an unstamped run is still a refusal", async () => {
    registerCapabilityExecutor(async () => ({
      kind: "proposed",
      proposalId: "prop-x",
    }));
    await expect(
      executeCapabilityNode({ verbId: "mail.send" }, context(), {
        workspaceId: "ws-1",
        ownerId: "owner-1",
        automationRun: RUN,
      })
    ).rejects.toThrow(/requires human approval/);
  });
});

describe("skill node of an automation that asks first", () => {
  it("files the write and reports it waiting", async () => {
    const out = await executeSkillNode({ skillId: "skill-1" }, context(), {
      workspaceId: "ws-1",
      ownerId: "owner-1",
      automationRun: RUN,
      asksFirstWrites: true,
    });
    expect(out).toMatchObject({
      status: "proposed",
      proposalId: "prop-1",
      skillId: "skill-1",
    });
  });
});

describe("facet / relation output verbs of an automation that asks first", () => {
  it.each(["entity_facet.attach", "entity_facet.detach", "graph.link"])(
    "%s is filed for the owner's yes, not run under the owner bypass",
    async (verbId) => {
      const out = await dispatchOutputVerb(
        verbId,
        { entityId: "e-1" },
        "ws-1",
        "owner-1",
        undefined,
        { asksFirstWrites: true }
      );
      expect(out).toMatchObject({ status: "proposed", proposalId: "prop-1" });
      expect(routerInputs[0]).toMatchObject({ verbId, asksFirstWrites: true });
    }
  );

  it("control: unstamped, the verb dispatches without the flag", async () => {
    await expect(
      dispatchOutputVerb("graph.link", { entityId: "e-1" }, "ws-1", "owner-1")
    ).rejects.toThrow(/refused by capability gate/);
    expect(routerInputs[0]!.asksFirstWrites).toBeUndefined();
  });
});
