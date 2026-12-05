/**
 * The decision door (`decision-entity-door.ts`): every decision filed from a
 * person's act goes through `entities.create` / `entities.update` AS THE
 * PERSON. `entities.*` is stubbed, but its create runs the REAL write-gate
 * grant rung (`grantWriteDenial`, what `checkPermissionOrPropose` calls first)
 * against the ambient context the real gate reads, so a create the calling
 * key's grant does not allow throws here exactly as it did on the pod
 * (3 Dec, 15:15 UTC: "This key's grant does not allow
 * \"entity.decision.create\"", 8 answers from Synap Chat). A write the
 * caller names an agent on and forces to review (`agentUserId` +
 * `forcePropose`, rung 2.1) comes back `proposed`, as the real gate files it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { databaseMock } from "@synap/database/testing";

const h = vi.hoisted(() => ({
  ctx: null as Record<string, unknown> | null,
  input: null as Record<string, unknown> | null,
  result: { status: "created", id: "d1" } as Record<string, unknown>,
  /** A gate that lets a forced review land (it never should). */
  ignoreForcePropose: false,
  /** The ambient context the write gate would read, seen inside the write. */
  seen: null as null | { grant: unknown; agent: unknown; probe: boolean },
}));
vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, { db: { marker: "db" } })
);
// The refusal's best-effort access request (never awaited by the rung).
vi.mock("../../access-requests/refusals.js", () => ({
  noteAccessRefusal: async () => undefined,
}));
vi.mock("../../../routers/entities.js", async () => {
  const dbm = await import("@synap/database");
  /** Rung 2.1: an agent's write forced to review is a proposal. */
  const forcedReview = (input: Record<string, unknown>) =>
    input.forcePropose === true &&
    typeof input.agentUserId === "string" &&
    !h.ignoreForcePropose
      ? { status: "proposed", proposalId: "p1" }
      : null;
  const { grantWriteDenial } =
    await import("../../../utils/grant-write-check.js");
  const see = () => {
    h.seen = {
      grant: dbm.getRequestGrant(),
      agent: dbm.getActingAgentUserId(),
      probe: dbm.isProbeWriteContext(),
    };
  };
  return {
    entitiesRouter: {
      createCaller: (ctx: Record<string, unknown>) => {
        h.ctx = ctx;
        return {
          create: async (input: Record<string, unknown>) => {
            h.input = input;
            see();
            const denial = await grantWriteDenial({
              subjectType: "entity",
              action: "create",
              workspaceId: (ctx.workspaceId as string | null) ?? null,
              data: { profileSlug: input.profileSlug },
            });
            if (denial) throw new Error(denial);
            return forcedReview(input) ?? h.result;
          },
          update: async (input: Record<string, unknown>) => {
            h.input = input;
            see();
            return forcedReview(input) ?? h.result;
          },
        };
      },
    },
  };
});

import {
  runWithActingAgent,
  runWithGrant,
  runWithProbeWrites,
  type KeyGrant,
} from "@synap/database";
import { grantWriteDenial } from "../../../utils/grant-write-check.js";
import {
  createDecisionEntity,
  proposeRelayedDecision,
  updateDecisionEntity,
} from "../decision-entity-door.js";

/** An app's grant: it may answer a session's asks, never create a decision. */
const APP_GRANT: KeyGrant = {
  scopes: [{ permissions: ["session.read", "session.update"] }],
  clientId: "synap-chat",
};
/** What the write gate sees inside the door: no key's grant, no agent. */
const AS_THE_PERSON = { grant: undefined, agent: undefined, probe: false };

const scope = { userId: "u1", workspaceId: "w1", sessionId: "s1" };
/** The agent that relayed the person's words (`answer.relayedBy`). */
const RELAYER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

