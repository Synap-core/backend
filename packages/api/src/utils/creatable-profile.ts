/**
 * A kind a person creates records of: not one the pod marks
 * `hideFromCreate` (plumbing), and not a role (a role is attached to a
 * record, never created as one).
 */
export function isCreatableProfile(p: {
  uiHints?: unknown;
  profileKind?: string | null;
}): boolean {
  return (
    !(p.uiHints as Record<string, unknown> | null)?.hideFromCreate &&
    p.profileKind !== "role"
  );
}
