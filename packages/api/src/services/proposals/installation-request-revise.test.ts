/**
 * An agent's ask for a tool on one of the person's computers
 * (`installation/request`, decision 8023c577) is what the person approves:
 * which tool, on which computer, at which version and definition, from which
 * catalog entry, with which settings over which base. The author agent may
 * revise its proposal (the AUTHOR rung of `mergeProposalRevision`), so each of
 * those keys is pinned (`PROTECTED_FIELDS_BY_TYPE["installation.request"]`):
 * once the card is written, a revision that moves it is refused, at either
 * level a patch reaches, and a wholesale `data` replacement that would DROP a
 * key is refused too. Its reasoning stays revisable.
 *
 * Through the real door (`mergeProposalRevision`, which tRPC `revise`, MCP
 * `synap_revise_proposal` and Hub `updateProposal` call); only the row lock
 * is faked, as in revise-author-rung.test.ts. The row's type is stored as the
 * bare verb (`request`) with the subject in `targetType`.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProposalStatus } from "@synap/database";

const h = vi.hoisted(() => ({
  row: undefined as Record<string, unknown> | undefined,
  updates: 0,
}));

// PARTIAL mock (see the `database-mock-total-ratchet` tripwire): keep real
// tables/enums/operators, fake only the reads and the row lock.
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
    computeCanReviewApproval: async () => ({
      allowed: false,
      reason: "not-authorized",
    }),
  })
);

const { mergeProposalRevision } = await import("./proposals-service.js");

const AGENT = "agent-user-id";
const HUMAN = "human-user-id";

/** The ask as `requestInstallation` files it (an update of the recorder's settings). */
const ASK = {
  id: "mac-id",
  computerId: "mac-id",
  computerName: "Mac",
  capabilityKey: "screen-recorder",
  kind: "tool",
  action: "update",
  settingsAsked: { storage: "/Volumes/Big" },
  settingsBase: { storage: "/Volumes/Rec", mode: "all" },
  definition: {
    from: null,
    to: "v1",
    recipesAdded: [],
    recipesRemoved: [],
    recipesNowRead: [],
  },
};

beforeEach(() => {
  h.updates = 0;
  h.row = {
    data: {
      source: "intelligence",
      targetType: "installation",
      changeType: "request",
      reasoning: "Store on the big disk.",
      data: structuredClone(ASK),
    },
    status: ProposalStatus.PENDING,
    workspaceId: null,
    agentUserId: AGENT,
    targetType: "installation",
    targetId: "mac-id",
    proposalType: "request",
  };
});

const revise = (fields: Record<string, unknown>, kind: "inner" | "envelope") =>
  mergeProposalRevision({
    proposalId: "p1",
    patch: { kind, fields } as never,
    actorId: HUMAN,
    actingAgentUserId: AGENT,
  });

describe("an agent cannot move its install ask after the card was written", () => {
  const moves: Array<[string, Record<string, unknown>]> = [
    ["the settings it changes", { settingsAsked: { storage: "/" } }],
    ["the settings base", { settingsBase: { storage: "/Volumes/Big" } }],
    ["full settings (the old shape)", { settings: { storage: "/" } }],
    ["the action", { action: "remove" }],
    ["the version", { version: "9.9.9" }],
    ["the computer", { computerId: "other-mac" }],
    ["the capability", { capabilityKey: "shell-anything" }],
    ["the definition", { definition: { to: "v2" } }],
    ["a catalog entry", { catalog: { slug: "shell-anything" } }],
  ];

  it.each(moves)("%s (inner patch): refused", async (_name, fields) => {
    await expect(revise(fields, "inner")).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringMatching(/A revision cannot change/),
    });
    expect(h.updates).toBe(0);
  });

  it("a wholesale replacement of the ask that DROPS the definition is refused", async () => {
    const { definition: _dropped, ...rest } = structuredClone(ASK);
    await expect(revise({ data: rest }, "envelope")).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(h.updates).toBe(0);
  });

  it("its reasoning: still revised", async () => {
    await mergeProposalRevision({
      proposalId: "p1",
      reasoning: "Store on the big disk: the internal one is full.",
      actorId: HUMAN,
      actingAgentUserId: AGENT,
    });
    expect(h.updates).toBe(1);
  });
});
