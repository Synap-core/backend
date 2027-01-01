import { describe, it, expect } from "vitest";
import { buildRequestFromProposal, resolveProposalAction } from "../index.js";
import type { Proposal } from "../row.js";

describe("resolveProposalAction — the verb a proposal row performs", () => {
  it("reads a flat receipt's dotted proposalType tail", () => {
    expect(
      resolveProposalAction({
        proposalType: "entity.create",
        data: { title: "x" },
      })
    ).toBe("create");
    expect(
      resolveProposalAction({ proposalType: "focus_session.create" })
    ).toBe("create");
    expect(resolveProposalAction({ proposalType: "facet.attach" })).toBe(
      "attach"
    );
    expect(resolveProposalAction({ proposalType: "capability.enable" })).toBe(
      "enable"
    );
    expect(resolveProposalAction({ proposalType: "settings.update" })).toBe(
      "update"
    );
  });

  it("says a lifecycle transition as a move, dotted or stored", () => {
    expect(resolveProposalAction({ proposalType: "entity.transition" })).toBe(
      "move"
    );
    expect(
      resolveProposalAction({
        proposalType: "transition",
        data: { changeType: "transition" },
      })
    ).toBe("move");
  });

  it("the dotted tail outranks a stored changeType", () => {
    expect(
      resolveProposalAction({
        proposalType: "relation.create",
        data: { changeType: "update" },
      })
    ).toBe("create");
  });

  it("a bare proposalType is what runs, whatever the payload says", () => {
    for (const [proposalType, changeType] of [
      ["create", "delete"],
      ["delete", "update"],
      ["purge", "update"],
      ["retire", "create"],
    ])
      expect(
        resolveProposalAction({ proposalType, data: { changeType } })
      ).toBe(proposalType);
  });

  it("a door with a word of its own for the change keeps it", () => {
    for (const proposalType of ["retire", "merge", "declare_lifecycle"])
      expect(
        resolveProposalAction({
          proposalType,
          data: { changeType: "update" },
        })
      ).toBe("update");
  });

  it("falls back to the stored changeType when the row has no type", () => {
    expect(resolveProposalAction({ data: { changeType: "delete" } })).toBe(
      "delete"
    );
    expect(resolveProposalAction({ proposalType: "run", data: {} })).toBe(
      "run"
    );
  });

  it('says "update" only when the row says nothing', () => {
    expect(resolveProposalAction({ proposalType: "", data: null })).toBe(
      "update"
    );
    expect(resolveProposalAction({})).toBe("update");
  });

  it("the request shown is about the row's target and type", () => {
    const request = buildRequestFromProposal({
      id: "p1",
      workspaceId: null,
      targetType: "aiProvider",
      targetId: "main",
      proposalType: "delete",
      data: { targetType: "entity", changeType: "update", data: {} },
    } as unknown as Proposal);
    expect(request).toMatchObject({
      targetType: "aiProvider",
      changeType: "delete",
    });
  });

  it("buildRequestFromProposal stamps it: a flat receipt no longer reads Update", () => {
    const receipt = {
      id: "p1",
      workspaceId: null,
      targetType: "entity",
      targetId: "e1",
      proposalType: "entity.create",
      data: { title: "Acme", profileSlug: "company" },
      agentUserId: "a1",
      createdBy: "a1",
    } as unknown as Proposal;
    expect(buildRequestFromProposal(receipt).changeType).toBe("create");
  });
});
