"use client";

/**
 * The proposal header's mark: the glyph of the object the request is about
 * (`kindIcon`, the kind's own icon from the registry) with a small corner
 * badge for what approving does to it (`changeBadge`). The kind is said by
 * the glyph and the change by the badge, so the title says neither: it is the
 * verb and the object's name (founder, 29 Nov 2026, decision 7d6a2dcf). It
 * replaced one shield drawn on every proposal, which said nothing.
 *
 * The whole tile is decorative (`aria-hidden`): its words are the title's,
 * which already says the verb and names the object.
 */

import {
  Archive,
  ArrowRight,
  GitMerge,
  Pencil,
  Play,
  Plus,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { kindIcon } from "../../_lib/object/kind-icon";
import { toneMarkClass } from "../../_lib/tone";
import type { ChangeBadge, ChangeBadgeShape } from "./proposal-review-model";

const BADGE_GLYPH: Record<ChangeBadgeShape, LucideIcon> = {
  add: Plus,
  edit: Pencil,
  remove: Trash2,
  archive: Archive,
  merge: GitMerge,
  move: ArrowRight,
  run: Play,
};

export function ProposalMark({
  kind,
  badge,
}: {
  /** The kind the request is about (`proposalSubjectKind`). */
  kind: string;
  badge: ChangeBadge;
}) {
  const KindGlyph = kindIcon(kind);
  const BadgeGlyph = BADGE_GLYPH[badge.shape];
  return (
    <span
      aria-hidden
      data-proposal-mark={kind}
      data-change-badge={badge.shape}
      className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-foreground/[0.05] text-foreground/80 ring-1 ring-inset ring-foreground/10"
    >
      <KindGlyph className="h-5 w-5" strokeWidth={1.8} />
      {/* An opaque disc under the tone's film, so the corner reads on the tile. */}
      <span className="absolute -bottom-1 -right-1 flex h-5 w-5 rounded-full bg-content1">
        <span
          className={`flex h-full w-full items-center justify-center rounded-full ring-1 ring-inset ${toneMarkClass(
            badge.tone
          )}`}
        >
          <BadgeGlyph className="h-3 w-3" strokeWidth={2.4} />
        </span>
      </span>
    </span>
  );
}
