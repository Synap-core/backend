/**
 * How a FOUND OBJECT reads: what the find door (`knowledge.find`, Hub
 * `GET /find`, MCP `synap_find`) answers, as a row a person sees.
 *
 * ONE derivation for every surface that searches (the pod console's ⌘K, the
 * browser palette, Home's input), so a row is never worded two ways. Pure,
 * like the rest of the vocabulary door.
 *
 * ── THE KIND ────────────────────────────────────────────────────────────────
 * The wire says `goal`; the vocabulary's kind is `track` ("the table and every
 * tool stem stay `track`"). {@link foundKindToken} is that one rename; the noun
 * and the glyph still come from `resolveObjectNoun`.
 *
 * ── THE LINE ────────────────────────────────────────────────────────────────
 * The object catalogs' `why` is AGENT copy: with no description it is
 * synthesised from raw tokens ("schedule automation, active", "Session,
 * in_progress", "markdown document"), and the wire does not say which it is.
 * So {@link foundObjectProse} keeps it only where it is words a person wrote:
 * an entity's preview, a skill's or rule's description. Everything else shows
 * the kind alone.
 */
import { resolveObjectNoun, resolveRecordKind } from "./index.js";

/** The wire's `FoundObjectKind` (`find-objects.ts`) that this module words. */
export interface FoundObjectLike {
  kind: string;
  why: string | null;
  /** Entities only: the kind slug (`entities.type`). */
  profileSlug?: string | null;
}

/** The vocabulary kind token a found row's wire kind stands for. */
export function foundKindToken(wireKind: string): string {
  return wireKind === "goal" ? "track" : wireKind;
}

/** The kinds whose `why` is a person's own words. */
const PROSE_KINDS: ReadonlySet<string> = new Set(["entity", "skill", "rule"]);

/** The one line a person wrote about a found object, or `null`. */
export function foundObjectProse(o: FoundObjectLike): string | null {
  if (!PROSE_KINDS.has(o.kind)) return null;
  const line = (o.why ?? "").replace(/\s+/g, " ").trim();
  return line || null;
}

/**
 * The noun of what a found object IS: an entity by its own kind
 * (`profileSlug`), any other by its wire kind. `""` when an entity carries no
 * kind (an older pod).
 */
export function foundObjectNoun(o: FoundObjectLike): string {
  if (o.kind === "entity") {
    return o.profileSlug ? resolveRecordKind(o.profileSlug) : "";
  }
  return resolveObjectNoun(foundKindToken(o.kind));
}

/** "Note · Q4 plan": the noun, then the line only where a person wrote it. */
export function foundObjectSubtitle(o: FoundObjectLike): string {
  return [foundObjectNoun(o), foundObjectProse(o)].filter(Boolean).join(" · ");
}
