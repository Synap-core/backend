import {
  getRequestGrant,
  isFullAccessGrant,
  type KeyGrant,
} from "@synap/database";
import {
  allowedQualifiers,
  isNarrowedScope,
  patternMatches,
  QUALIFIED_GRANT_SUBJECTS,
  type GrantScope,
} from "@synap/governance-policy/grants";
import {
  isPodWideReadScope,
  spacesCoveredWhole,
} from "@synap-core/types/grants";
import { grantedWorkspaceIdsOf } from "../services/intake/capture-schema-linking.js";

/**
 * `ids` narrowed to the spaces the request's key grant lets it see
 * (`grantedWorkspaceIdsOf`): no grant, or a grant that names no space
 * narrowing (anywhere), returns `ids` unchanged, so a person's and an unfenced
 * agent's read is untouched. A grant that names spaces keeps only those; one
 * that names only projects or objects keeps none (decision 51ad8d1e F3: a
 * project pin is no space).
 *
 * For doors that REVEAL a space's own content (its brief, contract or start
 * block) through raw `db` reads the grant seam never reaches: the person's
 * floor (`getUserWorkspaceIds`) says the person may read the space, this says
 * the KEY may. Pure of the database, so the two compose: floor first, then this.
 */
export function spacesWithinRequestGrant<T extends string>(
  ids: readonly T[]
): T[] {
  const granted = grantedWorkspaceIdsOf(getRequestGrant());
  return granted ? ids.filter((id) => granted.has(id)) : [...ids];
}

/**
 * The scopes of the request's key that cover this space WHOLE:
 *  - a scope pinned to spaces only, naming it;
 *  - a scope pinned to NOTHING (`"anywhere"`: no space, project or object pin)
 *    reaches every space the person reads;
 *  - a pod-wide READ scope (`isPodWideReadScope`: no pin, only
 *    `entity.<kind>.read`, `entity.read` or `<subject>.read` of the pod-wide
 *    list: the typical agent key) reads its kinds EVERYWHERE, grant within the
 *    person's floor, so for what it reads it covers each space whole.
 * The person's own floor still bounds which spaces those are (applied by the
 * caller), and a scope only counts for the subjects its permissions name. An
 * EMPTY pin list (`workspaceIds: []`, projects, objects) is a pin to nothing,
 * as the fence reads it (`isNarrowedScope`): such a scope covers no space.
 * `null` = not narrowed (no grant, or full access). A scope pinned to an object
 * or a project covers no space whole (`spacesCoveredWhole` says `[]`). A scope
 * of another subject (a document or a capability-run grant) covers the space
 * but is no entity reach: see {@link requestGrantNamesSpace}.
 */
function scopesCoveringWhole(id: string): readonly GrantScope[] | null {
  const grant: KeyGrant | undefined = getRequestGrant();
  // No grant, or full access: not narrowed (no scope is asked to cover a space).
  if (!grant || isFullAccessGrant(grant)) return null;
  return grant.scopes.filter((scope) => {
    // An empty pin list is a pin to NOTHING (the fence's `isNarrowedScope`, the
    // read seam's `inArray(col, [])`): the scope reads nothing and covers no
    // space. (`spacesCoveredWhole` throws on an empty space list, so it is
    // never asked.)
    if (
      [scope.workspaceIds, scope.projectIds, scope.entityIds].some(
        (pin) => Array.isArray(pin) && pin.length === 0
      )
    )
      return false;
    // ONE notion of "pinned" (the fence's own): `isPodWideReadScope` reads an
    // empty list as no pin, but the fence and the read seam read `[]` as pinned
    // to NOTHING, so such a scope reads nothing and covers no space.
    if (!isNarrowedScope(scope) && isPodWideReadScope(scope)) return true;
    const whole = spacesCoveredWhole(scope);
    return whole === "anywhere" || (Array.isArray(whole) && whole.includes(id));
  });
}

/**
 * The entity kinds the request's key reads in this space, from the scopes that
 * cover it whole: `"all"`, a list, or `[]` (none). `null` = no grant (not
 * narrowed).
 */
export function requestGrantEntityKindsIn(
  id: string
): "all" | readonly string[] | null {
  const scopes = scopesCoveringWhole(id);
  if (scopes === null) return null;
  const kinds = new Set<string>();
  for (const scope of scopes) {
    const allowed = allowedQualifiers(scope, "entity", "read");
    if (allowed === "all") return "all";
    for (const k of allowed) kinds.add(k);
  }
  return [...kinds];
}

/**
 * Does the request's key grant NAME this space FOR A DIAGNOSIS? Only a scope
 * that reads entities there and covers the space whole names it: a scope pinned
 * to spaces naming it, one pinned to nothing, or a pod-wide entity READ scope
 * (every space the person reads; the person's floor is applied by the caller). Not
 * {@link spacesWithinRequestGrant} (every id passes for a grant with no space
 * narrowing, whatever it reads) and not `grantedWorkspaceIdsOf` (it names a
 * space from ANY scope, whatever its permission, and from a pinned one): the
 * door is admitted for a key that reads entities in SOME scope, so a space named
 * only by a document-read or capability-run scope, a scope that reads no entity
 * (pod-wide subjects only), or only inside an entity or project pin, must read as
 * absent. The workspaces table has no grant spec to bound the row itself, so
 * this is the whole boundary (decision 51ad8d1e F3: a project pin is no space).
 */
export function requestGrantNamesSpace(id: string): boolean {
  const kinds = requestGrantEntityKindsIn(id);
  if (kinds === null || kinds.length === 0) return false;
  // A key that can orient-pin a space also diagnoses it, by construction: the
  // list door, orient, the catalog and the contract follow
  // `spacesWithinRequestGrant`, which ignores a pod-wide read scope once
  // another scope names spaces (`grantedWorkspaceIdsOf`). Without this, a key
  // with an unpinned `entity.read` beside a space-pinned write scope would
  // diagnose every space the person reads. A no-op for a pure unpinned key
  // and for a space-pinned one.
  return spacesWithinRequestGrant([id]).length > 0;
}

/** Does the key read `subject` in this space unbounded (every kind, no pin)? */
export function requestGrantReadsWhole(id: string, subject: string): boolean {
  const scopes = scopesCoveringWhole(id);
  if (scopes === null) return true;
  return scopes.some((scope) =>
    (QUALIFIED_GRANT_SUBJECTS as readonly string[]).includes(subject)
      ? allowedQualifiers(scope, subject, "read") === "all"
      : scope.permissions.some((p) =>
          patternMatches(p, { subject, action: "read" })
        )
  );
}
