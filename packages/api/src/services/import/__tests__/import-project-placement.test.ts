/**
 * An import files into a project only when its caller named one. Dogfood,
 * 15 Dec 2026: the 79 records of a vault import were filed into the project
 * of the agent session that ran it (audit 9b1fb0bb). Every door that resolves
 * a proposal's project (the insert, the approval, the materializer) reads the
 * marker the import proposal carries.
 */
import { describe, it, expect } from "vitest";
import {
  proposalProjectExplicitOnly,
  resolveProjectPlacement,
} from "@synap/database";
import { buildImportGraphProposalData } from "../structuring.js";

const PROJECT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

/** Relational gravity only (the session and channel rungs need a real db). */
const db = {
  query: {
    relations: {
      findMany: async () => [
        { targetEntityId: OTHER },
        { targetEntityId: OTHER },
      ],
    },
  },
} as never;

describe("an import's project", () => {
  const data = buildImportGraphProposalData({
    operations: [
      { op: "create_entity", ref: "src0", profileSlug: "note", title: "A" },
    ],
    source: "markdown",
    sourceId: "s",
  });

  it("the import proposal carries the explicit-only marker", () => {
    expect(proposalProjectExplicitOnly(data)).toBe(true);
    expect(proposalProjectExplicitOnly({ operations: [] })).toBe(false);
  });

  it("with the marker, no focus and no neighbour files it into a project", async () => {
    const placed = await resolveProjectPlacement(db, {
      focusProjectId: PROJECT,
      relatedEntityIds: ["e1"],
      explicitOnly: proposalProjectExplicitOnly(data),
    });
    expect(placed.projectId).toBeNull();
    // Without it, the same context would file it (the rule is the marker's).
    const without = await resolveProjectPlacement(db, {
      focusProjectId: PROJECT,
      relatedEntityIds: ["e1"],
    });
    expect(without.projectId).toBe(PROJECT);
  });

  it("a project the caller named still files it", async () => {
    const placed = await resolveProjectPlacement(db, {
      explicitProjectId: PROJECT,
      explicitOnly: true,
    });
    expect(placed.projectId).toBe(PROJECT);
  });
});
