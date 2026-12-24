/**
 * A place's MARK — a project's or a space's identity, one model (founder, 6
 * Dec 2026, decision 8ec6b558: spaces get the project's look). PURE.
 *
 * The same rule `ProjectMark` (`@synap-core/web/project-mark`) draws, read
 * through the same doors so the console and the apps never disagree:
 *   - the colour is `--synap-identity-N` for the ONE slot rule
 *     (`resolveProjectColorSlot`: the stored choice, else a slot stable from
 *     the id; never written back);
 *   - the icon is the stored value read by the ONE parser
 *     (`parseProjectIcon`): an emoji, or `glyph:<lucide-name>`; none, or a
 *     malformed value, is the initials (`projectInitials`).
 *
 * pod admin does not depend on `@synap-core/web`, so this is its small twin
 * over the shared `@synap-core/types/projects` rules, never a second rule.
 */

import {
  PROJECT_COLOR_SLOTS,
  parseProjectIcon,
  projectInitials,
  resolveProjectColorSlot,
} from "@synap-core/types/projects";

export interface IdentityMarkInput {
  id: string;
  name?: string | null;
  /** Stored slot 1–12; null/absent = derived from the id. */
  colorSlot?: number | null;
  /** Stored icon: one emoji or `glyph:<lucide-name>`; null/absent = initials. */
  icon?: string | null;
}

export type IdentityMarkFace =
  | { kind: "emoji"; emoji: string; color: string; initials: string }
  | { kind: "glyph"; glyph: string; color: string; initials: string }
  | { kind: "initials"; color: string; initials: string };

/** The identity slot 1–12 of a place: the stored choice, else derived from its id. */
export function identitySlot(input: IdentityMarkInput): number {
  return resolveProjectColorSlot({
    id: input.id,
    colorSlot: input.colorSlot ?? null,
  });
}

/** The colour of a place as a CSS value: its identity token. */
export function identityColor(input: IdentityMarkInput): string {
  return `var(--synap-identity-${identitySlot(input)})`;
}

/** What a place's mark draws: its plate colour and an emoji, a glyph or its initials. */
export function identityMarkFace(input: IdentityMarkInput): IdentityMarkFace {
  const color = identityColor(input);
  const initials = projectInitials(input.name);
  const icon = parseProjectIcon(input.icon ?? null);
  if (icon?.kind === "emoji")
    return { kind: "emoji", emoji: icon.emoji, color, initials };
  if (icon?.kind === "glyph")
    return { kind: "glyph", glyph: icon.name, color, initials };
  return { kind: "initials", color, initials };
}

/**
 * The mark of a space from its `settings` (`settings.identity`, decision
 * 8ec6b558): a stored slot 1–12 and icon, else none. A hand-edited, malformed
 * value reads as none chosen (the colour derives from the id, the icon is the
 * initials), the same as `workspaces.adminOverview` answers.
 */
export function settingsIdentity(
  settings: Record<string, unknown> | null | undefined
): Pick<IdentityMarkInput, "colorSlot" | "icon"> {
  const raw = settings?.identity;
  const identity =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const slot = identity.colorSlot;
  return {
    colorSlot:
      typeof slot === "number" &&
      Number.isInteger(slot) &&
      slot >= 1 &&
      slot <= PROJECT_COLOR_SLOTS
        ? slot
        : null,
    icon: typeof identity.icon === "string" ? identity.icon : null,
  };
}
