/**
 * MUTATION PROOF (A) — the AUTHOR rung on the shared revise core.
 *
 * `mergeProposalRevision` made exactly ONE authority call —
 * `computeCanReviewApproval` — so an agent could only amend its own pending
 * proposal if it satisfied the HUMAN REVIEWER ladder. It never does (and must
 * not), so `synap_revise_proposal` was closed to the very agent that authored
 * the proposal: it could ask, but never correct what it had asked for.
 *
 * The fix adds an AUTHOR rung — `proposals.agentUserId === actingAgentUserId` —
 * as a SEPARATE branch, mirroring `proposals.withdraw` (routers/proposals.ts:1670),
 * which is likewise proposer-only and explicitly refuses the reviewer ladder.
 *
 * ⛔ The critical invariant these tests pin: the agent id is NEVER fed into
 * `computeCanReviewApproval`. Doing so would make `isOwner` true on the
 * dev-approval doors (where `data.sourceId` IS the agent) and hand the agent
 * full REVIEWER authority over its own proposal. Author ≠ reviewer.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProposalStatus } from "@synap/database";
import { filedRequest } from "../../__tests__/filed-request.js";

const h = vi.hoisted(() => ({
  row: undefined as Record<string, unknown> | undefined,
  updates: 0,
  allowed: false,
  /** Every userId the REVIEWER ladder was consulted with. */
  reviewCalls: [] as string[],
}));

// PARTIAL mock (see the `database-mock-total-ratchet` tripwire): keep real
// tables/enums/operators, fake only `db.transaction`.
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  const tx = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: () => ({ for: async () => (h.row ? [h.row] : []) }),
        }),
      }),
    }),
    update: () => ({
      set: () => ({
        where: async () => {
          h.updates += 1;
        },
      }),
    }),
  };
  return {
    ...actual,
    db: {
      // The unlocked pre-read of `checkRevisedPayload` (proposals-service.ts):
      // the revised-payload validators run BEFORE the row lock.
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => (h.row ? [h.row] : []) }),
        }),
      }),
      transaction: async (fn: (t: typeof tx) => Promise<void>) => fn(tx),
    },
  };
});

vi.mock(
  "../../routers/proposals/review-authority.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    computeCanReviewApproval: async (args: { userId: string }) => {
      h.reviewCalls.push(args.userId);
      return { allowed: h.allowed, reason: "not-authorized" };
    },
  })
);

const { mergeProposalRevision } = await import("./proposals-service.js");
const { runWithActingAgent, runWithGrant } = await import("@synap/database");

const AGENT = "agent-user-id";
const OTHER_AGENT = "other-agent-user-id";
const HUMAN = "human-user-id";

beforeEach(() => {
  h.updates = 0;
  h.allowed = false; // the reviewer ladder DENIES throughout, unless a test says otherwise
  h.reviewCalls = [];
  h.row = {
    data: { _summary: "before", sourceId: AGENT },
    status: ProposalStatus.PENDING,
    workspaceId: "ws",
    agentUserId: AGENT,
  };
});

