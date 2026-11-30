/**
 * Display › Attached surfaces — PURE: `surfaces.listAttached` rows in, list
 * rows out.
 *
 * Each row is ONE object opened on its own surface: "Acme Corp → Q4 investor
 * update", what the object is, what the surface is, its space, the slot it
 * fills and who attached it. Everything named is a door: the row opens the
 * object ON that surface (`/open/<kind>/<id>?surface=<id>`, the same address
 * the object's own Surfaces list gives), the object opens its own page.
 *
 * The list is the caller's spaces, not the whole pod (`surfaces.listAttached`
 * reads through the access layer; finding 3dfff220). An object or surface
 * with no name (deleted, the edge stayed, or not readable by the caller) is
 * still listed and said so: Detach is not offered for it, since the detach
 * door checks both ends and would refuse.
 */

import {
  isOpenableAnchorKind,
  surfaceBodyLabel,
  surfaceObjectKind,
  type AnchorKind,
  type SurfaceBody,
  type SurfaceRef,
} from "@synap-core/types/surfaces";
import { humanizeToken, resolveObjectNoun } from "@synap-core/types/vocabulary";
import type { Locale } from "@synap-core/types/i18n";
import { surfacePagePath } from "../../../../_lib/object/surfaces-model";

/** One row of `surfaces.listAttached` (the door's lean shape). */
export interface PodAttachedRowLike {
  linkId: string;
  anchor: {
    kind: AnchorKind;
    id: string;
    title: string | null;
    entityKind: string | null;
  };
  surface: {
    type: SurfaceRef["type"];
    id: string;
    body: SurfaceBody | null;
    title: string | null;
  };
  slot: string | null;
  workspaceId: string | null;
  attachedBy: { id: string; name: string | null } | null;
  attachedAt: string;
}

export interface AttachedListRow {
  key: string;
  objectName: string | null;
  surfaceName: string | null;
  /** What the object is (Company, Project…), from the vocabulary. */
  objectNoun: string;
  /** What the surface is (HTML artifact, Bento, Cell…); null = gone. */
  surfaceNoun: string | null;
  spaceName: string | null;
  slot: string | null;
  attachedBy: string | null;
  /** The object opened on this surface; null when the surface is gone. */
  openHref: string | null;
  /** The object's own page; null when the object is gone or has none here. */
  objectHref: string | null;
  /** What Detach takes off, or null when it cannot (an end is gone). */
  detach: {
    anchor: { kind: AnchorKind; id: string };
    surface: SurfaceRef;
  } | null;
}

/** The noun of the object an attachment hangs on. */
export function objectNounOf(
  anchor: PodAttachedRowLike["anchor"],
  locale?: Locale
): string {
  if (anchor.kind === "entity" && anchor.entityKind) {
    return resolveObjectNoun(anchor.entityKind, locale);
  }
  return resolveObjectNoun(anchor.kind, locale);
}

/** A slot, as a word: Detail, Card, or the slot's own name made readable. */
export function slotWord(
  slot: string | null,
  words: { detail: string; card: string }
): string | null {
  if (!slot) return null;
  if (slot === "detail") return words.detail;
  if (slot === "card") return words.card;
  return humanizeToken(slot);
}

export function attachedListRows(
  rows: readonly PodAttachedRowLike[],
  spaceNames: ReadonlyMap<string, string>,
  objectPage: (kind: string, id: string) => string | null,
  locale?: Locale
): AttachedListRow[] {
  return rows.map((r) => {
    const objectGone = r.anchor.title === null;
    const surfaceGone = r.surface.body === null;
    const openHref = surfaceGone
      ? null
      : isOpenableAnchorKind(r.anchor.kind) && !objectGone
        ? surfacePagePath(r.anchor, r.surface.id)
        : objectPage(surfaceObjectKind(r.surface.body!), r.surface.id);
    return {
      key: r.linkId,
      objectName: objectGone ? null : r.anchor.title!.trim(),
      surfaceName: surfaceGone ? null : (r.surface.title ?? "").trim(),
      objectNoun: objectNounOf(r.anchor, locale),
      surfaceNoun: surfaceGone
        ? null
        : surfaceBodyLabel(r.surface.body!, locale),
      spaceName: r.workspaceId ? (spaceNames.get(r.workspaceId) ?? null) : null,
      slot: r.slot,
      attachedBy: r.attachedBy?.name ?? null,
      openHref,
      objectHref: objectGone ? null : objectPage(r.anchor.kind, r.anchor.id),
      detach:
        objectGone || surfaceGone
          ? null
          : {
              anchor: { kind: r.anchor.kind, id: r.anchor.id },
              surface: { type: r.surface.type, id: r.surface.id },
            },
    };
  });
}
