/**
 * Where a request opens (`proposalObjectPath`): a request about ONE existing
 * document, entity or session opens on that object with the change named;
 * everything the object's page cannot decide stays on the request page.
 */
import { describe, expect, it } from "vitest";
import { proposalObjectPath } from "./proposal-object-path";

const ID = "11111111-1111-4111-8111-111111111111";
const DOC = "66666666-6666-4666-8666-666666666666";
const base = {
  id: ID,
  status: "pending",
  proposalType: "update",
  targetType: "document",
  targetId: DOC,
  data: { data: { id: DOC }, changeType: "update", targetType: "document" },
};
const open = { details: false };

describe("a request about one existing object opens on it", () => {
  it("a document, an entity and a session, waiting", () => {
    expect(proposalObjectPath(base, open)).toBe(
      `/open/document/${DOC}?change=${ID}`
    );
    expect(proposalObjectPath({ ...base, targetType: "entity" }, open)).toBe(
      `/open/entity/${DOC}?change=${ID}`
    );
    expect(
      proposalObjectPath({ ...base, targetType: "focus_session" }, open)
    ).toBe(`/open/session/${DOC}?change=${ID}`);
  });

  it("decided: approved, applied by a rule, refused", () => {
    for (const status of ["approved", "auto_approved", "rejected"]) {
      expect(proposalObjectPath({ ...base, status }, open)).toBe(
        `/open/document/${DOC}?change=${ID}`
      );
    }
  });

  it("`?details=1` keeps the full request card", () => {
    expect(proposalObjectPath(base, { details: true })).toBeNull();
  });
});

describe("what stays on the request page", () => {
  it("a create (no object yet) and a delete (the object is going)", () => {
    for (const changeType of ["create", "delete"]) {
      expect(
        proposalObjectPath(
          {
            ...base,
            proposalType: changeType,
            data: { data: { id: DOC }, changeType, targetType: "document" },
          },
          open
        )
      ).toBeNull();
    }
  });

  it("a capture graph, many objects at once", () => {
    expect(
      proposalObjectPath({ ...base, data: { operations: [] } }, open)
    ).toBeNull();
  });

  it("a failed approval, a withdrawn or an expired request: the request page owns their next step", () => {
    for (const status of [
      "approval_failed",
      "withdrawn",
      "expired",
      "reverted",
    ]) {
      expect(proposalObjectPath({ ...base, status }, open)).toBeNull();
    }
  });

  it("a target the object pages do not host, or no readable target id", () => {
    expect(
      proposalObjectPath({ ...base, targetType: "playbook" }, open)
    ).toBeNull();
    expect(proposalObjectPath({ ...base, targetType: null }, open)).toBeNull();
    expect(proposalObjectPath({ ...base, targetId: null }, open)).toBeNull();
    expect(
      proposalObjectPath({ ...base, targetId: "not-a-uuid" }, open)
    ).toBeNull();
  });
});
