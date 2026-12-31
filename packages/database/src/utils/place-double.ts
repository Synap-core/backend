/**
 * Is a new project the twin of a space? Three cases, on names and on where its
 * records are, never on meaning (`@synap-core/types` place-double.ts says why):
 *   1. the two NAMES are near: the project door's own nearness, accents and
 *      word order aside;
 *   2. they share a MAIN WORD and the project uses that space only
 *      ("Plongée & océan" in "Voile & océan"). A project across two spaces is
 *      not a twin of one ("Four / poterie" beside "Poterie & couleur"), nor is
 *      one that adds words to the space's whole name ("Escales app");
 *   3. it uses that space only and holds HALF of its records or more.
 * Using one space alone says nothing: most sound projects do. PURE.
 */
import {
  NEAR_MATCH_THRESHOLD,
  projectNameTokens,
} from "./project-guardrails.js";

/** A word this long can be what a name is about. */
const MAIN_WORD_MIN = 4;
/** Up to this share of the records in another space is a stray, not a use. */
const STRAY_SHARE = 0.2;
/** Holding this share of a space's records is holding the space. */
const SAME_RECORDS_SHARE = 0.5;
/** Fewer records than this say nothing about a space. */
const SAME_RECORDS_MIN = 5;

function words(name: string): Set<string> {
  return projectNameTokens(name.normalize("NFD").replace(/\p{M}/gu, ""));
}

/** Near, in the sense of case 1. */
export function placeNamesNear(a: string, b: string): boolean {
  const [x, y] = [words(a), words(b)];
  if (x.size === 0 || y.size === 0) return false;
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared / (x.size + y.size - shared) >= NEAR_MATCH_THRESHOLD;
}

function sharesMainWord(project: string, space: string): boolean {
  const [p, s] = [words(project), words(space)];
  const shared = [...p].filter((w) => s.has(w));
  // The space's whole name and more: work on it, named after it.
  if (shared.length === s.size && p.size > s.size) return false;
  return shared.some((w) => w.length >= MAIN_WORD_MIN && !/^\d+$/.test(w));
}

export interface SpaceForDouble {
  id: string;
  name: string;
}

export function spaceDoubledBy<S extends SpaceForDouble>(input: {
  name: string;
  /** The spaces the project names: its home, the ones it uses. */
  usedSpaceIds: readonly string[];
  /** Its records per space (records of no space are left out). */
  recordsBySpace: ReadonlyMap<string, number>;
  spaces: readonly S[];
  /** How many records a space holds; asked only for the one it uses. */
  sizeOf: (spaceId: string) => number;
}): S | null {
  const near = input.spaces.find((s) => placeNamesNear(input.name, s.name));
  if (near) return near;

  const placed = [...input.recordsBySpace.values()].reduce((a, b) => a + b, 0);
  const used = new Set(input.usedSpaceIds);
  for (const [id, n] of input.recordsBySpace)
    if (n / placed > STRAY_SHARE) used.add(id);
  if (used.size !== 1) return null;
  const only = input.spaces.find((s) => used.has(s.id));
  if (!only) return null;
  if (sharesMainWord(input.name, only.name)) return only;
  const held = input.recordsBySpace.get(only.id) ?? 0;
  return held >= SAME_RECORDS_MIN &&
    held >= SAME_RECORDS_SHARE * input.sizeOf(only.id)
    ? only
    : null;
}
