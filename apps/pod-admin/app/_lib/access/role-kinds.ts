/**
 * A role's rights by KIND (team roles, 29 Dec 2026; design: pod document
 * 0c7c93e2): the rows of the role page's grid, kinds × See · Create ·
 * Change · Delete. Each cell is one permission of the grant grammar,
 * `entity.<kind>.<read|create|update|delete>`, read by the grant algebra
 * (`covers`), never guessed from the spelling: a role that holds
 * `entity.*.read` sees every kind, so every kind's See cell is on.
 *
 * Turning a cell OFF that a wider line of the role covers narrows that line
 * to the kinds that remain (`entity.*.read` → one line per other kind), the
 * way the area levels narrow. A line this file cannot narrow (`*`, a line of
 * another subject) leaves the cell LOCKED: drawn on, never a control that
 * does nothing. Pure: no I/O.
 */

import { covers, parsePermission } from "@synap-core/types/grants";

/** The four columns, in the order they are drawn. */
export const KIND_ACTIONS = ["read", "create", "update", "delete"] as const;
export type KindAction = (typeof KIND_ACTIONS)[number];

/** The permission one cell stands for. */
export function cellPermission(slug: string, action: KindAction): string {
  return `entity.${slug}.${action}`;
}

/** What a cell shows: off, on, or on from a line this page cannot narrow. */
export type KindCell = "off" | "on" | "locked";

/** The role's lines that cover this cell. */
function coveringLines(
  permissions: readonly string[],
  target: string
): string[] {
  return permissions.filter((p) => covers(p, target));
}

/**
 * Can this line be narrowed by one kind? Only the lines of the `entity`
 * subject: a pattern with any kind (`entity.read`, `entity.*.read`,
 * `entity.*`) or one kind (`entity.note`, `entity.note.read`).
 */
function narrowable(line: string): string[] | null {
  let segs: string[];
  try {
    segs = parsePermission(line);
  } catch {
    return null;
  }
  return segs[0] === "entity" && segs.length >= 2 && segs.length <= 3
    ? segs
    : null;
}

export function kindCell(
  permissions: readonly string[],
  slug: string,
  action: KindAction
): KindCell {
  const lines = coveringLines(permissions, cellPermission(slug, action));
  if (lines.length === 0) return "off";
  return lines.every((l) => narrowable(l) !== null) ? "on" : "locked";
}

/**
 * The role's permissions with one cell turned on or off. `kinds` is every
 * kind slug of the pod: a line that covered many kinds is rewritten as the
 * kinds that remain (a kind made later is not named by the rewrite: a role
 * that narrows names the kinds it reads).
 */
export function setKindCell(
  permissions: readonly string[],
  kinds: readonly string[],
  slug: string,
  action: KindAction,
  on: boolean
): string[] {
  const target = cellPermission(slug, action);
  const covering = coveringLines(permissions, target);
  if (on)
    return covering.length > 0 ? [...permissions] : [...permissions, target];
  const out: string[] = [];
  for (const line of permissions) {
    if (!covering.includes(line)) {
      out.push(line);
      continue;
    }
    const segs = narrowable(line);
    // A line that cannot be narrowed is kept: the cell was locked.
    if (!segs) {
      out.push(line);
      continue;
    }
    const kind = segs[1];
    const only = segs.length === 3 && segs[2] !== "*" ? segs[2] : null;
    const actions: string[] = only ? [only] : [...KIND_ACTIONS];
    const slugs = kind === "*" ? kinds : [kind!];
    for (const k of slugs) {
      for (const a of actions) {
        if (k === slug && a === action) continue;
        out.push(`entity.${k}.${a}`);
      }
    }
  }
  return [...new Set(out)];
}
