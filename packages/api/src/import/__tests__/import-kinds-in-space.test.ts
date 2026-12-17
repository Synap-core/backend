/**
 * An import offers the model only the kinds usable in its space (finding
 * 6dfcf36d, round 16 on S3: records typed with other spaces' domain kinds,
 * 'source-soirees', 'tool_request', 'campaign', 'funding-source').
 */
import { describe, it, expect } from "vitest";
import {
  kindsHomedElsewhere,
  kindsUsableInSpace,
} from "../import-kinds-in-space.js";

const TEST_SPACE = "space-import-test";
const NIGHTLIFE = "space-nightlife";
const FUNDING = "space-funding";

const ROWS = [
  { id: "k-note", slug: "note", workspaceId: null },
  { id: "k-person", slug: "person", workspaceId: null },
  { id: "k-idea", slug: "idea", workspaceId: TEST_SPACE },
  { id: "k-source", slug: "source-soirees", workspaceId: NIGHTLIFE },
  { id: "k-tool", slug: "tool_request", workspaceId: NIGHTLIFE },
  { id: "k-fund", slug: "funding-source", workspaceId: FUNDING },
  { id: "k-campaign", slug: "campaign", workspaceId: FUNDING },
];

describe("kindsUsableInSpace", () => {
  it("keeps the pod-wide kinds and the space's own, drops other spaces' kinds", () => {
    const kept = kindsUsableInSpace(ROWS, TEST_SPACE, new Map());
    expect(kept.map((k) => k.slug)).toEqual(["note", "person", "idea"]);
  });

  it("keeps a kind of another space shared with the import's space", () => {
    const kept = kindsUsableInSpace(
      ROWS,
      TEST_SPACE,
      new Map([["k-campaign", [TEST_SPACE]]])
    );
    expect(kept.map((k) => k.slug)).toEqual([
      "note",
      "person",
      "idea",
      "campaign",
    ]);
  });

  it("a grant to another space does not make a kind usable here", () => {
    const kept = kindsUsableInSpace(
      ROWS,
      TEST_SPACE,
      new Map([["k-fund", [NIGHTLIFE]]])
    );
    expect(kept.map((k) => k.slug)).not.toContain("funding-source");
  });

  it("a pod-wide import (no space) keeps every visible kind, as before", () => {
    expect(kindsUsableInSpace(ROWS, null, new Map())).toHaveLength(
      ROWS.length
    );
  });
});

describe("kindsHomedElsewhere", () => {
  it("names only the kinds whose grants decide (homed in another space)", () => {
    expect(kindsHomedElsewhere(ROWS, TEST_SPACE).map((k) => k.id)).toEqual([
      "k-source",
      "k-tool",
      "k-fund",
      "k-campaign",
    ]);
    expect(kindsHomedElsewhere(ROWS, null)).toEqual([]);
  });
});
