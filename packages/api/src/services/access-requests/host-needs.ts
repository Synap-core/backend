/**
 * What a hosted agent's key needs its computer's keys to hold, PLACE BY PLACE:
 * the clip (`clipHostedAgentGrants`) meets the two sides grant by grant, so a
 * permission the computer holds in one space does nothing for a key that
 * works in another. Pure.
 */

import {
  normalizePinning,
  pinningWithin,
  scopeWithin,
} from "@synap-core/types/grants";
import type { GrantInput } from "../key-grant.js";

/** Where a grant works (absent or null = not narrowed on that axis). */
export interface GrantPlace {
  readonly workspaceIds?: readonly string[] | null;
  readonly projectIds?: readonly string[] | null;
  readonly entityIds?: readonly string[] | null;
}

interface PlacedGrant extends GrantPlace {
  readonly permissions: readonly string[];
}

/** Permissions to hold in one place (at most one space). */
export type HostNeed = PlacedGrant;

/** A grant's place, one per space: each may be covered by another grant. */
export function placeUnits(g: GrantPlace): GrantPlace[] {
  const rest = { projectIds: g.projectIds, entityIds: g.entityIds };
  const spaces = normalizePinning(g.workspaceIds);
  return spaces
    ? spaces.map((id) => ({ ...rest, workspaceIds: [id] }))
    : [{ ...rest, workspaceIds: null }];
}

const bounds = (place: GrantPlace, permissions: readonly string[]) => ({
  permissions: [...permissions],
  workspaceIds: normalizePinning(place.workspaceIds),
  projectIds: normalizePinning(place.projectIds),
  entityIds: normalizePinning(place.entityIds),
});

/** Does one of these grants give the permission everywhere in this place? */
export function heldAt(
  permission: string,
  place: GrantPlace,
  grants: readonly PlacedGrant[]
): boolean {
  return grants.some((g) =>
    scopeWithin(bounds(place, [permission]), bounds(g, g.permissions))
  );
}

const placeWithin = (inner: GrantPlace, outer: GrantPlace): boolean =>
  pinningWithin(inner.workspaceIds, outer.workspaceIds) &&
  pinningWithin(inner.projectIds, outer.projectIds) &&
  pinningWithin(inner.entityIds, outer.entityIds);

/**
 * A computer key's grants with exactly these needs added: the permission, in
 * the needed place, never the rest of a wider grant's places. A place the key
 * does not work in is left out (a raise adds permissions, never places); a
 * key that holds nothing yet takes the needs as they are.
 */
export function grantsWithNeeds(
  grants: readonly GrantInput[],
  needs: readonly HostNeed[]
): GrantInput[] {
  const out = [...grants];
  for (const need of needs) {
    if (grants.length > 0 && !grants.some((g) => placeWithin(need, g)))
      continue;
    for (const p of need.permissions) {
      if (heldAt(p, need, out)) continue;
      const same = out.findIndex(
        (g) => placeWithin(need, g) && placeWithin(g, need)
      );
      if (same >= 0) {
        const g = out[same]!;
        out[same] = { ...g, permissions: [...g.permissions, p] };
        continue;
      }
      const at = bounds(need, [p]);
      out.push({
        permissions: at.permissions,
        ...(at.workspaceIds ? { workspaceIds: at.workspaceIds } : {}),
        ...(at.projectIds ? { projectIds: at.projectIds } : {}),
        ...(at.entityIds ? { entityIds: at.entityIds } : {}),
      });
    }
  }
  return out;
}
