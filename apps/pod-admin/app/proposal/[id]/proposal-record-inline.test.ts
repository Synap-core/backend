/**
 * The one object a proposal draws, read as that object (founder, 29 Nov 2026):
 * a surface create as the document it makes, never its request's plumbing
 * ("Body: document", "Spec: Content, Workspace ID", "Anchor: Session"); an
 * automation archive without the field that names the automation again.
 */
import { describe, expect, it } from "vitest";
import {
  recordHasContent,
  surfaceCreateRecord,
  withoutSelfRefs,
  type ProposedRecord,
} from "./proposal-record-model";

describe("surfaceCreateRecord", () => {
  it("a document create is its document: the body, named, no fields", () => {
    const r = surfaceCreateRecord(
      {
        title: 'Create Document "Plan"',
        name: "Plan",
        body: "document",
        spec: { content: "# Plan\n\nOne shared read layer.", workspaceId: "w" },
        anchor: { kind: "session", id: "s" },
      },
      "document"
    );
    expect(r).toEqual({
      ref: "single",
      title: "Plan",
      kind: "document",
      op: "create",
      fields: [],
      body: "# Plan\n\nOne shared read layer.",
    });
  });
  it("a body with no text (a view, a cell) keeps the pod's diff", () => {
    expect(
      surfaceCreateRecord({ body: "view", spec: { viewType: "table" } }, "view")
    ).toBeNull();
    expect(
      surfaceCreateRecord({ body: "document", spec: {} }, "document")
    ).toBe(null);
  });
});

describe("withoutSelfRefs", () => {
  const AUTOMATION = "4f0c2a1e-1d2b-4c3d-8e9f-0a1b2c3d4e5f";
  const archive: ProposedRecord = {
    ref: "single",
    title: null,
    kind: "automation",
    op: "update",
    fields: [
      {
        key: "automationId",
        label: "Automation ID",
        op: "add",
        before: undefined,
        after: {
          kind: "ref",
          objectKind: "automation",
          id: AUTOMATION,
          name: "Generate report",
        },
        stale: false,
        wide: false,
      },
    ],
  };
  it("drops the field that points back at the proposal's own object", () => {
    const r = withoutSelfRefs(archive, AUTOMATION);
    expect(r.fields).toHaveLength(0);
    expect(recordHasContent(r)).toBe(false);
  });
  it("keeps a ref to any other object", () => {
    expect(withoutSelfRefs(archive, "another-id")).toBe(archive);
    expect(withoutSelfRefs(archive, null)).toBe(archive);
  });
});
