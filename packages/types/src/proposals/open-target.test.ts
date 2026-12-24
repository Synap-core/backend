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

describe("an agent's document release opens on the document (versions plan b24e4f1a)", () => {
  // As `proposeDocumentRelease` files it: the document is the target, the
  // version it asks to release is in the payload.
  const release = {
    id: ID,
    status: "pending",
    proposalType: "release",
    targetType: "document",
    targetId: DOC,
    data: {
      changeType: "release",
      release: { versionId: MADE, savedAt: null, label: null },
    },
  };

  it("waiting or decided: the document's page, the request named", () => {
    expect(proposalOpenTarget(release)).toEqual({
      page: "document",
      id: DOC,
      change: ID,
    });
    for (const status of ["approved", "rejected"]) {
      expect(proposalOpenPath({ ...release, status })).toBe(
        `/open/document/${DOC}?change=${ID}`
      );
    }
  });

  it("never the version it releases, and the full card on `?details=1`", () => {
    expect(proposalOpenTarget(release)?.id).not.toBe(MADE);
    expect(proposalOpenPath(release, { details: true })).toBeNull();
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

describe("a document create still waiting opens on the id it reserved", () => {
  const docCreate = {
    ...base,
    proposalType: "create",
    data: { data: { id: DOC }, changeType: "create", targetType: "document" },
  };

  it("waiting: the document's page, the request named", () => {
    expect(proposalOpenPath(docCreate)).toBe(
      `/open/document/${DOC}?change=${ID}`
    );
    // Spelled `<kind>.create` or with the plural target kind alike.
    expect(
      proposalOpenTarget({
        ...docCreate,
        proposalType: "document.create",
        targetType: "documents",
      })
    ).toEqual({ page: "document", id: DOC, change: ID });
  });

  it("negative control: no reserved id (none, or not an id), the request page", () => {
    expect(proposalOpenPath({ ...docCreate, targetId: null })).toBeNull();
    expect(proposalOpenPath({ ...docCreate, targetId: "draft-1" })).toBeNull();
  });

  it("negative control: refused, or set aside, the request page (no object, nor ever one)", () => {
    for (const status of ["rejected", "withdrawn", "expired"]) {
      expect(proposalOpenPath({ ...docCreate, status })).toBeNull();
    }
  });

  it("negative control: any other kind's waiting create, the request page", () => {
    for (const targetType of ["entity", "focus_session", "skill", "rule"]) {
      expect(
        proposalOpenPath({
          ...docCreate,
          targetType,
          data: { data: { id: DOC }, changeType: "create", targetType },
        })
      ).toBeNull();
    }
  });

  it("approved: the document it made, as any create (`landed`), never the reserved id unread", () => {
    expect(
      proposalOpenPath({
        ...docCreate,
        status: "approved",
        landed: [{ kind: "document", id: MADE, role: "created" }],
      })
    ).toBe(`/open/document/${MADE}?change=${ID}`);
    // Nothing landed the reader may open: the request page, as before.
    expect(proposalOpenPath({ ...docCreate, status: "approved" })).toBeNull();
  });

  it("`?details=1` keeps the full request card", () => {
    expect(proposalOpenPath(docCreate, { details: true })).toBeNull();
  });

  it("a capture graph that creates a document stays on the request page", () => {
    expect(
      proposalOpenPath({ ...docCreate, proposalType: "import.graph" })
    ).toBeNull();
  });
});

describe("what stays on the request page", () => {
  it("a delete or a removal (the object is going), a document's or an entity's", () => {
    for (const changeType of ["delete", "remove", "detach", "unlink"]) {
      expect(
        proposalOpenPath({
          ...base,
          proposalType: changeType,
          data: { data: { id: DOC }, changeType, targetType: "document" },
        })
      ).toBeNull();
    }
    expect(
      proposalOpenPath({
        ...base,
        targetType: "entity",
        proposalType: "entity.delete",
      })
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

describe("a whiteboard change opens on its board (Track 1 slice 1)", () => {
  const VIEW = "88888888-8888-4888-8888-888888888888";
  const BOARD_DOC = "99999999-9999-4999-8999-999999999999";
  /** As the gate files it: the target is the board's DOCUMENT. */
  const board = (changeType: string, data: Record<string, unknown>) => ({
    id: ID,
    status: "pending",
    proposalType: changeType,
    targetType: "whiteboard",
    targetId: BOARD_DOC,
    data: {
      targetType: "whiteboard",
      changeType,
      data: { viewId: VIEW, documentId: BOARD_DOC, ...data },
    },
  });
  const update = board("update_shapes", {
    update: [{ shapeId: "shape:a", x: 10 }],
  });
  const removal = board("delete_shapes", { shapeIds: ["shape:b"] });

  it("a change or a removal of shapes opens on the board's VIEW, never its document", () => {
    expect(proposalOpenPath(update)).toBe(`/open/view/${VIEW}?change=${ID}`);
    expect(proposalOpenPath(removal)).toBe(`/open/view/${VIEW}?change=${ID}`);
    expect(proposalOpenTarget(update)?.id).not.toBe(BOARD_DOC);
  });

  it("decided, it opens there too, with its decided line", () => {
    for (const status of ["approved", "auto_approved", "rejected"]) {
      expect(proposalOpenPath({ ...update, status })).toBe(
        `/open/view/${VIEW}?change=${ID}`
      );
    }
  });

  it("a placement stays on the request page until the board previews it", () => {
    expect(
      proposalOpenPath(
        board("place", { resources: [{ kind: "note", text: "Hi" }] })
      )
    ).toBeNull();
  });

  it("no board in the payload, or no shape it can draw: the request page", () => {
    expect(
      proposalOpenPath({
        ...update,
        data: { changeType: "update_shapes", data: { update: [] } },
      })
    ).toBeNull();
    expect(
      proposalOpenPath(
        board("update_shapes", {
          viewId: "not-a-uuid",
          update: [{ shapeId: "shape:a", x: 10 }],
        })
      )
    ).toBeNull();
  });

  it("the board is read from its view and the action alone, never the shapes", () => {
    // As the review-set read projects it: the shape arrays are gone.
    const projected = {
      ...update,
      data: { changeType: "update_shapes", data: { viewId: VIEW } },
    };
    expect(proposalOpenPath(projected)).toBe(`/open/view/${VIEW}?change=${ID}`);
    expect(
      proposalOpenPath({ ...projected, data: { changeType: "update_shapes" } })
    ).toBeNull();
  });

  it("a view's own update stays on the request page (unchanged)", () => {
    expect(
      proposalOpenPath({
        ...update,
        proposalType: "update_view_content",
        targetType: "view",
        targetId: VIEW,
        data: { changeType: "update_view_content", data: { viewId: VIEW } },
      })
    ).toBeNull();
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
