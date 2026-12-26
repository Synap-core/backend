/**
 * Each frame write reaches ITS governed door with the host's stamp, and the
 * pod's answer reaches the frame as what the pod said: applied, sent for
 * review, or refused. Nothing unknown is ever read as "approved".
 */
import { describe, expect, it } from "vitest";
import type { CellFrameWriteRequest } from "@synap-core/types/cell-bridge";
import {
  ACT_NEEDS_REVISION,
  APPROVAL_NOT_APPLIED,
  CHILD_MOVED_ON,
  UNREAD_WRITE_ANSWER,
  proposalDecidedBy,
  readWriteAnswer,
  writeForFrame,
} from "./bridge-writes";
import type { BridgeClient } from "./html-bridge-reads";

const A = "11111111-1111-4111-8111-111111111111";
const B = "33333333-3333-4333-8333-333333333333";
const STAMP = {
  viewContext: { typeKey: "cell:acme:board", viewId: "v-1" },
  source: "user" as const,
};

function recording(answer: unknown | (() => never)) {
  const calls: Array<[string, unknown, unknown]> = [];
  const door = (name: string) => async (input: unknown, options?: unknown) => {
    calls.push([name, input, options]);
    if (typeof answer === "function") return (answer as () => never)();
    return answer;
  };
  const client = {
    entities: {
      create: { mutate: door("entities.create") },
      update: { mutate: door("entities.update") },
      delete: { mutate: door("entities.delete") },
    },
    relations: { create: { mutate: door("relations.create") } },
    focusSessions: {
      answerOutput: { mutate: door("focusSessions.answerOutput") },
      detachAgent: { mutate: door("focusSessions.detachAgent") },
      attestOutput: { mutate: door("focusSessions.attestOutput") },
    },
    projects: { update: { mutate: door("projects.update") } },
    workspaces: {
      setIdentityIcon: { mutate: door("workspaces.setIdentityIcon") },
    },
    proposals: {
      approve: { mutate: door("proposals.approve") },
      reject: { mutate: door("proposals.reject") },
    },
  } as unknown as BridgeClient;
  return { client, calls };
}

const req = (
  op: CellFrameWriteRequest["op"],
  payload: Record<string, unknown>,
  workspaceId: string | null = "ws-1"
) =>
  ({
    op,
    payload,
    ...STAMP,
    lens: { workspaceId },
  }) as CellFrameWriteRequest;

describe("writeForFrame — each op to its own door, stamped", () => {
  it("create_entity → entities.create, with the host's view and lens", async () => {
    const { client, calls } = recording({
      status: "created",
      entity: { id: A },
    });
    const result = await writeForFrame(
      client,
      req("create_entity", { profileSlug: "deal", title: "Acme" })
    );
    expect(calls).toEqual([
      [
        "entities.create",
        { profileSlug: "deal", title: "Acme", ...STAMP },
        { context: { workspaceId: "ws-1" } },
      ],
    ]);
    expect(result).toEqual({ status: "approved", data: { id: A } });
  });

  it("update_entity → entities.update, carrying expectedStatus", async () => {
    const { client, calls } = recording({ status: "updated" });
    await writeForFrame(
      client,
      req("update_entity", {
        id: A,
        properties: { status: "won" },
        expectedStatus: "open",
      })
    );
    expect(calls[0]).toEqual([
      "entities.update",
      {
        id: A,
        properties: { status: "won" },
        expectedStatus: "open",
        ...STAMP,
      },
      { context: { workspaceId: "ws-1" } },
    ]);
  });

  it("update_entity → entities.update renames: a title alone, or with properties", async () => {
    const { client, calls } = recording({ status: "updated" });
    await writeForFrame(client, req("update_entity", { id: A, title: "Acme" }));
    await writeForFrame(
      client,
      req("update_entity", {
        id: A,
        title: "Acme",
        properties: { stage: "won" },
      })
    );
    expect(calls.map((c) => c[1])).toEqual([
      { id: A, title: "Acme", ...STAMP },
      { id: A, title: "Acme", properties: { stage: "won" }, ...STAMP },
    ]);
  });

  it("delete_entity → entities.delete, with the view's identity", async () => {
    const { client, calls } = recording({ status: "deleted" });
    await writeForFrame(client, req("delete_entity", { id: A }, null));
    // No space: no header; the pod reads the viewer's own floor.
    expect(calls[0]).toEqual([
      "entities.delete",
      { id: A, ...STAMP },
      undefined,
    ]);
  });

  it("create_relation → relations.create, with the view's identity and the host's space", async () => {
    const { client, calls } = recording({ id: "r-1", status: "created" });
    const result = await writeForFrame(
      client,
      req("create_relation", {
        sourceEntityId: A,
        targetEntityId: B,
        type: "relates_to",
      })
    );
    expect(calls[0]).toEqual([
      "relations.create",
      {
        sourceEntityId: A,
        targetEntityId: B,
        type: "relates_to",
        viewContext: STAMP.viewContext,
        workspaceId: "ws-1",
      },
      undefined,
    ]);
    expect(result).toEqual({
      status: "approved",
      data: {
        id: "r-1",
        sourceEntityId: A,
        targetEntityId: B,
        type: "relates_to",
      },
    });
  });
});

