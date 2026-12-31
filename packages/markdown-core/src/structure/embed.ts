/**
 * An object of the pod placed on a page or a slide, and what is kept of a
 * thing this version does not know.
 *
 * A PLACED OBJECT is its reference (which view, which item) apart from its
 * look (where it stands, how large). The reference is what an embed of the
 * document says, so `embedOf` hands it to `serializeEmbed` with nothing to
 * convert: what a person places here can be written in the document later
 * (founder, 31 Dec 2026: a page or a deck is a view of its document).
 *
 * WHAT READERS SEE is a title and nothing else (`../made-page/shown-views.ts`).
 */

import type { EmbedInput } from "../embeds.js";
import { UUID_SOURCE } from "../object-id-pattern.js";
import { slotHtml } from "../made-page/shown-views.js";
import { fail, record, words, type Raw } from "./read.js";

interface Titled {
  /** The object's own name, for the person who edits. */
  name: string;
  /** What readers see instead of its name; empty = its name. */
  caption: string;
}
export interface PlacedView extends Titled {
  kind: "view";
  viewId: string;
}
/** A record of the pod: a person, a task, a note, whatever its kind. */
export interface PlacedItem extends Titled {
  kind: "item";
  entityId: string;
}
export type PlacedEmbed = PlacedView | PlacedItem;

export const EMBED_FIELDS = {
  view: ["viewId", "name", "caption"],
  item: ["entityId", "name", "caption"],
} as const;

const UUID = new RegExp(`^${UUID_SOURCE}$`, "i");
export const readUuid = (value: unknown, what: string): string =>
  typeof value === "string"
    ? value.toLowerCase()
    : fail(`${what} has no usable id.`);

const titled = (b: Raw, what: string): Titled => ({
  name: words(b.name, `${what}'s name`, 500),
  caption: words(b.caption, `${what}'s title`, 500),
});
export const readView = (b: Raw): PlacedView => ({
  kind: "view",
  viewId: readUuid(b.viewId, "A view"),
  ...titled(b, "A view"),
});
export const readItem = (b: Raw): PlacedItem => ({
  kind: "item",
  entityId: readUuid(b.entityId, "An item"),
  ...titled(b, "An item"),
});

/** What readers see of a placed object. */
export const embedTitle = (o: Titled): string => o.caption.trim() || o.name;

/** The embed of the document a placed object is; null for anything else. */
export function embedOf(o: PlacedEmbed | { kind: string }): EmbedInput | null {
  if (o.kind === "view" && "viewId" in o)
    return { directive: "synap-view", ref: { viewId: o.viewId } };
  if (o.kind === "item" && "entityId" in o)
    return { directive: "synap-entity", ref: { entityId: o.entityId } };
  return null;
}

const WORDS = {
  en: {
    shown: "Shown in Synap",
    kept: "Not shown in this version of Synap",
  },
  fr: {
    shown: "Visible dans Synap",
    kept: "Non affiché dans cette version de Synap",
  },
} as const;
export type EmbedLanguage = keyof typeof WORDS;

/** A placed object, printed. `slot`: the name of its block or its object. */
export const embedHtml = (
  slot: string,
  o: PlacedEmbed,
  lang: EmbedLanguage
): string =>
  `${slotHtml(o.kind, slot, embedTitle(o), WORDS[lang].shown)}<!--${JSON.stringify(embedOf(o)?.ref)}-->`;

// ---------------------------------------------------------------------------
// What this version does not know
// ---------------------------------------------------------------------------

/**
 * A thing of a kind this version does not know, placed by a newer one. It is
 * kept word for word in `was`, where nothing prints it, reads it or asks for
 * it; it can still be moved, sized and removed. A version that knows its kind
 * reads it as what it is (`knownOf`), where it stands now.
 */
export interface Kept {
  kind: "unknown";
  /** Its own fields, its kind among them; never where it stands. */
  was: Raw;
}

export const keptHtml = (lang: EmbedLanguage): string =>
  `<div class="kept">${WORDS[lang].kept}</div>`;

const KIND = /^[a-z][a-z0-9-]{0,39}$/;

/**
 * What a raw thing is: `kind` when this version knows it, with its fields,
 * else null; and `kept`, what to keep of it if it cannot be read as that.
 * `kept` is null for a thing that says it is of a known kind itself: that one
 * is read strictly, and what is wrong with it is said.
 */
export function kindOf<K extends string>(
  raw: unknown,
  what: string,
  placed: readonly string[],
  known: readonly K[]
): { kind: K | null; fields: Raw; kept: Kept | null } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return fail(`${what} is not an object.`);
  const own = raw as Raw;
  const isKnown = (kind: unknown): kind is K => known.includes(kind as K);
  if (isKnown(own.kind)) return { kind: own.kind, fields: own, kept: null };

  const stands = (field: string) => field !== "kind" && placed.includes(field);
  let was: Raw;
  if (own.kind === "unknown") {
    record(own, what, [...placed, "was"]);
    if (
      typeof own.was !== "object" ||
      own.was === null ||
      Array.isArray(own.was)
    )
      return fail(`${what} kept nothing of what it was.`);
    was = own.was as Raw;
    if (Object.keys(was).some(stands))
      return fail(`${what} says twice where it stands.`);
  } else
    was = Object.fromEntries(
      Object.entries(own).filter(([field]) => !stands(field))
    );
  const { kind } = was;
  if (
    what === "A block" &&
    (typeof kind !== "string" || !KIND.test(kind) || kind === "unknown")
  )
    return fail(`${what} has no usable kind.`);
  const kept: Kept = { kind: "unknown", was };
  if (!isKnown(kind))
    return what === "A block"
      ? fail(`${what} is of no known kind.`)
      : { kind: null, fields: own, kept };
  if (what === "An object") return { kind, fields: own, kept };
  const { was: _was, ...where } = own;
  return { kind, fields: { ...where, ...was }, kept };
}
