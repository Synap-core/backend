/**
 * Where a request opens (`proposalOpenTarget` / `proposalOpenPath`): a request
 * about ONE existing object opens on that object with the change named; an
 * approved create opens the one object it made; everything the object's page
 * cannot decide stays on the request page. Moved from pod admin
 * (`proposal-object-path.test.ts`) with the rule.
 */
import { describe, expect, it } from "vitest";
import {
  PROPOSAL_OBJECT_PAGES,
  proposalObjectPageOf,
  proposalOpenPath,
  proposalOpenTarget,
} from "./open-target.js";

const ID = "11111111-1111-4111-8111-111111111111";
const DOC = "66666666-6666-4666-8666-666666666666";
const MADE = "77777777-7777-4777-8777-777777777777";
const base = {
  id: ID,
  status: "pending",
  proposalType: "update",
  targetType: "document",
  targetId: DOC,
  data: { data: { id: DOC }, changeType: "update", targetType: "document" },
};

describe("a request about one existing object opens on it", () => {
  it("a document, an entity and a session, waiting", () => {
    expect(proposalOpenPath(base)).toBe(`/open/document/${DOC}?change=${ID}`);
    expect(proposalOpenPath({ ...base, targetType: "entity" })).toBe(
      `/open/entity/${DOC}?change=${ID}`
    );
    expect(proposalOpenPath({ ...base, targetType: "focus_session" })).toBe(
      `/open/session/${DOC}?change=${ID}`
    );
  });

  it("a skill and a rule open on the skill's page (S1)", () => {
    expect(proposalOpenPath({ ...base, targetType: "skill" })).toBe(
      `/open/skill/${DOC}?change=${ID}`
    );
    expect(proposalOpenPath({ ...base, targetType: "rule" })).toBe(
      `/open/skill/${DOC}?change=${ID}`
    );
  });

  it("decided: approved, applied by a rule, refused", () => {
    for (const status of ["approved", "auto_approved", "rejected"]) {
      expect(proposalOpenPath({ ...base, status })).toBe(
        `/open/document/${DOC}?change=${ID}`
      );
    }
  });

  it("names the page, the object and the request", () => {
    expect(proposalOpenTarget({ ...base, targetType: "rule" })).toEqual({
      page: "skill",
      id: DOC,
      change: ID,
    });
  });

  it("`?details=1` keeps the full request card", () => {
    expect(proposalOpenTarget(base, { details: true })).toBeNull();
    expect(proposalOpenPath(base, { details: true })).toBeNull();
  });
});

describe("an approved create opens the live object it made (S6)", () => {
  const create = {
    ...base,
    proposalType: "create",
    targetId: MADE,
    data: { data: {}, changeType: "create", targetType: "entity" },
    targetType: "entity",
  };
  const made = [{ kind: "entity", id: MADE, role: "created" }];

  it("approved or applied by a rule: the one object it made", () => {
    for (const status of ["approved", "auto_approved"]) {
      expect(proposalOpenPath({ ...create, status, landed: made })).toBe(
        `/open/entity/${MADE}?change=${ID}`
      );
    }
    // A rule's or a skill's create: the skill's page.
    expect(
      proposalOpenPath({
        ...create,
        status: "approved",
        targetType: "skill",
        landed: [{ kind: "skill", id: MADE, role: "created" }],
      })
    ).toBe(`/open/skill/${MADE}?change=${ID}`);
  });

  it("still waiting or refused: no object yet, the request page", () => {
    for (const status of ["pending", "rejected"]) {
      expect(proposalOpenPath({ ...create, status, landed: made })).toBeNull();
    }
  });

  it("nothing landed the reader may open, several objects, or a kind no page draws: the request page", () => {
    expect(proposalOpenPath({ ...create, status: "approved" })).toBeNull();
    expect(
      proposalOpenPath({ ...create, status: "approved", landed: [] })
    ).toBeNull();
    expect(
      proposalOpenPath({
        ...create,
        status: "approved",
        landed: [...made, { kind: "entity", id: DOC, role: "created" }],
      })
    ).toBeNull();
    expect(
      proposalOpenPath({
        ...create,
        status: "approved",
        landed: [{ kind: "automation", id: MADE, role: "created" }],
      })
    ).toBeNull();
    // Only what it CREATED: a linked twin is not the object it made.
    expect(
      proposalOpenPath({
        ...create,
        status: "approved",
        landed: [{ kind: "entity", id: MADE, role: "linked" }],
      })
    ).toBeNull();
  });
});

describe("what stays on the request page", () => {
  it("a create (no object yet) and a delete (the object is going)", () => {
    for (const changeType of ["create", "delete"]) {
      expect(
        proposalOpenPath({
          ...base,
          proposalType: changeType,
          data: { data: { id: DOC }, changeType, targetType: "document" },
        })
      ).toBeNull();
    }
    expect(
      proposalOpenPath({ ...base, proposalType: "entity.delete" })
    ).toBeNull();
  });

  it("a capture graph, many objects at once", () => {
    expect(proposalOpenPath({ ...base, data: { operations: [] } })).toBeNull();
    expect(
      proposalOpenPath({ ...base, proposalType: "import.graph" })
    ).toBeNull();
  });

  it("an item pack: its target is the pack's own id, never an object (finding 01d02cdc)", () => {
    // As `entity/update_pack` is filed: targetType "entity", targetId the
    // batch id, the items inside the request-shaped envelope.
    const pack = {
      ...base,
      proposalType: "update_pack",
      targetType: "entity",
      data: {
        changeType: "update_pack",
        targetType: "entity",
        data: { schema: 1, batchId: DOC, items: [] },
      },
    };
    expect(proposalOpenPath(pack)).toBeNull();
    expect(proposalOpenPath({ ...pack, status: "approved" })).toBeNull();
    // Recognised by its payload too, whatever its stored type says.
    expect(proposalOpenPath({ ...pack, proposalType: "update" })).toBeNull();
    expect(
      proposalOpenPath({
        ...base,
        proposalType: "cleanup_pack",
        targetType: "entity",
      })
    ).toBeNull();
  });

  it("a failed approval, a withdrawn or an expired request: the request page owns their next step", () => {
    for (const status of [
      "approval_failed",
      "withdrawn",
      "expired",
      "reverted",
    ]) {
      expect(proposalOpenPath({ ...base, status })).toBeNull();
    }
  });

  it("a target no object page draws a change on, or no readable target id", () => {
    for (const targetType of [
      "playbook",
      "view",
      "capability",
      "message",
      "workspace",
    ]) {
      expect(proposalOpenPath({ ...base, targetType })).toBeNull();
    }
    expect(proposalOpenPath({ ...base, targetType: null })).toBeNull();
    expect(proposalOpenPath({ ...base, targetType: "" })).toBeNull();
    expect(proposalOpenPath({ ...base, targetId: null })).toBeNull();
    expect(proposalOpenPath({ ...base, targetId: "not-a-uuid" })).toBeNull();
  });
});

describe("the page table", () => {
  it("every kind's page is one of the pages it names, and each kind resolves to it", () => {
    for (const [kind, page] of Object.entries(PROPOSAL_OBJECT_PAGES)) {
      expect(proposalObjectPageOf(kind)).toBe(page);
    }
    expect(proposalObjectPageOf("focus_sessions")).toBe("session");
    expect(proposalObjectPageOf("entities")).toBe("entity");
    expect(proposalObjectPageOf(null)).toBeNull();
    expect(proposalObjectPageOf("constructor")).toBeNull();
  });
});
