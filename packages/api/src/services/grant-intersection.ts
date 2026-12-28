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
import {
  agentKeyGrantPermissions,
  meetScope,
  NO_SPACE_ID,
  type GrantScope,
} from "@synap-core/types/grants";
import type { AgentLimit, KeyGrant } from "@synap/database";

export function intersectKeyGrants(
  outer: KeyGrant,
  caller: KeyGrant
): KeyGrant {
  const scopes: GrantScope[] = [];
  for (const c of caller.scopes) {
    for (const o of outer.scopes) {
      const met = meetScope(o, c);
      if (!met) continue;
      // The pod place (decision 097415a5) stands alone in its scope: met with
      // a project or object pin it is no place (`parsePlace` refuses it on
      // every check), so that overlap is left out (fail closed).
      if (
        met.workspaceIds?.includes(NO_SPACE_ID) &&
        (met.projectIds != null || met.entityIds != null)
      )
        continue;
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

/**
 * An OUTSIDE AI's grant for the Synap AI turn it starts, bounded by its ONE
 * limit (founder decision 5, 19 Dec 2026), as `readAgentLimit`
 * (`@synap/database`) reads it:
 *  - its key grant is its limit: the calling key's grant (one of the live
 *    keys that limit is made of) is kept as it is; a key with no grant takes
 *    the limit itself;
 *  - an AI HELD on its stored capabilities (a key wider than them, a legacy
 *    `*` key) until a person reviews it: its turn never reaches past those
 *    capabilities, as its own calls do not. They are read as its keys were
 *    minted from them (`agentKeyGrantPermissions`: every AI read beside the
 *    listed writes) and met with the key's grant.
 * A limit that bounds nothing leaves the key's grant as it is. Pure.
 */
export function boundByAgentLimit(
  keyGrant: KeyGrant | null,
  limit: AgentLimit
): KeyGrant | null {
  if (limit.source === "grant" && keyGrant) return keyGrant;
  const permissions =
    limit.source === "capabilities"
      ? agentKeyGrantPermissions(limit.permissions).permissions
      : [...(limit.permissions ?? [])];
  if (permissions.length === 0 || permissions.includes("*")) return keyGrant;
  const bound: KeyGrant = {
    scopes: [
      { permissions, workspaceIds: null, projectIds: null, entityIds: null },
    ],
    clientId: null,
  };
  return keyGrant ? intersectKeyGrants(bound, keyGrant) : bound;
}
