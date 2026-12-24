/**
 * Where a status row's kind lands, for a kind declared as data (`record.<kind>`):
 * read from the row's own profile and the space the last run resolved (the
 * row's `workspaceId`), with no handler registered in code.
 */
import { describe, it, expect, vi } from "vitest";

const h = vi.hoisted(() => ({ scope: vi.fn() }));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    getDb: async () => ({}),
    ProfileResolutionService: class {
      getEntityScope = h.scope;
    },
  };
});

import { withLandsScope } from "./sync-lands-scope.js";

const row = (over: Record<string, unknown>) =>
  ({
    provider: "acme-music",
    kind: "record.playlist",
    workspaceId: "space-b",
    profileSlugs: ["playlist"],
    ...over,
  }) as never;

describe("withLandsScope for a declared kind", () => {
  it("reads the scope of its profile in the space it landed in", async () => {
    h.scope.mockImplementation(async (slug: string, space: string | null) =>
      slug === "playlist" && space === "space-b" ? "workspace" : "pod"
    );
    const [out] = await withLandsScope([row({})]);
    expect(out).toMatchObject({ landsScope: "workspace" });
    expect(h.scope).toHaveBeenCalledWith("playlist", "space-b");
  });

  it("a pod-level kind lands pod-wide", async () => {
    h.scope.mockResolvedValue("pod");
    const [out] = await withLandsScope([row({ workspaceId: null })]);
    expect(out).toMatchObject({ landsScope: "pod" });
  });

  it("a kind no code and no declaration names is left as it was", async () => {
    const [out] = await withLandsScope([row({ kind: "nothing" })]);
    expect(out).not.toHaveProperty("landsScope");
  });
});