describe("readWriteAnswer — what the pod said", () => {
  it("proposed, with its proposal", () => {
    expect(readWriteAnswer({ status: "proposed", proposalId: "p-1" })).toEqual({
      status: "proposed",
      proposalId: "p-1",
    });
  });

  it("an update whose STATUS MOVE was sent for review is proposed, not applied", () => {
    expect(
      readWriteAnswer({
        status: "updated",
        statusMove: { status: "proposed", proposalId: "p-2" },
      })
    ).toEqual({ status: "proposed", proposalId: "p-2" });
  });

  it("an answer it does not recognise is denied, never approved", () => {
    expect(readWriteAnswer({ status: "queued" })).toEqual({
      status: "denied",
      error: UNREAD_WRITE_ANSWER,
    });
    expect(readWriteAnswer(undefined)).toEqual({
      status: "denied",
      error: UNREAD_WRITE_ANSWER,
    });
  });

  it("a FORBIDDEN refusal is a denial with the pod's sentence", async () => {
    const { client } = recording(() => {
      throw Object.assign(new Error("You may not change this deal."), {
        data: { code: "FORBIDDEN" },
      });
    });
    await expect(
      writeForFrame(client, req("delete_entity", { id: A }))
    ).resolves.toEqual({
      status: "denied",
      error: "You may not change this deal.",
    });
  });

  it("any other failure is thrown on (the frame host denies it with its text)", async () => {
    const { client } = recording(() => {
      throw Object.assign(new Error("boom"), {
        data: { code: "INTERNAL_SERVER_ERROR" },
      });
    });
    await expect(
      writeForFrame(client, req("delete_entity", { id: A }))
    ).rejects.toThrow("boom");
  });
});

describe("an approved write's data: ONE shape per op, on every host", () => {
  const ENTITY_ROW = {
    id: A,
    title: "Acme",
    profileSlug: "deal",
    status: "open",
  };

  it("create_entity → the entity record the pod returned, unwrapped", async () => {
    const { client } = recording({
      status: "created",
      message: "Entity created",
      id: A,
      entity: ENTITY_ROW,
    });
    const result = await writeForFrame(
      client,
      req("create_entity", { profileSlug: "deal", title: "Acme" })
    );
    expect(result).toEqual({ status: "approved", data: ENTITY_ROW });
  });

  it("update_entity → the record as the write left it, with its id", async () => {
    const { client } = recording({
      status: "updated",
      message: "Entity updated",
      written: { title: "Acme", properties: { stage: "won" } },
    });
    const result = await writeForFrame(
      client,
      req("update_entity", { id: A, properties: { stage: "won" } })
    );
    expect(result).toEqual({
      status: "approved",
      data: { id: A, title: "Acme", properties: { stage: "won" } },
    });
  });

  it("delete_entity → { id }", async () => {
    const { client } = recording({
      status: "deleted",
      message: "Entity deleted",
    });
    const result = await writeForFrame(client, req("delete_entity", { id: A }));
    expect(result).toEqual({ status: "approved", data: { id: A } });
  });

  it("create_relation → the relation record", async () => {
    const { client } = recording({ id: "r-1", status: "created" });
    const result = await writeForFrame(
      client,
      req("create_relation", {
        sourceEntityId: A,
        targetEntityId: B,
        type: "relates_to",
      })
    );
    expect(result).toEqual({
      status: "approved",
      data: {
        id: "r-1",
        sourceEntityId: A,
        targetEntityId: B,
        type: "relates_to",
      },
    });
  });

  it("the answer's status never rides inside data", async () => {
    const { client } = recording({ status: "updated" });
    const result = await writeForFrame(
      client,
      req("update_entity", { id: A, properties: {} })
    );
    expect(result).toEqual({ status: "approved", data: { id: A } });
  });
});

