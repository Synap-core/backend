/**
 * `spacesWithinRequestGrant`: the spaces a key's grant lets it see, for doors
 * that reveal a space's own content with raw `db` reads.
 *
 * Rows rule out: an unfenced key (no grant, or an unpinned `*`) losing a
 * space; a key granted one space seeing another; a project-only grant (which
 * names no space) seeing any.
 */
import { describe, it, expect } from "vitest";
import { runWithGrant, type KeyGrant } from "@synap/database";
import { spacesWithinRequestGrant } from "./grant-spaces.js";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const scope = (o: {
  workspaceIds?: string[] | null;
  projectIds?: string[] | null;
  permissions?: string[];
}) => ({
  permissions: o.permissions ?? ["entity.read"],
  workspaceIds: o.workspaceIds ?? null,
  projectIds: o.projectIds ?? null,
  entityIds: null,
});
const grant = (...scopes: ReturnType<typeof scope>[]) =>
  ({ scopes, clientId: null }) as unknown as KeyGrant;

describe("spacesWithinRequestGrant", () => {
  it("no grant: every space, unchanged", () => {
    expect(spacesWithinRequestGrant([A, B])).toEqual([A, B]);
  });
  it("an unpinned grant: every space", () => {
    expect(
      runWithGrant(grant(scope({ permissions: ["*"] })), () =>
        spacesWithinRequestGrant([A, B])
      )
    ).toEqual([A, B]);
  });
  it("a grant naming spaces keeps only those", () => {
    expect(
      runWithGrant(grant(scope({ workspaceIds: [A] })), () =>
        spacesWithinRequestGrant([A, B])
      )
    ).toEqual([A]);
    expect(
      runWithGrant(
        grant(scope({ workspaceIds: [A] }), scope({ workspaceIds: [B] })),
        () => spacesWithinRequestGrant([A, B])
      )
    ).toEqual([A, B]);
  });
  it("a grant naming only projects names no space", () => {
    expect(
      runWithGrant(grant(scope({ projectIds: ["p1"] })), () =>
        spacesWithinRequestGrant([A, B])
      )
    ).toEqual([]);
  });
});
