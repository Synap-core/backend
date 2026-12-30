/**
 * Renderer CONTENT TYPES: what a renderer pack can draw, named by the keys
 * of its `defaults` (decision d69849d3, plan a12d63d3 §3). One list, read by
 * every place that asks "which pack draws this?": the pod's per-type pack
 * choices (`renderers.setChoices`, lane packs-backend), the one resolution's
 * fallback (pack for the type, then the default pack), Building blocks › Renderers'
 * "Who draws what", and the local pack's per-type use in a browser
 * (`local-pack.ts`).
 *
 *   document        a text document (the pack's live editor)
 *   slides          a page made as slides, edited by hand (contract 66)
 *   page            a page made from a document, edited by hand (contract 72)
 *   entity-card     a record's card
 *   entity-detail   a record's page
 *   playbook, automation, run
 *                   an engine object's page (`ENGINE_PAGE_DEFAULT_SLOTS`)
 *   command-bar     a slot of the host itself (`HOST_SLOT_DEFAULT_SLOTS`)
 *   views.<type>    a saved view of that type (`views.table`, `views.calendar`…)
 *
 * The single keys are DERIVED from `RendererBundleDefaults`: a key added to
 * the defaults that this list does not classify fails the build (the floor
 * below). A pack draws a type only when its `defaults` declare it
 * (`packContentTypes`): the per-type choice reads nothing else (rule
 * `renderer-work`).
 *
 * LEAF: type-only imports outside `renderables`.
 */

import type { RendererSubject } from "../renderer-resolution/index.js";
import {
  ENGINE_PAGE_DEFAULT_SLOTS,
  HOST_SLOT_DEFAULT_SLOTS,
  type RendererBundleDefaults,
} from "./renderer-bundle.js";

/** Every content type with one cell per pack (every `defaults` key but `views`). */
export const RENDERER_SINGLE_CONTENT_TYPES = [
  "document",
  "slides",
  "page",
  "entity-card",
  "entity-detail",
  ...ENGINE_PAGE_DEFAULT_SLOTS,
  ...HOST_SLOT_DEFAULT_SLOTS,
] as const satisfies ReadonlyArray<
  Exclude<keyof RendererBundleDefaults, "views">
>;

// The floor: every single key of the defaults is a content type. A new key
// in `RendererBundleDefaults` that the list above lacks makes `_Classified`
// `never`, and this line stops the build.
type _Classified =
  Exclude<
    keyof RendererBundleDefaults,
    "views"
  > extends (typeof RENDERER_SINGLE_CONTENT_TYPES)[number]
    ? true
    : never;
const _classified: _Classified = true;
void _classified;

/** The prefix of a view type's content type (`views.table`). */
export const RENDERER_VIEW_CONTENT_TYPE_PREFIX = "views." as const;

export type RendererSingleContentType =
  (typeof RENDERER_SINGLE_CONTENT_TYPES)[number];
export type RendererViewContentType =
  `${typeof RENDERER_VIEW_CONTENT_TYPE_PREFIX}${string}`;
/** What a pack can draw: a single key of its defaults, or `views.<type>`. */
export type RendererContentType =
  RendererSingleContentType | RendererViewContentType;

/**
 * The content types with one cell per pack, in display order. A view
 * type's content type is `views.<type>` (`viewContentType`), one per view
 * type a pack declares.
 */
export const RENDERER_CONTENT_TYPES: readonly RendererSingleContentType[] =
  RENDERER_SINGLE_CONTENT_TYPES;

/** `table` → `views.table`. */
export function viewContentType(viewType: string): RendererViewContentType {
  return `${RENDERER_VIEW_CONTENT_TYPE_PREFIX}${viewType}`;
}

/** Whether a string names a content type (a single key, or `views.<non-empty>`). */
export function isRendererContentType(
  value: unknown
): value is RendererContentType {
  if (typeof value !== "string") return false;
  if (value.startsWith(RENDERER_VIEW_CONTENT_TYPE_PREFIX)) {
    return value.length > RENDERER_VIEW_CONTENT_TYPE_PREFIX.length;
  }
  return (RENDERER_SINGLE_CONTENT_TYPES as readonly string[]).includes(value);
}

/**
 * Every content type a pack's `defaults` declares (a key with a cell),
 * single keys in `RENDERER_CONTENT_TYPES` order, then `views.<type>` sorted.
 */
export function packContentTypes(
  defaults: RendererBundleDefaults
): RendererContentType[] {
  const singles = RENDERER_SINGLE_CONTENT_TYPES.filter(
    (type) => typeof defaults[type] === "string" && defaults[type] !== ""
  );
  const views = Object.entries(defaults.views ?? {})
    .filter(([, key]) => typeof key === "string" && key !== "")
    .map(([type]) => viewContentType(type))
    .sort();
  return [...singles, ...views];
}

/** The cell key a pack's `defaults` declare for a content type, or undefined. */
export function packCellForContentType(
  defaults: RendererBundleDefaults,
  contentType: string
): string | undefined {
  if (contentType.startsWith(RENDERER_VIEW_CONTENT_TYPE_PREFIX)) {
    const type = contentType.slice(RENDERER_VIEW_CONTENT_TYPE_PREFIX.length);
    return type ? defaults.views?.[type] || undefined : undefined;
  }
  if (
    !(RENDERER_SINGLE_CONTENT_TYPES as readonly string[]).includes(contentType)
  )
    return undefined;
  return defaults[contentType as RendererSingleContentType] || undefined;
}

/**
 * The content type a subject is drawn as: a view's `views.<type>`, a
 * document's `document` (slides or a page edited by hand: `slides`, `page`), a record's slot, an engine page's kind. Null when
 * no pack draws it by type: a Home (decision 544dfb81, never drawn by
 * default) and a capability's page (no pack default exists for it).
 */
export function subjectContentType(
  subject: RendererSubject
): RendererContentType | null {
  switch (subject.kind) {
    case "view":
      return viewContentType(subject.viewType);
    case "document":
      return subject.edits ?? "document";
    case "entity":
      return subject.slot;
    case "engine":
      return (ENGINE_PAGE_DEFAULT_SLOTS as readonly string[]).includes(
        subject.objectKind
      )
        ? (subject.objectKind as RendererSingleContentType)
        : null;
    case "host-slot":
      return (HOST_SLOT_DEFAULT_SLOTS as readonly string[]).includes(
        subject.slot
      )
        ? (subject.slot as RendererSingleContentType)
        : null;
    case "home":
      return null;
  }
}
