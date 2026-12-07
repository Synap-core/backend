/**
 * A VISUAL IDENTITY — a colour slot and a mark, the project model, shared.
 *
 * A project stores its identity in two columns (`projects.color_slot`,
 * `projects.icon`); a space stores the SAME two values in
 * `workspaces.settings.identity` (founder, 6 Dec 2026, decision 8ec6b558:
 * spaces get the same visual identity model as projects). One shape, one rule
 * per value: the slot is `isProjectColorSlot`, the icon is `isProjectIcon`.
 * The write doors validate with the shared Zod schema built from those two
 * (`packages/api/src/schemas/visual-identity.ts`); this file is the type and
 * the tolerant read.
 *
 * Absent = not chosen: a surface then derives the slot from the id
 * (`resolveProjectColorSlot`) and draws the initials, never writing back.
 *
 * Pure and dependency-free, like the rest of this folder.
 */

import { isProjectColorSlot } from "./color-slot.js";
import { isProjectIcon } from "./icon.js";

export interface VisualIdentity {
  /** A slot 1–12 in the identity palette; absent = derived from the id. */
  colorSlot?: number;
  /** One emoji or `glyph:<lucide-name>`; absent = the initials. */
  icon?: string;
}

/**
 * A stored identity, read: each valid value kept, a malformed one dropped
 * (a reader never meets a third shape, even from a hand-edited row). Anything
 * that is not an object reads as `{}` (nothing chosen).
 */
export function readVisualIdentity(value: unknown): VisualIdentity {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const raw = value as Record<string, unknown>;
  const out: VisualIdentity = {};
  if (isProjectColorSlot(raw.colorSlot)) out.colorSlot = raw.colorSlot;
  if (isProjectIcon(raw.icon)) out.icon = raw.icon;
  return out;
}