describe("the decision entity door", () => {
  beforeEach(() => {
    h.result = { status: "created", id: "d1" };
    h.seen = null;
    h.ignoreForcePropose = false;
  });

  it("creates a `decision` through entities.create AS THE PERSON, in the session", async () => {
    const id = await createDecisionEntity(scope, {
      title: "Which account?",
      properties: { summary: "US" },
      projectId: "p1",
    });
    expect(id).toBe("d1");
    expect(h.ctx).toMatchObject({
      userId: "u1",
      workspaceId: "w1",
      sessionId: "s1",
    });
    expect(h.ctx).not.toHaveProperty("agentUserId");
    expect(h.input).toMatchObject({
      profileSlug: "decision",
      title: "Which account?",
      properties: { summary: "US" },
      targetWorkspaceId: "w1",
      projectId: "p1",
    });
    // A system create is never blocked by a same-name twin (B2e): no escape
    // flag is needed, and none may be sent.
    expect(h.input).not.toHaveProperty("forceCreate");
  });

  it("anything but a created row THROWS — a proposal is not a filed decision", async () => {
    h.result = { status: "proposed", proposalId: "x" };
    await expect(
      createDecisionEntity(scope, { title: "t", properties: {} })
    ).rejects.toThrow(/did not land \(status: proposed\)/);
  });

  it("an update that was proposed THROWS", async () => {
    h.result = { status: "proposed" };
    await expect(updateDecisionEntity(scope, "d1", {})).rejects.toThrow(
      /did not land/
    );
    h.result = { status: "updated" };
    await updateDecisionEntity(scope, "d1", { a: 1 });
    expect(h.input).toEqual({ id: "d1", properties: { a: 1 } });
  });

  it("an app key's answer files the decision AS THE PERSON: the app's grant never governs it (founder 88c51839 #3)", async () => {
    // The same create, made by the key itself, is still refused: nothing is
    // widened, only the person's act steps out of the key's grant.
    await expect(
      runWithGrant(APP_GRANT, () =>
        grantWriteDenial({
          subjectType: "entity",
          action: "create",
          workspaceId: "w1",
          data: { profileSlug: "decision" },
        })
      )
    ).resolves.toMatch(/grant does not allow "entity\.decision\.create"/);

    const id = await runWithGrant(APP_GRANT, () =>
      createDecisionEntity(scope, { title: "Merged?", properties: {} })
    );
    expect(id).toBe("d1");
    expect(h.seen).toEqual(AS_THE_PERSON);
    expect(h.ctx).toMatchObject({ userId: "u1", workspaceId: "w1" });
  });

  it("the update (a re-answer, a relay correction, a timeout) runs as the person too", async () => {
    h.result = { status: "updated" };
    await runWithGrant(APP_GRANT, () =>
      updateDecisionEntity(scope, "d1", { decisionStatus: "accepted" })
    );
    expect(h.seen).toEqual(AS_THE_PERSON);
  });

  it("an acting agent in the request never governs the person's own answer: no proposal", async () => {
    await runWithActingAgent("agent-1", () =>
      createDecisionEntity(scope, { title: "t", properties: {} })
    );
    expect(h.seen?.agent).toBeUndefined();
  });

  it("a probe key's answer still files a probe-marked decision", async () => {
    await runWithProbeWrites(true, () =>
      runWithGrant(APP_GRANT, () =>
        createDecisionEntity(scope, { title: "t", properties: {} })
      )
    );
    expect(h.seen).toEqual({ ...AS_THE_PERSON, probe: true });
  });

  // ── A RELAYED answer is a proposal (founder, 4 Dec 2026) ─────────────────

  it("a RELAYED answer's decision is PROPOSED by the relaying agent, never filed as the person", async () => {
    const proposalId = await runWithGrant(APP_GRANT, () =>
      proposeRelayedDecision(scope, RELAYER, {
        op: "create",
        title: "Which account?",
        properties: { chosenOption: "eu", answeredVia: "relayed" },
        projectId: "p1",
      })
    );
    expect(proposalId).toBe("p1");
    // Attributed to the agent that relayed it, and forced to review.
    expect(h.input).toMatchObject({
      profileSlug: "decision",
      title: "Which account?",
      properties: { chosenOption: "eu", answeredVia: "relayed" },
      targetWorkspaceId: "w1",
      projectId: "p1",
      agentUserId: RELAYER,
      forcePropose: true,
    });
    // Filed for the person (they approve it), in the session; the relaying
    // key's grant is not what decides it: the answer door already checked it.
    expect(h.ctx).toMatchObject({ userId: "u1", sessionId: "s1" });
    expect(h.seen).toEqual(AS_THE_PERSON);
  });

  it("a RELAYED answer to a slot opened for a decision proposes the UPDATE", async () => {
    h.result = { status: "updated" };
    const proposalId = await proposeRelayedDecision(scope, RELAYER, {
      op: "update",
      id: "d1",
      properties: { decisionStatus: "accepted" },
      deleteProperties: ["relayQuote"],
    });
    expect(proposalId).toBe("p1");
    expect(h.input).toEqual({
      id: "d1",
      properties: { decisionStatus: "accepted" },
      deleteProperties: ["relayQuote"],
      agentUserId: RELAYER,
      forcePropose: true,
      source: "system",
    });
  });

  it("a relayed decision that LANDED instead of being proposed THROWS", async () => {
    h.ignoreForcePropose = true;
    await expect(
      proposeRelayedDecision(scope, RELAYER, {
        op: "create",
        title: "t",
        properties: {},
      })
    ).rejects.toThrow(/was not proposed \(status: created\)/);
  });
});
