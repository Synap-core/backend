/**
 * The ONE write schema for a visual identity (colour slot + icon), shared by
 * every door that stores one: the project doors (tRPC `projects.create` /
 * `projects.update`, Hub `POST|PATCH /projects`) and a space's
 * `settings.identity` (tRPC `workspaces.update`, decision 8ec6b558).
 *
 * Built from the pure rules in `@synap-core/types/projects`
 * (`PROJECT_COLOR_SLOTS`, `isProjectIcon`); the type is `VisualIdentity`
 * there. Zod stays with the doors (the convention `workspaces/definition.ts`
 * states), so the types leaf stays dependency-free.
 */

import { z } from "zod";
import {
  PROJECT_COLOR_SLOTS,
  isProjectIcon,
  type VisualIdentity,
} from "@synap-core/types/projects";

/** A slot 1–12 in the identity palette (`--synap-identity-N`). */
export const colorSlotSchema = z.number().int().min(1).max(PROJECT_COLOR_SLOTS);

/** One emoji or `glyph:<lucide-name>` (`isProjectIcon`, the one parser). */
export const identityIconSchema = z
  .string()
  .refine(isProjectIcon, "icon must be one emoji or glyph:<lucide-name>");

/**
 * A space's `settings.identity`: both values optional, nothing else (a typo'd
 * key is refused, never stored as a silent no-op).
 */
export const visualIdentitySchema: z.ZodType<VisualIdentity> = z.strictObject({
  colorSlot: colorSlotSchema.optional(),
  icon: identityIconSchema.optional(),
});
