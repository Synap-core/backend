/**
 * The kind and the name a proposal is about — the ONE derivation every
 * surface reads (the title reader, the review page, Review's rows, the session
 * page). Moved from pod admin (`proposal-subject-kind.ts`) on 30 Nov 2026 so
 * the phone and the desktop read the same subject (plan 3.1).
 *
 * An entity proposal's `targetType` is the generic `entity`; the thing's own
 * kind is the profile slug its payload carries (`profileSlug`, else `type`).
 * A surface proposal is about what the reviewer will get, never the plumbing
 * word "surface": a create's body (a document, a view…), an attach's surface.
 * A package install (`capability.install`, every `market.install`) is about
 * the package it installs: its kind is the package's (a renderer pack, an
 * automation…), never the plumbing `capability` ("Install Tool").
 * Anything else keeps its `targetType`.
 */

import { SURFACE_BODIES, type SurfaceBody } from "../../surfaces/model.js";
import { surfaceObjectKind } from "../../surfaces/listing.js";

/** The profile slug a payload names (`profileSlug`, else `type`), or null. */
export function proposalProfileSlug(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const { profileSlug, type } = payload as Record<string, unknown>;
  for (const slug of [profileSlug, type]) {
    if (typeof slug === "string" && slug.trim()) return slug.trim();
  }
  return null;
}

/**
 * The kind of object a surface proposal makes or attaches: a create's body as
 * the kind its own page opens (`surfaceObjectKind`: an HTML artifact is a
 * document, a bento a view), an attach's surface type (`cell_instance` is a
 * cell). Null when the payload names neither.
 */
function surfaceSubjectKind(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const { body, surface } = payload as Record<string, unknown>;
  if (
    typeof body === "string" &&
    (SURFACE_BODIES as readonly string[]).includes(body)
  ) {
    return surfaceObjectKind(body as SurfaceBody);
  }
  const type =
    surface && typeof surface === "object"
      ? (surface as { type?: unknown }).type
      : undefined;
  if (type === "cell_instance") return "cell";
  return typeof type === "string" && type.trim() ? type : null;
}

export function proposalSubjectKind(
  p: {
    targetType: string;
    /**
     * The changed entity's own kind, when the pod read it
     * (`targetProfileSlug`): an update's payload names no kind. For a skill
     * it is the pod's `skillObjectKind` ("rule", "instruction_skill").
     */
    targetProfileSlug?: string | null;
    /** The row's `proposalType`: a package install names its package's kind. */
    proposalType?: string | null;
  },
  payload: unknown
): string {
  if (isPackageInstall(p)) {
    return packageInstallField(payload, "kind") ?? p.targetType;
  }
  if (p.targetType === "entity") {
    return (
      proposalProfileSlug(payload) ??
      nonEmpty(p.targetProfileSlug) ??
      p.targetType
    );
  }
  if (p.targetType === "skill") {
    // A rule is a skill row the pod told apart (`skillObjectKind`): its own
    // noun, never the umbrella "Tool".
    return nonEmpty(p.targetProfileSlug) ?? p.targetType;
  }
  if (p.targetType === "surface") {
    return surfaceSubjectKind(payload) ?? p.targetType;
  }
  return p.targetType;
}

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * A package install request: `market.install` files it as `capability` +
 * `capability.install` whatever the package's kind (`marketplace-install.ts`).
 */
export function isPackageInstall(p: {
  targetType?: string | null;
  proposalType?: string | null;
}): boolean {
  return (
    p.targetType === "capability" &&
    (p.proposalType === "capability.install" || p.proposalType === "install")
  );
}

/** A string field of a package install's payload (`slug`, `kind`), or null. */
function packageInstallField(payload: unknown, key: "slug" | "kind") {
  return payload && typeof payload === "object"
    ? nonEmpty((payload as Record<string, unknown>)[key])
    : null;
}

/**
 * The name of the object a proposal is about, said once on the page (its
 * title), or null when nothing names it.
 *
 *  1. A surface proposal: the payload's `name` (the body's title, the attached
 *     surface's name). Its stored `targetName` was the door's sentence until
 *     29 Nov 2026 ("Create Document "X"", wrapped again as `Create Surface
 *     "Create Document "X""`), so a row filed before then still reads right.
 *  2. The row's `targetName`.
 *  3. The name the pod resolved for the object itself (`objectRefs`, the ref
 *     whose id is the target): an automation archive carries only its id, and
 *     was titled "Untitled" while the pod knew it as "Generate report".
 *  4. Last, the payload's own `title` / `name`: what a create names the thing
 *     it makes when the row stored no name. Last, because an update's patch
 *     carries the NEW name, and the row's name is the one a reader knows.
 *     A package install stores no name when its catalog row has none (a
 *     renderer pack): its `slug` is the package's name, as the catalog
 *     spells it.
 */
export function proposalSubjectName(
  p: {
    targetType?: string | null;
    targetId?: string | null;
    targetName?: string | null;
    /** The pod's resolved refs (`proposals.get`'s `objectRefs`), unparsed. */
    objectRefs?: unknown;
    /** The row's `proposalType`: a package install is named by its slug. */
    proposalType?: string | null;
  },
  payload: unknown
): string | null {
  if (p.targetType === "surface" && payload && typeof payload === "object") {
    const named = nonEmpty((payload as { name?: unknown }).name);
    if (named) return named;
  }
  const stored = nonEmpty(p.targetName);
  if (stored) return stored;
  if (p.targetId && p.objectRefs && typeof p.objectRefs === "object") {
    for (const ref of Object.values(p.objectRefs as Record<string, unknown>)) {
      if (ref && typeof ref === "object") {
        const { id, name } = ref as { id?: unknown; name?: unknown };
        const resolved = id === p.targetId ? nonEmpty(name) : null;
        if (resolved) return resolved;
      }
    }
  }
  if (isPackageInstall(p)) return packageInstallField(payload, "slug");
  if (payload && typeof payload === "object") {
    const { title, name } = payload as { title?: unknown; name?: unknown };
    return nonEmpty(title) ?? nonEmpty(name);
  }
  return null;
}
