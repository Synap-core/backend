/**
 * What `resolveProfileHints` offers the structuring model for an import into
 * a space: only the kinds usable there (finding 6dfcf36d, round 16: records
 * typed with other spaces' kinds, 'source-soirees', 'tool_request',
 * 'campaign', 'funding-source'). A pick outside the offer is retyped `note`
 * after the AI because it is not in `validSlugs`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  rows: [] as Array<{ id: string; slug: string; workspaceId: string | null }>,
  grantsRead: [] as string[][],
  sharedWith: new Map<string, string[]>(),
}));

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database")>()),
  getDb: vi.fn(async () => ({})),
  ProfileResolutionService: class {
    async getAccessibleProfiles() {
      return h.rows;
    }
  },
  PropertyValidationService: class {},
  withSpaceGrants: vi.fn(
    async (_db: unknown, _type: string, rows: Array<{ id: string }>) => {
      h.grantsRead.push(rows.map((r) => r.id));
      return rows.map((r) => ({
        ...r,
        sharedWith: h.sharedWith.get(r.id) ?? [],
      }));
    }
  ),
}));
vi.mock("../../../routers/capture.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../routers/capture.js")>()),
  withEffectiveProperties: vi.fn(async (_s: unknown, rows: unknown) => rows),
  buildAvailableProfiles: vi.fn((rows: Array<{ slug: string }>) =>
    rows.map((r) => ({ slug: r.slug, name: r.slug }))
  ),
}));
vi.mock("../item-homes.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../item-homes.js")>()),
  reachableImportWorkspaces: vi.fn(async () => []),
}));
vi.mock("../../../utils/relation-types.js", () => ({
  relationTypesForStructurer: vi.fn(async () => null),
}));

import { resolveProfileHints } from "../structuring.js";

const SPACE = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  h.rows = [
    { id: "k-note", slug: "note", workspaceId: null },
    { id: "k-person", slug: "person", workspaceId: null },
    { id: "k-idea", slug: "idea", workspaceId: SPACE },
    { id: "k-source", slug: "source-soirees", workspaceId: OTHER },
    { id: "k-fund", slug: "funding-source", workspaceId: OTHER },
  ];
  h.grantsRead = [];
  h.sharedWith = new Map();
});

describe("resolveProfileHints offers the kinds usable in the import's space", () => {
  it("drops another space's kinds from the offer and from validSlugs", async () => {
    const hints = await resolveProfileHints({
      userId: "u1",
      workspaceId: SPACE,
    } as never);
    expect([...hints.validSlugs]).toEqual(["note", "person", "idea"]);
    expect(hints.availableProfiles.map((p) => p.slug)).toEqual([
      "note",
      "person",
      "idea",
    ]);
    // Grants are read for the kinds homed elsewhere only.
    expect(h.grantsRead).toEqual([["k-source", "k-fund"]]);
  });

  it("keeps a kind shared with the import's space", async () => {
    h.sharedWith.set("k-fund", [SPACE]);
    const hints = await resolveProfileHints({
      userId: "u1",
      workspaceId: SPACE,
    } as never);
    expect(hints.validSlugs.has("funding-source")).toBe(true);
    expect(hints.validSlugs.has("source-soirees")).toBe(false);
  });

  it("a pod-wide import keeps every visible kind and reads no grant", async () => {
    const hints = await resolveProfileHints({
      userId: "u1",
      workspaceId: null,
    } as never);
    expect(hints.validSlugs.size).toBe(5);
    expect(h.grantsRead).toEqual([]);
  });
});
