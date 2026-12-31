/**
 * The target types whose proposals are ONE person's, whatever space they are
 * filed in: the organising of their Library, and a message waiting to go out
 * from their own account. Read by the by-id gate (`proposal-visibility.ts`) and
 * its SQL twin (`scope-conditions.ts`), so the two cannot name different ones.
 */
export const PERSONAL_TARGET_TYPES = ["library", "messaging"] as const;

export function isPersonalTarget(targetType: string | null): boolean {
  return (PERSONAL_TARGET_TYPES as readonly string[]).includes(
    targetType ?? ""
  );
}
