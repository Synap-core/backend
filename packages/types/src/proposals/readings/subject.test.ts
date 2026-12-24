import { describe, expect, it } from "vitest";
import {
  proposalProfileSlug,
  proposalSubjectKind,
  proposalSubjectName,
} from "./subject.js";

describe("proposalSubjectKind — the kind a proposal is about", () => {
  it("names an entity by its profile slug, else its type", () => {
    expect(
      proposalSubjectKind({ targetType: "entity" }, { profileSlug: " task " })
    ).toBe("task");
    expect(
      proposalSubjectKind({ targetType: "entity" }, { type: "note" })
    ).toBe("note");
  });
  // Review 0d30741a: an update's payload names no kind, so rows said "Entity".
  it("an update's entity is named by the kind the pod read for it", () => {
    expect(
      proposalSubjectKind(
        { targetType: "entity", targetProfileSlug: "decision" },
        { entityId: "x", properties: { session: "y" } }
      )
    ).toBe("decision");
    // The payload's own kind still leads (a create, a kind change).
    expect(
      proposalSubjectKind(
        { targetType: "entity", targetProfileSlug: "decision" },
        { profileSlug: "finding" }
      )
    ).toBe("finding");
    expect(
      proposalSubjectKind({ targetType: "entity", targetProfileSlug: " " }, {})
    ).toBe("entity");
  });
  it("keeps the targetType when the payload names no kind, or the target is not an entity", () => {
    expect(proposalSubjectKind({ targetType: "entity" }, {})).toBe("entity");
    expect(proposalSubjectKind({ targetType: "entity" }, null)).toBe("entity");
    expect(
      proposalSubjectKind({ targetType: "view" }, { profileSlug: "task" })
    ).toBe("view");
  });
  it("reads no slug from a blank or non-string field", () => {
    expect(proposalProfileSlug({ profileSlug: "  ", type: 3 })).toBeNull();
  });
});

/*
 * Founder dogfood, 29 Nov 2026: a surface create read `Create Surface "Create
 * Document "Content Studio audit…""` and an automation archive "Untitled".
 * The payloads are those rows' real shapes (proposal 4e6de473's `data`).
 */
const SURFACE_CREATE = {
  title: 'Create Document "Content Studio audit + shared read layer plan"',
  name: "Content Studio audit + shared read layer plan",
  body: "document",
  spec: { content: "# Content Studio audit" },
  anchor: { kind: "session", id: "b77cc32d-6924-4e0e-b7ab-2a63f3688ffc" },
};

describe("a surface proposal is about what the reviewer gets", () => {
  it("a create is about its body, as the kind its page opens", () => {
    expect(proposalSubjectKind({ targetType: "surface" }, SURFACE_CREATE)).toBe(
      "document"
    );
    expect(
      proposalSubjectKind({ targetType: "surface" }, { body: "html" })
    ).toBe("document");
    expect(
      proposalSubjectKind({ targetType: "surface" }, { body: "bento" })
    ).toBe("view");
  });
  it("an attach is about its surface (a cell instance is a cell)", () => {
    expect(
      proposalSubjectKind(
        { targetType: "surface" },
        { surface: { type: "cell_instance", id: "c1" } }
      )
    ).toBe("cell");
    expect(
      proposalSubjectKind(
        { targetType: "surface" },
        { surface: { type: "view", id: "v1" } }
      )
    ).toBe("view");
  });
  it("names no kind it cannot read", () => {
    expect(
      proposalSubjectKind({ targetType: "surface" }, { body: "nope" })
    ).toBe("surface");
  });
});

describe("proposalSubjectName — the object's name, said once", () => {
  it("a surface is named by its payload's name, never the stored sentence", () => {
    expect(
      proposalSubjectName(
        {
          targetType: "surface",
          targetName: SURFACE_CREATE.title,
        },
        SURFACE_CREATE
      )
    ).toBe("Content Studio audit + shared read layer plan");
  });
  it("an object the row did not name is named by the pod's resolved ref to it", () => {
    const AUTOMATION = "4f0c2a1e-1d2b-4c3d-8e9f-0a1b2c3d4e5f";
    expect(
      proposalSubjectName(
        {
          targetType: "automation",
          targetId: AUTOMATION,
          targetName: null,
          objectRefs: {
            "data.workspaceId": {
              id: "w1",
              kind: "workspace",
              name: "Builder",
            },
            automationId: {
              id: AUTOMATION,
              kind: "automation",
              name: "Generate report",
            },
          },
        },
        { automationId: AUTOMATION }
      )
    ).toBe("Generate report");
  });
  it("the row's name wins over the payload's (an update's patch is the NEW name)", () => {
    expect(
      proposalSubjectName(
        { targetType: "entity", targetName: "Old name" },
        { title: "New name" }
      )
    ).toBe("Old name");
  });
  it("a create the row did not name is named by what it makes", () => {
    expect(
      proposalSubjectName(
        { targetType: "document", targetName: null },
        { title: "Launch plan" }
      )
    ).toBe("Launch plan");
  });
  it("nothing names it: null, never 'Untitled'", () => {
    expect(
      proposalSubjectName({ targetType: "automation", targetName: " " }, {})
    ).toBeNull();
  });
});