describe("act: a block's action reaches the ONE door its action names (frame contract 23)", () => {
  const SESSION = "44444444-4444-4444-8444-444444444444";
  const act = (payload: Record<string, unknown>) =>
    req("act", {
      action: "answer-ask",
      subjectId: SESSION,
      fingerprint: "fp-1",
      ...payload,
    });

  it("answer-ask → focusSessions.answerOutput, as shown and only while open; applied only when the door answered", async () => {
    const { client, calls } = recording({ ok: true, status: "answered" });
    const result = await writeForFrame(
      client,
      act({ input: { slot: "budget-2", text: "Yes, 2k", door: "x" } })
    );
    expect(calls).toEqual([
      [
        "focusSessions.answerOutput",
        {
          sessionId: SESSION,
          expectedLabel: "budget-2",
          text: "Yes, 2k",
          askFingerprint: "fp-1",
          requireOpen: true,
        },
        undefined,
      ],
    ]);
    expect(result).toEqual({ status: "approved", data: { result: "applied" } });
  });

  it.each([2, 1])(
    "answer-ask and a relayed confirm carry the card's askVersion (%i) to the door",
    async (askVersion) => {
      const { client, calls } = recording({ ok: true });
      await writeForFrame(
        client,
        act({ input: { slot: "budget-2", text: "Yes", askVersion } })
      );
      await writeForFrame(
        client,
        req("act", {
          action: "settle-relayed-answer",
          subjectId: SESSION,
          fingerprint: "room",
          input: { slot: "budget-2", verdict: "confirm", askVersion },
        })
      );
      expect(
        calls.map((c) => (c[1] as { askVersion?: number }).askVersion)
      ).toEqual([askVersion, askVersion]);
    }
  );

  it("attest-ask carries the card's askVersion to the door", async () => {
    const { client, calls } = recording({ ok: true });
    await writeForFrame(
      client,
      req("act", {
        action: "attest-ask",
        subjectId: SESSION,
        fingerprint: "room",
        input: { slot: "budget-2", askVersion: 2 },
      })
    );
    expect(
      calls.map((c) => (c[1] as { askVersion?: number }).askVersion)
    ).toEqual([2]);
  });

  it("a typed answer rides as value; the door parses it", async () => {
    const { client, calls } = recording({ ok: true });
    await writeForFrame(
      client,
      act({
        input: {
          slot: "budget-2",
          value: { type: "confirm", confirmed: true },
        },
      })
    );
    expect(calls[0]![1]).toEqual({
      sessionId: SESSION,
      expectedLabel: "budget-2",
      value: { type: "confirm", confirmed: true },
      askFingerprint: "fp-1",
      requireOpen: true,
    });
  });

  it("an action outside the table, or an input outside its rule, reaches no door", async () => {
    const { client, calls } = recording({ ok: true });
    const unknown = await writeForFrame(
      client,
      act({ action: "grade-criterion", input: { slot: "x", text: "y" } })
    );
    expect(unknown).toMatchObject({
      status: "denied",
      data: { result: "denied" },
    });
    const noAnswer = await writeForFrame(client, act({ input: { slot: "x" } }));
    expect(noAnswer).toMatchObject({
      status: "denied",
      data: { result: "denied" },
    });
    expect(calls).toEqual([]);
  });

  it("the door's refusal is the person's result: answered meanwhile or changed is stale, a member or an agent key is denied, anything else failed", async () => {
    const refusing = (code: string, message: string) =>
      recording(() => {
        throw Object.assign(new Error(message), { data: { code } });
      }).client;
    const input = { input: { slot: "budget-2", text: "Yes" } };
    expect(
      await writeForFrame(
        refusing(
          "CONFLICT",
          '"budget-2" is no longer an open question: it was answered, or it is no longer the person\'s.'
        ),
        act(input)
      )
    ).toEqual({
      status: "denied",
      data: { result: "stale" },
      error:
        '"budget-2" is no longer an open question: it was answered, or it is no longer the person\'s.',
    });
    expect(
      await writeForFrame(
        refusing("NOT_FOUND", "Focus session not found"),
        act(input)
      )
    ).toMatchObject({ status: "denied", data: { result: "denied" } });
    expect(
      await writeForFrame(
        refusing(
          "FORBIDDEN",
          "Only the person can answer — an agent key cannot."
        ),
        act(input)
      )
    ).toMatchObject({ status: "denied", data: { result: "denied" } });
    // Never thrown on: the frame reads failed, with a retry of its own.
    expect(
      await writeForFrame(refusing("INTERNAL_SERVER_ERROR", "boom"), act(input))
    ).toMatchObject({ status: "denied", data: { result: "failed" } });
  });
});

