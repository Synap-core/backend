/**
 * PROPERTY ROLE (founder decision D1, pod session 171ed5f8, 18 Dec 2026): what
 * a property MEANS for its kind, declared once per kind so an app reads a
 * pod's data by meaning instead of by property names it would have to guess.
 * It generalizes the temporal role (decision 34706bfd) to every meaning an app
 * needs to show a record without knowing its kind in advance:
 *
 *   at | start | end | due    when the record happens (the temporal role,
 *                             `utils/temporal-role.ts`)
 *   status                    where it stands: the kind's lifecycle
 *   amount                    how much it is worth (a number)
 *   title                     what it is called, when a property names it
 *   reference                 the number people quote (an invoice or quote
 *                             reference, a file number)
 *   identifier                a stable id from outside (a registry number, a
 *                             SKU)
 *
 * ONE STORE PER MEANING, never two answers for one question:
 *  - the temporal roles stay in `profile_properties.temporal_role` (0477), the
 *    column that also feeds the index and the time window;
 *  - `status` IS the lifecycle (`profile_properties.is_lifecycle`, 0319): it is
 *    read from there and declared through the lifecycle door, never stored a
 *    second time;
 *  - the other four live in `profile_properties.semantic_role` (0551).
 *
 * At most one property per role per kind (a partial unique index per column;
 * the lifecycle's own). A link holds one role at most (the declare doors refuse
 * a second). Pure, no I/O.
 */

import { TEMPORAL_ROLES, type TemporalRole } from "./temporal-role.js";

/** The roles stored in `profile_properties.semantic_role` (0551). */
export const SEMANTIC_ROLES = [
  "amount",
  "reference",
  "title",
  "identifier",
] as const;
export type SemanticRole = (typeof SEMANTIC_ROLES)[number];

/** Every property role, in the order an app reads them. */
export const PROPERTY_ROLES = [
  ...TEMPORAL_ROLES,
  "status",
  ...SEMANTIC_ROLES,
] as const;
export type PropertyRole = (typeof PROPERTY_ROLES)[number];

// Every role is classified into exactly one store: a role added to
// PROPERTY_ROLES without a store stops the build.
type _Classified =
  Exclude<PropertyRole, TemporalRole | SemanticRole | "status"> extends never
    ? true
    : never;
const _classified: _Classified = true;
void _classified;

export function isPropertyRole(value: unknown): value is PropertyRole {
  return (
    typeof value === "string" &&
    (PROPERTY_ROLES as readonly string[]).includes(value)
  );
}

export function isSemanticRole(value: unknown): value is SemanticRole {
  return (
    typeof value === "string" &&
    (SEMANTIC_ROLES as readonly string[]).includes(value)
  );
}

/**
 * The value types a property may have to hold each role. A temporal role needs
 * a date (the declare door's own rule); the lifecycle is not judged here (its
 * own door owns it).
 */
export const SEMANTIC_ROLE_VALUE_TYPES: Readonly<
  Record<SemanticRole, readonly string[]>
> = {
  amount: ["number"],
  title: ["string"],
  reference: ["string", "number"],
  identifier: ["string", "number"],
};

/**
 * The one role a property holds for its kind, read from the three stores. The
 * lifecycle first, then the temporal role, then the semantic role: the declare
 * doors never let a link hold two, so the order only decides rows written
 * around them (a raw SQL edit).
 */
export function propertyRoleOf(link: {
  isLifecycle?: boolean | null;
  temporalRole?: string | null;
  semanticRole?: string | null;
}): PropertyRole | null {
  if (link.isLifecycle === true) return "status";
  if (
    typeof link.temporalRole === "string" &&
    (TEMPORAL_ROLES as readonly string[]).includes(link.temporalRole)
  ) {
    return link.temporalRole as TemporalRole;
  }
  return isSemanticRole(link.semanticRole) ? link.semanticRole : null;
}
