/**
 * An access request — a refusal turned into ONE request that widens the
 * holder's EXISTING key (Access in pod admin P3, design 8a6437cb §5, founder
 * decision 3 of 29 Nov 2026).
 *
 * A request names grant-grammar permissions (`agent.read`, `tool.read`), the
 * ones its key was refused. This module says, purely:
 *  - which permissions a request may carry (`normalizeRequestPermissions`):
 *    valid patterns, never full access, at most {@link REQUEST_PERMISSIONS_MAX};
 *  - each one as a line: its area and the level it needs (`requestLines`),
 *    and the levels per area (`requestedAreaLevels`);
 *  - which of them a permission list already holds (`missingPermissions`);
 *  - the key's grants with them added (`grantsWithPermissions`), the one
 *    widening Allow applies: the same grants, the same places, these added;
 *  - the title it reads as ("needs to see …" or "needs to change …").
 *
 * Pure and dependency-free: the pod (filing, Allow), pod admin (the Review
 * page and "Refused lately") and the CLI read the same rules.
 */

import { covers } from "./algebra.js";
import {
  ACCESS_AREAS,
  areaOfSubject,
  levelAbove,
  maxLevel,
  type AccessAreaId,
  type AreaLevel,
} from "./access-areas.js";
import { normalizeGrantPermissions } from "./draft.js";
import { parsePermission } from "./grammar.js";
import { isDecisionPermission, permissionParts } from "./permission-label.js";

/** The most permissions one request carries (a refusal names one or two). */
export const REQUEST_PERMISSIONS_MAX = 32;

/**
 * The permissions a request may carry: valid grant patterns, spelled
 * canonically, deduplicated (a pattern another covers is dropped), sorted.
 * Full access (`*`, or a pattern on every subject) is never requested: it is
 * a decision the person takes on the key's own page.
 */
export function normalizeRequestPermissions(
  permissions: readonly string[]
): string[] {
  const valid: string[] = [];
  for (const raw of permissions) {
    if (typeof raw !== "string") continue;
    const p = raw.trim();
    if (!p) continue;
    let segs: string[];
    try {
      segs = parsePermission(p);
    } catch {
      continue;
    }
    if (segs[0] === "*" || segs.length === 0) continue;
    valid.push(p);
  }
  return normalizeGrantPermissions(valid)
    .filter((p) => {
      try {
        parsePermission(p);
        return true;
      } catch {
        return false;
      }
    })
    .sort()
    .slice(0, REQUEST_PERMISSIONS_MAX);
}

/** A stable key for one permission set (sorted, comma-joined). */
export function requestPermissionsKey(permissions: readonly string[]): string {
  return [...new Set(permissions)].sort().join(",");
}

/** One requested permission, as the Review page and "Refused lately" draw it. */
export interface RequestLine {
  readonly permission: string;
  /** The area it belongs to; null = a subject no area names. */
  readonly area: AccessAreaId | null;
  /** The level it needs in that area: see (a read), change, full (delete, a gate verb). */
  readonly level: Exclude<AreaLevel, "none">;
  /** Its subject and kind, for a surface to name ("Agents", "Notes"). */
  readonly subject: string;
  readonly kind: string | null;
}

/** The level one permission needs in its area. */
export function permissionLevel(
  permission: string
): Exclude<AreaLevel, "none"> {
  const { action } = permissionParts(permission);
  if (action === "read") return "see";
  if (
    action === null ||
    action === "delete" ||
    isDecisionPermission(permission)
  )
    return "full";
  return "change";
}

/** Each permission as a line, in area order then permission order. */
export function requestLines(permissions: readonly string[]): RequestLine[] {
  const order = (a: AccessAreaId | null) =>
    a === null
      ? ACCESS_AREAS.length
      : ACCESS_AREAS.findIndex((x) => x.id === a);
  return normalizeRequestPermissions(permissions)
    .map((permission): RequestLine => {
      const { subject, kind } = permissionParts(permission);
      return {
        permission,
        area: areaOfSubject(subject),
        level: permissionLevel(permission),
        subject,
        kind,
      };
    })
    .sort(
      (a, b) =>
        order(a.area) - order(b.area) ||
        a.permission.localeCompare(b.permission)
    );
}

/** The highest level a request needs, per area it touches. */
export function requestedAreaLevels(
  permissions: readonly string[]
): Partial<Record<AccessAreaId, AreaLevel>> {
  const out: Partial<Record<AccessAreaId, AreaLevel>> = {};
  for (const line of requestLines(permissions)) {
    if (!line.area) continue;
    out[line.area] = maxLevel(out[line.area] ?? "none", line.level);
  }
  return out;
}

/** The areas where `wanted` is above `current` — what Allow would raise. */
export function levelsAbove(
  wanted: Partial<Record<AccessAreaId, AreaLevel>>,
  current: Partial<Record<AccessAreaId, AreaLevel>>
): Partial<Record<AccessAreaId, AreaLevel>> {
  const out: Partial<Record<AccessAreaId, AreaLevel>> = {};
  for (const a of ACCESS_AREAS) {
    const w = wanted[a.id];
    if (w && levelAbove(w, current[a.id] ?? "none")) out[a.id] = w;
  }
  return out;
}

const holds = (held: readonly string[], p: string) =>
  held.some((h) => {
    try {
      return covers(h, p);
    } catch {
      return false;
    }
  });

/** The requested permissions `held` does NOT already cover. */
export function missingPermissions(
  requested: readonly string[],
  held: readonly string[]
): string[] {
  return normalizeRequestPermissions(requested).filter((p) => !holds(held, p));
}

/**
 * A key's grants with `add` added to each one: the same grants, each in the
 * same places, with these permissions too. A key that holds no grant yet
 * gets one grant with no narrowing. What Allow writes (decision 3: the
 * EXISTING key widens, no new key). The grant's own patterns are kept as
 * they are spelled; only what it does not cover yet is appended.
 */
export function grantsWithPermissions<
  G extends { permissions: readonly string[] },
>(
  grants: readonly G[],
  add: readonly string[]
): Array<G | { permissions: string[] }> {
  const extra = normalizeRequestPermissions(add);
  if (grants.length === 0) return [{ permissions: extra }];
  return grants.map((g) => ({
    ...g,
    permissions: [
      ...g.permissions,
      ...extra.filter((p) => !holds(g.permissions, p)),
    ],
  }));
}

/**
 * Which title a request reads as: "needs to see …" when every line is a
 * read, else "needs to change …" (design copy `access.request.title.*`).
 */
export function accessRequestTitleKey(
  permissions: readonly string[]
): "see" | "change" {
  return requestLines(permissions).every((l) => l.level === "see")
    ? "see"
    : "change";
}
