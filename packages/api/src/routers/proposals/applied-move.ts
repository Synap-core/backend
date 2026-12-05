/**
 * What an approved status move REALLY moved (founder, 4 Dec 2026): since an
 * approval applies from where the thing stands when it moved forward, and
 * "Stop at" takes only part of a path, the filed belief (`expectedFrom` →
 * `to`) is no longer what changed. The `entity/transition` executor stamps
 * the real range on the approved row (`proposals.data.appliedMove`); Undo
 * (`revert.ts`) moves back over exactly that range. A row approved before the
 * stamp existed has none: the filed move is what changed.
 */

/** `proposals.data` key: `{ from, to }` of the move an approval applied. */
export const APPLIED_MOVE_KEY = "appliedMove" as const;

/** The stamped range on a stored proposal, or null. Pure. */
export function readAppliedMove(
  data: unknown
): { from: string | null; to: string } | null {
  if (!data || typeof data !== "object") return null;
  const raw = (data as Record<string, unknown>)[APPLIED_MOVE_KEY];
  if (!raw || typeof raw !== "object") return null;
  const { from, to } = raw as Record<string, unknown>;
  if (typeof to !== "string") return null;
  return { from: typeof from === "string" ? from : null, to };
}
