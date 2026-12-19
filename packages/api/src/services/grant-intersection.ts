/**
 * What TWO grants both permit, as one grant: the reach of a Synap AI turn an
 * OUTSIDE AI started (founder decision 4, 19 Dec 2026: "an outside AI may run
 * a Synap AI turn, bounded by the intersection of its own grant and Synap
 * AI's").
 *
 * Each pair of scopes meets in ONE scope (`meetScope`, the grant algebra in
 * `@synap-core/types/grants`, exact with respect to `permits`), so the result
 * never permits a request either side refuses. The result keeps the caller's
 * `clientId` (attribution only; it never widens).
 *
 * No overlap: one deny-all scope (`permissions: []`): every door refuses it,
 * and nothing reads an empty grant as "no grant". Pure, no I/O.
 */
import { meetScope, type GrantScope } from "@synap-core/types/grants";
import type { KeyGrant } from "@synap/database";

export function intersectKeyGrants(
  outer: KeyGrant,
  caller: KeyGrant
): KeyGrant {
  const scopes: GrantScope[] = [];
  for (const c of caller.scopes) {
    for (const o of outer.scopes) {
      const met = meetScope(o, c);
      if (!met) continue;
      scopes.push({
        permissions: met.permissions,
        workspaceIds: met.workspaceIds,
        projectIds: met.projectIds,
        entityIds: met.entityIds,
      });
    }
  }
  return {
    scopes:
      scopes.length > 0
        ? scopes
        : [
            {
              permissions: [],
              workspaceIds: null,
              projectIds: null,
              entityIds: null,
            },
          ],
    clientId: caller.clientId ?? null,
  };
}
