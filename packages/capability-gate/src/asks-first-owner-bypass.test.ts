import { describe, it, expect, vi, beforeEach } from "vitest";
import { databaseMock } from "@synap/database/testing";

/**
 * A write verb run for an AUTOMATION STAMPED TO ASK FIRST proposes even for its
 * owner (founder, 27 Dec 2026, session dacc0961: the one exception to the owner
 * bypass). Controls keep it honest: an unstamped run is unchanged (owner runs),
 * and a declared read under the stamp still runs.
 */
// The real `@synap/database` (spread by `databaseMock`) loads core's config, which
// needs a database url; the gate itself is never given a connection here.
vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
});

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

// Its own reason code (not the generic CAPABILITY_PROPOSE): the run door files
// the proposal on it and the review says why the run asks.
const PROPOSES = { decision: "propose", reasonCode: "AUTOMATION_ASKS_FIRST" };

describe("gateCapabilityExecution — an automation that asks first", () => {
  beforeEach(() => {
    grantMock.mockReset();
    grantMock.mockReturnValue(undefined);
    resolveGovernanceRuleMock.mockReset();
    resolveGovernanceRuleMock.mockResolvedValue({ verdict: "auto" });
  });

  it("control: the owner's unstamped write runs (owner bypass, unchanged)", async () => {
    expect(
      await gateCapabilityExecution(viewRun({ untrustedView: false }))
    ).toEqual({
      decision: "run",
    });
  });

  it("a stamped run's write verb proposes even for its owner", async () => {
    expect(
      await gateCapabilityExecution(
        viewRun({ untrustedView: false, asksFirstWrites: true })
      )
    ).toMatchObject(PROPOSES);
  });

  it("a declared read under the stamp still runs", async () => {
    expect(
      await gateCapabilityExecution(
        viewRun({ untrustedView: false, asksFirstWrites: true, readOnly: true })
      )
    ).toEqual({ decision: "run" });
  });

  it("an unapproved verb is still denied under the stamp", async () => {
    const input = viewRun({ untrustedView: false, asksFirstWrites: true });
    const decision = await gateCapabilityExecution({
      ...input,
      skill: { ...input.skill, approved: false },
    });
    expect(decision.decision).toBe("deny");
  });
});