describe("act: the icon picker's choice reaches the project or space door, only the icon", () => {
  const SUBJECT = "55555555-5555-4555-8555-555555555555";
  const act = (action: string, input: Record<string, unknown>) =>
    req("act", {
      action,
      subjectId: SUBJECT,
      fingerprint: "icon",
      input,
    });

  it("set-project-icon → projects.update with the id and the icon alone; updated is applied", async () => {
    const { client, calls } = recording({ status: "updated" });
    const result = await writeForFrame(
      client,
      act("set-project-icon", { icon: "glyph:rocket", colorSlot: 3 })
    );
    expect(result).toEqual({ status: "approved", data: { result: "applied" } });
    expect(calls).toEqual([
      ["projects.update", { id: SUBJECT, icon: "glyph:rocket" }, undefined],
    ]);
  });

  it("set-space-icon → workspaces.setIdentityIcon (never workspaces.update, which replaces every setting); null clears", async () => {
    const { client, calls } = recording({ status: "updated" });
    await writeForFrame(client, act("set-space-icon", { icon: null }));
    expect(calls).toEqual([
      [
        "workspaces.setIdentityIcon",
        { workspaceId: SUBJECT, icon: null },
        undefined,
      ],
    ]);
  });

  it("a proposal is proposed with its id; an answer it does not know is failed, never applied", async () => {
    expect(
      await writeForFrame(
        recording({ status: "proposed", proposalId: A }).client,
        act("set-space-icon", { icon: "🚀" })
      )
    ).toEqual({
      status: "proposed",
      data: { result: "proposed" },
      proposalId: A,
    });
    expect(
      await writeForFrame(
        recording({ ok: true }).client,
        act("set-project-icon", { icon: "🚀" })
      )
    ).toMatchObject({ status: "denied", data: { result: "failed" } });
  });

  it("a refused or failing door is denied or failed; an input outside the rule reaches no door", async () => {
    const forbidden = () => {
      throw Object.assign(new Error("No."), { data: { code: "FORBIDDEN" } });
    };
    expect(
      await writeForFrame(
        recording(forbidden).client,
        act("set-project-icon", { icon: "🚀" })
      )
    ).toMatchObject({ status: "denied", data: { result: "denied" } });
    const { client, calls } = recording({ status: "updated" });
    expect(
      await writeForFrame(client, act("set-space-icon", {}))
    ).toMatchObject({ status: "denied" });
    expect(calls).toEqual([]);
  });
});