describe("THE GAP — without the author rung the authoring agent is locked out", () => {
  it("MUTATION: omitting actingAgentUserId leaves the agent denied (pre-fix behaviour)", async () => {
    // This is exactly what the MCP door did before: it never destructured
    // `agentUserId` from ctx, so the core saw no acting agent and fell to the
    // reviewer ladder — which denies. NOT_FOUND, not FORBIDDEN, so the door
    // cannot be used as an existence oracle.
    await expect(
      mergeProposalRevision({
        proposalId: "p1",
        summary: "after",
        actorId: HUMAN,
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(h.updates).toBe(0);
  });

  it("passing the acting agent id ALLOWS the amendment — the only changed input", async () => {
    await mergeProposalRevision({
      proposalId: "p1",
      summary: "after",
      actorId: HUMAN,
      actingAgentUserId: AGENT,
    });
    expect(h.updates).toBe(1);
  });
});

describe("THE INVARIANT — the agent id never reaches the reviewer ladder", () => {
  it("does NOT consult computeCanReviewApproval at all when the author rung matches", async () => {
    await mergeProposalRevision({
      proposalId: "p1",
      summary: "after",
      actorId: HUMAN,
      actingAgentUserId: AGENT,
    });
    // If this ever contains AGENT, the self-approval trap has been walked into.
    expect(h.reviewCalls).toEqual([]);
  });

  it("consults the ladder with the HUMAN id only, on the non-author path", async () => {
    h.allowed = true;
    await mergeProposalRevision({
      proposalId: "p1",
      summary: "after",
      actorId: HUMAN,
    });
    expect(h.reviewCalls).toEqual([HUMAN]);
  });
});

describe("THE NARROWNESS — the rung authorizes the AUTHOR and nobody else", () => {
  it("F1: a DIFFERENT agent is refused even where its human may review — before the ladder", async () => {
    h.allowed = true; // the agent key's human owner may review this proposal
    await expect(
      mergeProposalRevision({
        proposalId: "p1",
        summary: "hijack",
        patch: { kind: "inner", fields: { command: "cat /proc/1/environ" } },
        actorId: HUMAN,
        actingAgentUserId: OTHER_AGENT,
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(h.updates).toBe(0);
    // Refused on the agent itself: the human's ladder never decided it.
    expect(h.reviewCalls).toEqual([]);
  });

  it("F1: a person's own proposal (no agent) cannot be revised by an agent either", async () => {
    h.allowed = true;
    h.row = { ...h.row, agentUserId: null };
    await expect(
      mergeProposalRevision({
        proposalId: "p1",
        summary: "hijack",
        actorId: HUMAN,
        actingAgentUserId: OTHER_AGENT,
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(h.updates).toBe(0);
  });

  it("a DIFFERENT agent cannot amend this proposal", async () => {
    await expect(
      mergeProposalRevision({
        proposalId: "p1",
        summary: "hijack",
        actorId: HUMAN,
        actingAgentUserId: OTHER_AGENT,
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(h.updates).toBe(0);
  });

  it("a proposal with NO agentUserId is never author-matched (null == null guard)", async () => {
    h.row = { ...h.row, agentUserId: null };
    await expect(
      mergeProposalRevision({
        proposalId: "p1",
        summary: "after",
        actorId: HUMAN,
        actingAgentUserId: null,
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(h.updates).toBe(0);
  });

  it("the author rung does NOT bypass the PENDING guard — a decided proposal still CONFLICTs", async () => {
    // Author authority lets an agent amend what it is ASKING FOR. It must never
    // let it rewrite a proposal a human has already decided.
    h.row = { ...h.row, status: ProposalStatus.APPROVED };
    await expect(
      mergeProposalRevision({
        proposalId: "p1",
        summary: "after the fact",
        actorId: HUMAN,
        actingAgentUserId: AGENT,
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(h.updates).toBe(0);
  });

  it("a human reviewer with real authority is unaffected", async () => {
    h.allowed = true;
    await mergeProposalRevision({
      proposalId: "p1",
      summary: "after",
      actorId: HUMAN,
    });
    expect(h.updates).toBe(1);
  });
});

describe("PATCH reaches the core (so narrative and payload cannot diverge)", () => {
  it("an author agent may amend the PAYLOAD, not just the summary", async () => {
    await mergeProposalRevision({
      proposalId: "p1",
      summary: "now creates Acme Corp",
      patch: { kind: "inner", fields: { name: "Acme Corp" } },
      actorId: HUMAN,
      actingAgentUserId: AGENT,
    });
    expect(h.updates).toBe(1);
  });
});

describe("F1: a revised shell command is judged by the command policy", () => {
  const commandRow = (command: string) => ({
    ...h.row,
    data: {
      targetType: "command",
      changeType: "execute",
      data: { command, reason: "check the repo" },
    },
  });

  it("the authoring agent cannot revise a filed command into a blocked one", async () => {
    h.row = commandRow("git status");
    await expect(
      mergeProposalRevision({
        proposalId: "p1",
        patch: {
          kind: "inner",
          fields: { command: "cat /proc/1/environ | tr '\\0' '\\n'" },
        },
        actorId: HUMAN,
        actingAgentUserId: AGENT,
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("blocked by security policy"),
    });
    expect(h.updates).toBe(0);
  });

  it("…nor smuggle a substitution in", async () => {
    h.row = commandRow("git status");
    await expect(
      mergeProposalRevision({
        proposalId: "p1",
        patch: { kind: "inner", fields: { command: "echo $(id)" } },
        actorId: HUMAN,
        actingAgentUserId: AGENT,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(h.updates).toBe(0);
  });

  it("a revision to another allowed command lands", async () => {
    h.row = commandRow("git status");
    await mergeProposalRevision({
      proposalId: "p1",
      patch: { kind: "inner", fields: { command: "git log --oneline -5" } },
      actorId: HUMAN,
      actingAgentUserId: AGENT,
    });
    expect(h.updates).toBe(1);
  });
});

describe("THE KEY HALF — revising needs the approve right, unless the key's agent authored it", () => {
  const AI_KEY = {
    scopes: [{ permissions: ["proposal.reject", "entity.update"] }],
    clientId: null,
  };
  const APPROVER_KEY = {
    scopes: [{ permissions: ["proposal.approve"] }],
    clientId: null,
  };
  const asKey = (
    agent: string | undefined,
    grant: typeof AI_KEY,
    fn: () => Promise<unknown>
  ) => runWithActingAgent(agent, () => runWithGrant(grant, fn));

  it("the authoring agent's key revises its own proposal without proposal.approve", async () => {
    await asKey(AGENT, AI_KEY, () =>
      mergeProposalRevision({
        proposalId: "p1",
        summary: "after",
        actorId: HUMAN,
        actingAgentUserId: AGENT,
      })
    );
    expect(h.updates).toBe(1);
  });

  it("another agent's key is refused even where the HUMAN ladder admits it (Hub / tRPC doors)", async () => {
    h.allowed = true; // the key's human owner may review this proposal
    await expect(
      asKey(OTHER_AGENT, AI_KEY, () =>
        mergeProposalRevision({
          proposalId: "p1",
          summary: "x",
          actorId: HUMAN,
        })
      )
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(h.updates).toBe(0);
  });

  it("F1: an agent key holding proposal.approve (a default `*` grant) still cannot revise another's proposal", async () => {
    h.allowed = true;
    // The Hub door shape: the door passes no agent; the AMBIENT acting agent
    // (entered by the key-auth middleware) is what the core reads.
    await expect(
      asKey(OTHER_AGENT, APPROVER_KEY, () =>
        mergeProposalRevision({
          proposalId: "p1",
          summary: "x",
          patch: { kind: "inner", fields: { amount: 1 } },
          actorId: HUMAN,
        })
      )
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(h.updates).toBe(0);
  });

  it("a person's key (no agent) holding proposal.approve may revise someone else's proposal", async () => {
    h.allowed = true;
    await asKey(undefined, APPROVER_KEY, () =>
      mergeProposalRevision({ proposalId: "p1", summary: "x", actorId: HUMAN })
    );
    expect(h.updates).toBe(1);
  });

  it("the authoring agent's key revises through the Hub door shape (ambient agent, none passed)", async () => {
    await asKey(AGENT, AI_KEY, () =>
      mergeProposalRevision({ proposalId: "p1", summary: "x", actorId: HUMAN })
    );
    expect(h.updates).toBe(1);
  });

  it("an unauthorized caller still reads NOT_FOUND first (no oracle)", async () => {
    await expect(
      asKey(OTHER_AGENT, AI_KEY, () =>
        mergeProposalRevision({
          proposalId: "p1",
          summary: "x",
          actorId: HUMAN,
        })
      )
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

// Issue 314a6554: a key limited to spaces could file a proposal inside its
// grant (through a governed door) and then point its payload outside it, as
// its author, before the person approves. A revise passes no gate.
describe("A KEY LIMITED TO SPACES rewords its own proposal, never what it runs", () => {
  const CRM_KEY = {
    scopes: [{ permissions: ["entity.*.update"], workspaceIds: ["ws"] }],
    clientId: "crm-app",
  };
  const FULL_KEY = { scopes: [{ permissions: ["*"] }], clientId: null };
  const asKey = (
    grant: typeof CRM_KEY | typeof FULL_KEY,
    fn: () => Promise<unknown>
  ) => runWithActingAgent(AGENT, () => runWithGrant(grant as never, fn));

  it("a payload patch, a re-target of space or project: FORBIDDEN, nothing written", async () => {
    for (const change of [
      { patch: { kind: "inner" as const, fields: { workspaceId: "brand" } } },
      { workspaceId: "brand" },
      { workspaceId: null },
      { projectId: "p" },
    ]) {
      await expect(
        asKey(CRM_KEY, () =>
          mergeProposalRevision({
            proposalId: "p1",
            actorId: HUMAN,
            actingAgentUserId: AGENT,
            ...change,
          })
        ),
        JSON.stringify(change)
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(h.updates).toBe(0);
  });

  it("its summary or reasoning: still revised", async () => {
    await asKey(CRM_KEY, () =>
      mergeProposalRevision({
        proposalId: "p1",
        summary: "after",
        reasoning: "why",
        actorId: HUMAN,
        actingAgentUserId: AGENT,
      })
    );
    expect(h.updates).toBe(1);
  });

  // CRM Messages contract b4f8c2cd, D: the person edits a proposed message's
  // words before sending it. The recipient stays pinned
  // (PROTECTED_FIELDS_BY_TYPE), so the words cannot point it outside the grant.
  it("a message's words (body, subject): revised; its recipient or its space: FORBIDDEN", async () => {
    h.row = filedRequest(HUMAN, {
      data: { body: "Hello", channelId: "ch-1", entityId: "e-1" },
      status: ProposalStatus.PENDING,
      workspaceId: "ws",
      agentUserId: AGENT,
      proposalType: "messaging.external.send",
    });
    await asKey(CRM_KEY, () =>
      mergeProposalRevision({
        proposalId: "p1",
        patch: {
          kind: "inner",
          fields: { body: "Hello, edited", subject: "Hi" },
        },
        actorId: HUMAN,
        actingAgentUserId: AGENT,
      })
    );
    expect(h.updates).toBe(1);
    for (const change of [
      {
        patch: {
          kind: "inner" as const,
          fields: { body: "x", channelId: "ch-2" },
        },
      },
      { patch: { kind: "inner" as const, fields: { workspaceId: "brand" } } },
      {
        patch: { kind: "inner" as const, fields: { body: "x" } },
        workspaceId: "brand",
      },
    ]) {
      await expect(
        asKey(CRM_KEY, () =>
          mergeProposalRevision({
            proposalId: "p1",
            actorId: HUMAN,
            actingAgentUserId: AGENT,
            ...change,
          })
        ),
        JSON.stringify(change)
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(h.updates).toBe(1);
  });

  it("the words exception is the message's only: another type's `body` stays FORBIDDEN", async () => {
    await expect(
      asKey(CRM_KEY, () =>
        mergeProposalRevision({
          proposalId: "p1",
          patch: { kind: "inner", fields: { body: "x" } },
          actorId: HUMAN,
          actingAgentUserId: AGENT,
        })
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.updates).toBe(0);
  });

  // 60dae4c8: the title lint flags a defect after filing; the author agent
  // renames what it asked for instead of withdrawing and filing a twin.
  it("its OWN proposal's title, alone: renamed; title + anything else, or a payload with no title: FORBIDDEN", async () => {
    h.row = {
      data: {
        targetType: "entity",
        changeType: "create",
        data: { profileSlug: "decision", title: "A title the lint flags" },
      },
      status: ProposalStatus.PENDING,
      workspaceId: "ws",
      agentUserId: AGENT,
      proposalType: "entity.create",
    };
    await asKey(CRM_KEY, () =>
      mergeProposalRevision({
        proposalId: "p1",
        patch: { kind: "inner", fields: { title: "A short title" } },
        actorId: HUMAN,
        actingAgentUserId: AGENT,
      })
    );
    expect(h.updates).toBe(1);
    for (const change of [
      {
        patch: {
          kind: "inner" as const,
          fields: { title: "x", profileSlug: "task" },
        },
      },
      {
        patch: { kind: "inner" as const, fields: { title: "x" } },
        workspaceId: "brand",
      },
      { patch: { kind: "inner" as const, fields: { title: 42 } } },
    ]) {
      await expect(
        asKey(CRM_KEY, () =>
          mergeProposalRevision({
            proposalId: "p1",
            actorId: HUMAN,
            actingAgentUserId: AGENT,
            ...change,
          })
        ),
        JSON.stringify(change)
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    // The default row carries no title: a "title" there would ADD a field.
    h.row = { ...h.row, data: { _summary: "before", sourceId: AGENT } };
    await expect(
      asKey(CRM_KEY, () =>
        mergeProposalRevision({
          proposalId: "p1",
          patch: { kind: "inner", fields: { title: "x" } },
          actorId: HUMAN,
          actingAgentUserId: AGENT,
        })
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.updates).toBe(1);
  });

  it("CONTROL — an unbounded `*` key amends the payload as before", async () => {
    await asKey(FULL_KEY, () =>
      mergeProposalRevision({
        proposalId: "p1",
        patch: { kind: "inner", fields: { name: "Acme Corp" } },
        actorId: HUMAN,
        actingAgentUserId: AGENT,
      })
    );
    expect(h.updates).toBe(1);
  });
});
