/**
 * The shared-def guard of `resolvePropertyRelationDefs`, on fake repositories:
 * a base def (workspace_id NULL) of a profile another space or the pod owns is
 * shared by every space, so a space-local relation must not re-point it. A
 * pod-wide relation may; a profile the space owns may.
 */
import { describe, it, expect } from "vitest";
import { resolvePropertyRelationDefs } from "./resolve-property-relation-defs.js";

const WS = "ws-1";
const PROFILE_ID = "p-1";

function run(opts: { relWorkspaceId: string | null; foreign: boolean }) {
  const updates: Array<{ id: string; patch: unknown }> = [];
  const def = {
    id: "d-1",
    slug: "campaign",
    profileId: PROFILE_ID,
    workspaceId: null,
    valueType: "entity_id",
    relationDefId: null,
  };
  const propDefRepo = {
    getBySlug: async (_s: string, _p: string, ws: string | null) =>
      ws === null ? def : null,
    update: async (id: string, patch: unknown) => {
      updates.push({ id, patch });
    },
  };
  const relDefRepo = {
    getBySlug: async () => ({ id: "r-1", workspaceId: opts.relWorkspaceId }),
  };
  return resolvePropertyRelationDefs({
    definition: {
      profiles: [
        {
          slug: "post",
          properties: [{ slug: "campaign", relation: "part_of_campaign" }],
        },
      ],
    } as never,
    workspaceId: WS,
    profileMap: { post: PROFILE_ID },
    foreignProfileSlugs: new Set(opts.foreign ? ["post"] : []),
    propDefRepo: propDefRepo as never,
    relDefRepo: relDefRepo as never,
  }).then((report) => ({ report, updates }));
}

describe("shared property def guard", () => {
  it("refuses to re-point a foreign profile's base def at a space-local relation", async () => {
    const { report, updates } = await run({
      relWorkspaceId: WS,
      foreign: true,
    });
    expect(report.refused.map((r) => r.reason)).toEqual([
      "shared-property-def",
    ]);
    expect(updates).toEqual([]);
  });

  it("allows a pod-wide relation on a foreign profile", async () => {
    const { report, updates } = await run({
      relWorkspaceId: null,
      foreign: true,
    });
    expect(report.refused).toEqual([]);
    expect(updates).toHaveLength(1);
  });

  it("allows a space-local relation on a profile the space owns", async () => {
    const { report, updates } = await run({
      relWorkspaceId: WS,
      foreign: false,
    });
    expect(report.refused).toEqual([]);
    expect(updates).toHaveLength(1);
  });
});
