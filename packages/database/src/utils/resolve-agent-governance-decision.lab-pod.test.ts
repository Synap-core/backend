import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveAgentGovernanceDecision } from "./resolve-agent-governance-decision.js";

/**
 * LAB POD (UI loop, founder decision D1): the ONE decision point turns a
 * would-be proposal into an execute on a lab pod (`SYNAP_LAB_POD=1`), marked
 * `labPod`; a non-lab pod is untouched. The lab's review switch (founder,
 * 22 Dec 2026, option A): a person's explicit `propose` rule still proposes. The same fake db as
 * `resolve-agent-governance-decision.test.ts`: a queue of query results.
 */
function makeDb(resultsQueue: any[][]): any {
  return {
    execute: async () => ({ rows: [] }),
    select: () => ({
      from: () => ({
        where: () => {
          const rows = resultsQueue.shift() ?? [];
          return {
            limit: async () => rows,
            orderBy: () => ({ limit: async () => rows }),
            then: (resolve: (rows: unknown[]) => void) => resolve(rows),
          };
        },
      }),
    }),
  };
}

/** A person's own `propose` rule for entity.create: the write would be filed. */
function proposingDb() {
  return makeDb([
    [{ userType: "agent", agentMetadata: {} }],
    [{ settings: {}, workspaceType: "personal" }],
    [
      {
        id: "rule-1",
        principalKind: "agent",
        scopeKind: "workspace",
        targetKind: "action",
        targetPattern: "entity.create",
        targetProfile: null,
        targetSubjectId: null,
        targetSubjectVersion: null,
        principalOwnerId: null,
        verdict: "propose",
        createdAt: new Date("2026-01-01"),
      },
    ],
  ]);
}

/** No rule: the agent's own `writesRequireProposal` default files the write. */
function defaultProposingDb() {
  return makeDb([
    [{ userType: "agent", agentMetadata: { writesRequireProposal: true } }],
    [{ settings: {}, workspaceType: "personal" }],
    [],
  ]);
}

const input = (db: any) => ({
  db,
  agentUserId: "agent-1",
  workspaceId: "ws-1",
  subjectType: "entity",
  action: "create",
  preferAgentMetadataAutoApproveFor: true,
});

afterEach(() => vi.unstubAllEnvs());

describe("lab pod governance relaxation", () => {
  it("a non-lab pod still proposes", async () => {
    vi.stubEnv("SYNAP_LAB_POD", "");
    const r = await resolveAgentGovernanceDecision(input(proposingDb()));
    expect(r.decision).toBe("propose");
  });

  it("any value other than 1 is not a lab", async () => {
    vi.stubEnv("SYNAP_LAB_POD", "true");
    const r = await resolveAgentGovernanceDecision(input(proposingDb()));
    expect(r.decision).toBe("propose");
  });

  it("a lab pod applies a default proposal directly and marks it labPod", async () => {
    vi.stubEnv("SYNAP_LAB_POD", "");
    const off = await resolveAgentGovernanceDecision(
      input(defaultProposingDb())
    );
    expect(off.decision).toBe("propose");
    vi.stubEnv("SYNAP_LAB_POD", "1");
    const r = await resolveAgentGovernanceDecision(input(defaultProposingDb()));
    expect(r).toMatchObject({ decision: "execute", labPod: true });
  });

  it("review switch: a person's explicit propose rule still proposes on a lab", async () => {
    vi.stubEnv("SYNAP_LAB_POD", "1");
    const r = await resolveAgentGovernanceDecision(input(proposingDb()));
    expect(r).toMatchObject({
      decision: "propose",
      governanceRuleId: "rule-1",
    });
    expect((r as { labPod?: true }).labPod).toBeUndefined();
  });

  it("a command on the pod's machine is filed on a lab too", async () => {
    vi.stubEnv("SYNAP_LAB_POD", "1");
    const r = await resolveAgentGovernanceDecision({
      ...input(defaultProposingDb()),
      subjectType: "command",
      action: "execute",
    });
    expect(r).toMatchObject({
      decision: "propose",
      reasonCode: "ARBITRARY_EXECUTION",
    });
  });

  it("a write that executes anyway is not marked labPod on a lab", async () => {
    vi.stubEnv("SYNAP_LAB_POD", "1");
    const db = makeDb([
      [
        {
          userType: "agent",
          agentMetadata: { autoApproveFor: ["entity.create"] },
        },
      ],
      [{ settings: {}, workspaceType: "personal" }],
      [],
    ]);
    const r = await resolveAgentGovernanceDecision(input(db));
    expect(r.decision).toBe("execute");
    expect((r as { labPod?: true }).labPod).toBeUndefined();
  });

  it("a write held as the person's draft is not relaxed", async () => {
    vi.stubEnv("SYNAP_LAB_POD", "1");
    const r = await resolveAgentGovernanceDecision({
      ...input(proposingDb()),
      heldAsDraft: true,
    });
    expect(r.decision).not.toBe("execute");
  });
});
