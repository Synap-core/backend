import { getRequestGrant } from "@synap/database";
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
 * Does the request's key grant NAME this space (a space-pinned scope holds
 * rows in it)? Stricter than {@link spacesWithinRequestGrant}, which lets
 * every id through for a grant with no space narrowing (a pod-wide read scope,
 * no grant): a door that serves a fenced key ONE space's own picture asks this,
 * so a key limited to pod-wide reads, or pinned only to projects or objects
 * (decision 51ad8d1e F3), is told what an absent space is told.
 */
export function requestGrantNamesSpace(id: string): boolean {
  return grantedWorkspaceIdsOf(getRequestGrant())?.has(id) ?? false;
}
