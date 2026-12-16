/**
 * Renderer PACKS (decision d69849d3, plan a12d63d3 §3): a pod holds several
 * renderer bundles ("packs"); one is the DEFAULT pack and any content type
 * (`content-types.ts`) may be drawn by another pack that covers it, chosen
 * pod-wide (a person's own choices come later, scope `user`).
 *
 * Who draws an object: its own choice (a view's bound cell, a record's or a
 * kind's look: `resolveObjectRenderer`, `@synap-core/types/renderer-resolution`)
 * → the pod's pack for its type → the default pack (`effectiveDefaultPack`:
 * the chosen one, else the oldest install, so a pod with one pack and no
 * choice draws as every pod before packs) → the basic look. The pack rungs are `resolvePackFallback` below: its answer IS a
 * pack-drawn host's `localFallback`, the one rung `resolveObjectRenderer`
 * leaves to the host. The resolution module imports nothing (the leaf rule,
 * `renderables.test.ts`), so the walk lives here, beside the choices it reads;
 * the shared cases that carry `packs` (`RENDERER_RESOLUTION_CASES`) pin it.
 *
 * Stored in `renderer_pack_choices` (`*` = the default pack), never as
 * `renderer_bindings` rows: a binding would beat the desktop's adapters.
 *
 * LEAF module (renderables): no zod, no drizzle, no React; type-only imports
 * outside the folder.
 */

import type {
  InstalledRenderer,
  RendererCellRef,
} from "../renderer-resolution/index.js";
import type { RendererBundleDefaults } from "./renderer-bundle.js";
import {
  isRendererContentType,
  packCellForContentType,
  type RendererContentType,
} from "./content-types.js";

/** The stored `content_type` of the default pack's choice. */
export const RENDERER_DEFAULT_PACK_CHOICE = "*" as const;

/**
 * The pod's pack choices: the default pack, and a pack per content type.
 * `default: null` = none chosen (a pod with one pack draws with it).
 */
export interface RendererPackChoices {
  default: string | null;
  types: Partial<Record<RendererContentType, string>>;
}

/** No choice at all. */
export const NO_RENDERER_PACK_CHOICES: RendererPackChoices = Object.freeze({
  default: null,
  types: Object.freeze({}),
}) as RendererPackChoices;

/** The part of a pack the choices and the walk read: its slug and its defaults. */
export interface RendererPackDefaultsView {
  slug: string;
  /** By the pack's cell KEY; the cell is `cell:<slug>:<key>`. */
  defaults: RendererBundleDefaults;
}

/** A pack cell's type key, from the pack's slug and the cell's key. */
export function rendererPackCellTypeKey(slug: string, key: string): string {
  return `cell:${slug}:${key}`;
}

/** One problem with a requested set of choices: which entry and why. */
export interface RendererPackChoiceProblem {
  /** `default`, or the content type. */
  path: string;
  message: string;
}

/**
 * Check a requested set of choices against the installed packs: every named
 * pack is installed, the default pack is any installed pack, and a pack
 * chosen for a content type covers it (its `defaults` declare it,
 * `packCellForContentType`). Pure: the write door calls it inside its
 * transaction. Empty = valid.
 */
export function rendererPackChoiceProblems(
  choices: RendererPackChoices,
  packs: readonly RendererPackDefaultsView[]
): RendererPackChoiceProblem[] {
  const bySlug = new Map(packs.map((p) => [p.slug, p]));
  const problems: RendererPackChoiceProblem[] = [];
  if (choices.default !== null && !bySlug.has(choices.default)) {
    problems.push({
      path: "default",
      message: `"${choices.default}" is not a renderer pack installed on this pod.`,
    });
  }
  for (const [type, slug] of Object.entries(choices.types)) {
    if (!isRendererContentType(type)) {
      problems.push({
        path: type,
        message: `"${type}" is not a content type a pack can draw.`,
      });
      continue;
    }
    if (typeof slug !== "string") continue;
    const pack = bySlug.get(slug);
    if (!pack) {
      problems.push({
        path: type,
        message: `"${slug}" is not a renderer pack installed on this pod.`,
      });
    } else if (packCellForContentType(pack.defaults, type) === undefined) {
      problems.push({
        path: type,
        message: `The pack "${slug}" does not draw ${type}: its defaults do not declare it.`,
      });
    }
  }
  return problems;
}

/**
 * THE pod's default pack: the ONE rule every surface reads (the API's
 * `renderers.status` legacy fields and host modules, pod admin's "Default"
 * mark, and the walk below), so what is marked Default is what draws:
 *   1. the chosen default (`choices.default`), when it is installed;
 *   2. else the OLDEST install (`packs` is oldest install first, as
 *      `renderers.status` returns them): the only pack on a pod with one,
 *      and on a pod with two or more and no default row (which the API's
 *      install invariant prevents) the pack the pod drew with first.
 * Null only when no pack is installed.
 */
export function effectiveDefaultPack<P extends { slug: string }>(
  packs: readonly P[],
  choices: RendererPackChoices | null | undefined
): P | null {
  const chosen = choices?.default;
  return (
    (chosen ? packs.find((p) => p.slug === chosen) : undefined) ??
    packs[0] ??
    null
  );
}

/** Which rung of the pack walk answered. */
export type PackFallbackVia = "type-choice" | "default-pack" | "only-pack";

export interface PackFallback {
  ref: RendererCellRef;
  /** The pack that draws it. */
  pack: string;
  via: PackFallbackVia;
}

export interface ResolvePackFallbackInput {
  /** `subjectContentType(subject)`; null = no pack draws it. */
  contentType: RendererContentType | null;
  /** The packs installed on the pod (`renderers.status` `packs`). */
  packs: readonly RendererPackDefaultsView[];
  /** The pod's choices (`renderers.status` `choices`); absent = none. */
  choices?: RendererPackChoices | null;
  /** Whether a cell is installed (its type key), as the host's registry knows it. */
  installed: (key: string) => InstalledRenderer | undefined;
}

/**
 * The cell a host that draws through packs falls back to (plan a12d63d3 §3):
 *   1. the pack chosen for the content type, when it is installed and its
 *      `defaults` name an installed cell for it;
 *   2. the DEFAULT pack (`effectiveDefaultPack`, the one rule), the same
 *      way: on a pod with one pack and no choice that is the only pack
 *      (`via: "only-pack"`), so it draws as every pod did before packs;
 *   3. nothing (the host's basic look).
 * A chosen pack that was removed, or that lacks the cell, falls to the next
 * rung; never an error. The answer is the host's `localFallback`.
 */
export function resolvePackFallback(
  input: ResolvePackFallbackInput
): PackFallback | null {
  const { contentType, packs, installed } = input;
  if (contentType === null) return null;
  const choices = input.choices ?? null;
  const drawWith = (
    slug: string | null | undefined,
    via: PackFallbackVia
  ): PackFallback | null => {
    if (!slug) return null;
    const pack = packs.find((p) => p.slug === slug);
    if (!pack) return null;
    const key = packCellForContentType(pack.defaults, contentType);
    if (!key) return null;
    const cellKey = rendererPackCellTypeKey(pack.slug, key);
    if (!installed(cellKey)) return null;
    return { ref: { kind: "cell", cellKey, props: {} }, pack: pack.slug, via };
  };
  const def = effectiveDefaultPack(packs, choices);
  return (
    drawWith(choices?.types[contentType], "type-choice") ??
    drawWith(
      def?.slug,
      packs.length === 1 && def?.slug !== choices?.default
        ? "only-pack"
        : "default-pack"
    )
  );
}