describe("act: a proposal card approves or rejects through the ONE door each (frame contract 36)", () => {
  const PROPOSAL = "66666666-6666-4666-8666-666666666666";
  const act = (
    action: string,
    input: Record<string, unknown> = {},
    fingerprint = "2"
  ) => req("act", { action, subjectId: PROPOSAL, input, fingerprint });
  /** The approve door's own refusal, as the tRPC client throws it. */
  const refusing = (code: string, message: string) => {
    const calls: unknown[] = [];
    const { client } = recording(() => {
      calls.push(code);
      throw Object.assign(new Error(message), { data: { code } });
    });
    return { client, calls };
  };

  it("approve-proposal → proposals.approve, bound to the revision the card showed, nothing else", async () => {
    const { client, calls } = recording({ success: true });
    const result = await writeForFrame(
      client,
      act("approve-proposal", { proposalId: "other", dispositions: {} }, "2")
    );
    expect(calls).toEqual([
      [
        "proposals.approve",
        {
          proposalId: PROPOSAL,
          expectedRevision: 2,
          requireUndecided: true,
          refusePageOnly: true,
        },
        undefined,
      ],
    ]);
    expect(result).toEqual({ status: "approved", data: { result: "applied" } });
  });

  it("a sensitive approval the pod refuses for its proof asks the person, then approves again with it", async () => {
    const calls: unknown[] = [];
    const client = {
      proposals: {
        approve: {
          mutate: async (input: Record<string, unknown>) => {
            calls.push(input);
            if (!input.presence)
              throw Object.assign(new Error("A passkey is needed."), {
                data: { code: "FORBIDDEN", reasonCode: "PRESENCE_REQUIRED" },
              });
            return { success: true };
          },
        },
      },
    } as unknown as BridgeClient;
    const asked: unknown[] = [];
    const proof = { challengeId: "c-1", signature: "s" };
    const result = await writeForFrame(client, act("approve-proposal"), {
      prove: async (subject) => {
        asked.push(subject);
        return proof as never;
      },
    });
    expect(asked).toEqual([{ proposalId: PROPOSAL }]);
    expect(calls).toEqual([
      {
        proposalId: PROPOSAL,
        expectedRevision: 2,
        requireUndecided: true,
        refusePageOnly: true,
      },
      {
        proposalId: PROPOSAL,
        expectedRevision: 2,
        requireUndecided: true,
        refusePageOnly: true,
        presence: proof,
      },
    ]);
    expect(result).toEqual({ status: "approved", data: { result: "applied" } });
  });

  it("an approval naming no revision reaches no door", async () => {
    for (const fingerprint of ["", "latest", "-1", "1.5"]) {
      const { client, calls } = recording({ success: true });
      const result = await writeForFrame(
        client,
        act("approve-proposal", {}, fingerprint)
      );
      expect(calls).toEqual([]);
      expect(result).toMatchObject({
        status: "denied",
        data: { result: "denied" },
      });
      expect(result.error).toBe(ACT_NEEDS_REVISION);
    }
  });

  it("revised meanwhile or decided already is STALE: the door's CONFLICT, never a second approval", async () => {
    const revised = refusing(
      "CONFLICT",
      "This proposal was revised after you reviewed it."
    );
    expect(
      await writeForFrame(revised.client, act("approve-proposal"))
    ).toEqual({
      status: "denied",
      data: { result: "stale" },
      error: "This proposal was revised after you reviewed it.",
    });
    // The second press of a double approve: the door says decided, the card
    // reads stale (re-read), and nothing else was called.
    const decided = refusing(
      "CONFLICT",
      "This proposal was already decided (Approved), so it cannot be approved."
    );
    expect(
      await writeForFrame(decided.client, act("approve-proposal"))
    ).toMatchObject({ status: "denied", data: { result: "stale" } });
    expect(decided.calls).toEqual(["CONFLICT"]);
  });

  it("an agent's key or a viewer who may not review is DENIED with the door's code; a request they may not see is NOT_FOUND", async () => {
    expect(
      await writeForFrame(
        refusing(
          "FORBIDDEN",
          "Approval is the human step: an agent cannot approve proposals."
        ).client,
        act("approve-proposal")
      )
    ).toEqual({
      status: "denied",
      data: { result: "denied" },
      error: "Approval is the human step: an agent cannot approve proposals.",
      code: "FORBIDDEN",
    });
    expect(
      await writeForFrame(
        refusing("NOT_FOUND", "Proposal not found").client,
        act("reject-proposal")
      )
    ).toEqual({
      status: "denied",
      data: { result: "denied" },
      error: "Proposal not found",
      code: "NOT_FOUND",
    });
    // Anything else is failed, with no code: a retry, never "not yours".
    const boom = await writeForFrame(
      refusing("INTERNAL_SERVER_ERROR", "boom").client,
      act("approve-proposal")
    );
    expect(boom).toMatchObject({
      status: "denied",
      data: { result: "failed" },
    });
    expect(boom).not.toHaveProperty("code");
  });

  it("an approval the pod answers without applying is FAILED, never applied; a queued one is applied", async () => {
    const handedBack = await writeForFrame(
      recording({ success: false, partial: { applied: 1 } }).client,
      act("approve-proposal")
    );
    expect(handedBack).toEqual({
      status: "denied",
      data: { result: "failed" },
      error: APPROVAL_NOT_APPLIED,
    });
    expect(
      await writeForFrame(recording({}).client, act("approve-proposal"))
    ).toMatchObject({ data: { result: "failed" } });
    expect(
      await writeForFrame(
        recording({ success: true, queued: true }).client,
        act("approve-proposal")
      )
    ).toEqual({ status: "approved", data: { result: "applied" } });
  });

  it("a page-only request is refused by the door (BAD_REQUEST): denied with its words and code", async () => {
    expect(
      await writeForFrame(
        refusing(
          "BAD_REQUEST",
          "Open it to approve: approving this skill turns its code on, and only its page shows the code."
        ).client,
        act("approve-proposal")
      )
    ).toEqual({
      status: "denied",
      data: { result: "denied" },
      error:
        "Open it to approve: approving this skill turns its code on, and only its page shows the code.",
      code: "BAD_REQUEST",
    });
  });

  it("only a decided act tells the console to read its proposals again", () => {
    const approved = {
      status: "approved" as const,
      data: { result: "applied" },
    };
    expect(proposalDecidedBy(act("approve-proposal"), approved)).toBe(PROPOSAL);
    expect(proposalDecidedBy(act("reject-proposal"), approved)).toBe(PROPOSAL);
    expect(
      proposalDecidedBy(act("approve-proposal"), {
        status: "denied",
        data: { result: "stale" },
      })
    ).toBeNull();
    expect(
      proposalDecidedBy(
        req("act", {
          action: "set-space-icon",
          subjectId: PROPOSAL,
          input: { icon: null },
          fingerprint: "x",
        }),
        approved
      )
    ).toBeNull();
  });

  it("reject-proposal → proposals.reject with the person's reason, or none", async () => {
    const { client, calls } = recording({ success: true });
    expect(
      await writeForFrame(
        client,
        act("reject-proposal", { reason: "Wrong client", status: "x" })
      )
    ).toEqual({ status: "approved", data: { result: "applied" } });
    await writeForFrame(client, act("reject-proposal"));
    expect(calls).toEqual([
      [
        "proposals.reject",
        { proposalId: PROPOSAL, expectedRevision: 2, reason: "Wrong client" },
        undefined,
      ],
      [
        "proposals.reject",
        { proposalId: PROPOSAL, expectedRevision: 2 },
        undefined,
      ],
    ]);
    // Bound like Approve: a reject naming no revision reaches no door.
    const unbound = recording({ success: true });
    expect(
      await writeForFrame(unbound.client, act("reject-proposal", {}, "latest"))
    ).toMatchObject({ status: "denied", error: ACT_NEEDS_REVISION });
    expect(unbound.calls).toEqual([]);
    // Rejecting a decided request is stale too (the door's CONFLICT).
    expect(
      await writeForFrame(
        refusing("CONFLICT", "This proposal was already decided (Approved).")
          .client,
        act("reject-proposal")
      )
    ).toMatchObject({ status: "denied", data: { result: "stale" } });
  });
});

