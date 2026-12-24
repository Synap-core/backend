import { describe, expect, it } from "vitest";
import {
  isDecisionPermission,
  permissionLabel,
  permissionParts,
} from "./permission-label.js";

describe("permissionLabel — one permission in words (moved from pod admin's consent model)", () => {
  it.each([
    ["entity.post.create", "Create posts"],
    ["document.update", "Edit documents"],
    ["entity.read", "Read everything in it"],
    ["proposal.approve", "Approve changes waiting for your review"],
    ["entity.post.archive", "Archive posts"],
    ["entity.*", "Read, create, edit and delete everything in it"],
    // The soft delete (Undo restores it), never a purge (permission model B.2).
    ["entity.*.delete", "Delete everything in it, with Undo"],
    ["entity.post.delete", "Delete posts, with Undo"],
    ["capability.publish_post.run", "Publish posts with your tools"],
    ["facet.attach", "Add roles to records"],
    ["facet.delete", "Remove roles from records"],
    ["*", "Full access"],
  ])("%s → %s", (permission, label) => {
    expect(permissionLabel(permission)).toBe(label);
  });

  it("names the agents and tools a computer's worker needs", () => {
    expect(permissionLabel("agent.read")).toMatch(/^Read /);
    expect(permissionLabel("tool.read")).toMatch(/^Read /);
  });
});

describe("permissionParts / isDecisionPermission", () => {
  it("reads kind, family and intent by the grammar", () => {
    expect(permissionParts("entity.post.read")).toEqual({
      object: "entity.post",
      subject: "entity",
      kind: "post",
      action: "read",
    });
    expect(permissionParts("event.ci.create").kind).toBeNull();
    expect(permissionParts("capability.publish_post.run").kind).toBe(
      "publish_post"
    );
    expect(permissionParts("facet.attach").action).toBe("create");
  });

  it("a named gate verb and full access are decisions; plain verbs are not", () => {
    expect(isDecisionPermission("proposal.approve")).toBe(true);
    expect(isDecisionPermission("*")).toBe(true);
    expect(isDecisionPermission("entity.note.update")).toBe(false);
    expect(isDecisionPermission("entity.note")).toBe(false);
  });
});
