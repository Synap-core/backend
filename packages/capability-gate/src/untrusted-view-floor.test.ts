import { describe, it, expect, vi, beforeEach } from "vitest";
import { databaseMock } from "@synap/database/testing";

/**
 * A run asked for by an UNTRUSTED FRAMED VIEW (frame contract 24: a command
 * bar drawn by a renderer cell runs a capability) ALWAYS files a proposal.
 * The door resolves the view's trust server-side (`resolveViewTrust`) and
 * hands the gate `untrustedView`; this file tries to DEFEAT the floor:
 *  - the person's own run (owner bypass)     → floor below the owner bypass;
 *  - a verb claiming `readOnly`              → floor below the read short-circuit;
 *  - an agent's auto approval row            → floor below the row rung;
 * and the controls keep it honest:
 *  - the same run from a trusted view runs   (the floor is the view, not the run);
 *  - an unapproved verb is still denied      (the approval floor comes first).
 */

const grantMock = vi.fn();
const resolveGovernanceRuleMock = vi.fn();
const intentRows = new Map<string, { effect: string }>([
  ["publish_post", { effect: "write" }],
  ["edit_video", { effect: "write" }],
  ["list_records", { effect: "read" }],
]);

const T = {
  tools: { __t: "tools" },
  skills: { __t: "skills", id: "skills.id", intent: "skills.intent" },
  capabilityIntents: { __t: "ci", slug: "ci.slug", effect: "ci.effect" },
};

const fakeDb = {
  select: () => ({
    from: (table: { __t: string }) => ({
      where: async (cond: { b: string }) => {
        if (table.__t === "ci") {
          const row = intentRows.get(cond.b);
          return row ? [row] : [];
        }
        return [];
      },
    }),
  }),
};

vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    getDb: async () => fakeDb,
    eq: (a: unknown, b: unknown) => ({ a, b }),
    getRequestGrant: () => grantMock(),
  })
);

vi.mock("@synap/database/agent-governance", () => ({
  resolveGovernanceRule: (...args: unknown[]) =>
    resolveGovernanceRuleMock(...args),
  resolveOriginTrust: async () => undefined,
}));

vi.mock("@synap/database/schema", () => T);

const { gateCapabilityExecution, UNTRUSTED_VIEW } = await import("./index.js");

/** The person's own run of their approved verb, from a framed view. */
const viewRun = (over: object = {}) => ({
  capabilityKind: "skill" as const,
  capabilityId: "skill-1",
  skill: {
    id: "skill-1",
    approved: true,
    userId: "person-1",
    name: "fal_edit_reference_image",
    intent: "edit_video",
  },
  actorUserId: "person-1",
  agentUserId: null,
  workspaceId: "ws-1",
  untrustedView: true,
  ...over,
});

const PROPOSES_FOR_THE_VIEW = {
  decision: "propose",
  reasonCode: "UNTRUSTED_VIEW",
  proposalType: "run",
};

describe("gateCapabilityExecution — a run an untrusted view asks for proposes", () => {
  beforeEach(() => {
    grantMock.mockReset();
    grantMock.mockReturnValue(undefined);
    resolveGovernanceRuleMock.mockReset();
    resolveGovernanceRuleMock.mockResolvedValue({ verdict: "auto" });
  });

  it("names its reason code", () => {
    expect(UNTRUSTED_VIEW).toBe("UNTRUSTED_VIEW");
  });

  it("control: the person's own run from a trusted view runs", async () => {
    expect(
      await gateCapabilityExecution(viewRun({ untrustedView: false }))
    ).toEqual({ decision: "run" });
  });

  it("the owner bypass does not lift it", async () => {
    expect(await gateCapabilityExecution(viewRun())).toMatchObject(
      PROPOSES_FOR_THE_VIEW
    );
  });

  it("a verb claiming readOnly does not short-circuit it", async () => {
    expect(
      await gateCapabilityExecution(
        viewRun({ untrustedView: false, readOnly: true })
      )
    ).toEqual({ decision: "run" });
    expect(
      await gateCapabilityExecution(viewRun({ readOnly: true }))
    ).toMatchObject(PROPOSES_FOR_THE_VIEW);
  });

  it("an agent's auto approval row does not widen it", async () => {
    expect(
      await gateCapabilityExecution(
        viewRun({ agentUserId: "agent-1", untrustedView: false })
      )
    ).toEqual({ decision: "run" });
    expect(
      await gateCapabilityExecution(viewRun({ agentUserId: "agent-1" }))
    ).toMatchObject(PROPOSES_FOR_THE_VIEW);
  });

  it("an unapproved verb is still denied (the approval floor comes first)", async () => {
    const input = viewRun();
    const decision = await gateCapabilityExecution({
      ...input,
      skill: { ...input.skill, approved: false },
    });
    expect(decision.decision).toBe("deny");
  });
});