describe("act: a child card's Stop ends the agent's run through the child-run door (frame contract 49)", () => {
  const CHILD = "77777777-7777-4777-8777-777777777777";
  const stop = (input: Record<string, unknown>, fingerprint = "agent-1") =>
    req("act", {
      action: "stop-session",
      subjectId: CHILD,
      input,
      fingerprint,
    });

  it("stop-session → focusSessions.detachAgent with removeAs stop, for the agent the card showed", async () => {
    const { client, calls } = recording({ agentIds: [], removed: true });
    const result = await writeForFrame(
      client,
      stop({ agentId: "agent-1", removeAs: "take_over" })
    );
    expect(calls).toEqual([
      [
        "focusSessions.detachAgent",
        { id: CHILD, agentId: "agent-1", removeAs: "stop" },
        undefined,
      ],
    ]);
    expect(result).toEqual({ status: "approved", data: { result: "applied" } });
  });

  it("nothing came off (handed on, or ended meanwhile): stale, never applied", async () => {
    const { client } = recording({ agentIds: ["agent-2"], removed: false });
    expect(await writeForFrame(client, stop({ agentId: "agent-1" }))).toEqual({
      status: "denied",
      data: { result: "stale" },
      error: CHILD_MOVED_ON,
    });
  });

  it("an agent other than the one the card showed: stale, the door never called", async () => {
    const { client, calls } = recording({ removed: true });
    const result = await writeForFrame(
      client,
      stop({ agentId: "agent-2" }, "agent-1")
    );
    expect(calls).toEqual([]);
    expect(result).toMatchObject({
      status: "denied",
      data: { result: "stale" },
    });
  });

  it("the door's refusal is the person's result (not theirs: denied)", async () => {
    const { client } = recording(() => {
      throw Object.assign(new Error("Focus session not found"), {
        data: { code: "NOT_FOUND" },
      });
    });
    expect(
      await writeForFrame(client, stop({ agentId: "agent-1" }))
    ).toMatchObject({
      status: "denied",
      data: { result: "denied" },
    });
  });
});
