/**
 * The states of one field after a template's update, when the field is already
 * on the space. The person's list is the base: its order stays, their own
 * states included, and
 *   - what a state says (its label, its category, its colour, …) follows the
 *     template only while it is still what the template gave (one they
 *     cleared stays cleared);
 *   - a new state goes just after the one it follows in the template;
 *   - one the space no longer has comes back only when `mayAdd` says so.
 * Pure.
 */
import type { StoredEnumOption } from "./property-enum.js";
import { stableStringify } from "./stable-stringify.js";

/** One thing a state says, by its key on the stored option. */
export type StatePart = Exclude<keyof StoredEnumOption, "key">;

export interface KeptPart {
  key: string;
  part: StatePart;
  /** What it says here, and in the template (`statePartValue`). */
  now: string;
  next: string;
  /** Does the record prove the person chose it? */
  proven: boolean;
  /**
   * It says nothing here: the person cleared it ("sure"), or that and a new
   * one cannot be told apart ("unsure").
   */
  cleared?: "sure" | "unsure";
}

/** A part as the record keeps it and a line shows it. */
export const statePartValue = (v: unknown): string =>
  typeof v === "string" ? v : stableStringify(v);

export const statePartsOf = (o: StoredEnumOption): StatePart[] =>
  (Object.keys(o) as Array<keyof StoredEnumOption>).filter(
    (k): k is StatePart => k !== "key" && o[k] !== undefined
  );

export function mergeTemplateStates(input: {
  live: readonly StoredEnumOption[];
  template: readonly StoredEnumOption[];
  /** What the template gave; "" = not known, absent = it never gave one. */
  given: (key: string, part: StatePart) => string | undefined;
  mayAdd: (option: StoredEnumOption) => boolean;
}): { states: StoredEnumOption[]; kept: KeptPart[] } {
  const { template } = input;
  const declared = new Map(template.map((t) => [t.key, t]));
  const kept: KeptPart[] = [];
  const states = input.live.map((live) => {
    const t = declared.get(live.key);
    if (!t) return live;
    const next: Record<string, unknown> = { ...live, ...t };
    for (const part of statePartsOf(live)) {
      const now = statePartValue(live[part]);
      const given = input.given(live.key, part);
      if (t[part] === undefined) {
        // The template took back what it gave.
        if (given === now && part !== "label") delete next[part];
        continue;
      }
      const theirs = statePartValue(t[part]);
      if (now === theirs || given === now) continue;
      next[part] = live[part];
      // The template says what it said before: the person's simply stays.
      if (given !== theirs)
        kept.push({ key: live.key, part, now, next: theirs, proven: !!given });
    }
    for (const part of statePartsOf(t)) {
      if (live[part] !== undefined || part === "label") continue;
      const given = input.given(live.key, part);
      if (given === undefined) continue;
      // A field none of whose states has a category never had them, and its
      // path needs one.
      if (!given && part === "category" && !input.live.some((o) => o.category))
        continue;
      delete next[part];
      const theirs = statePartValue(t[part]);
      kept.push({
        key: live.key,
        part,
        now: "",
        next: theirs,
        proven: !!given,
        cleared: given ? "sure" : "unsure",
      });
    }
    return next as unknown as StoredEnumOption;
  });
  template.forEach((t, i) => {
    if (states.some((s) => s.key === t.key) || !input.mayAdd(t)) return;
    const before = template
      .slice(0, i)
      .reverse()
      .map((p) => states.findIndex((s) => s.key === p.key))
      .find((at) => at >= 0);
    states.splice(before === undefined ? 0 : before + 1, 0, t);
  });
  return { states, kept };
}

/** What a stored requirement is called by: its `blockerKey`. */
const blockerKeyOf = (r: unknown): string | null => {
  const key = (r as { blockerKey?: unknown } | null)?.blockerKey;
  return typeof key === "string" && key ? key : null;
};

/**
 * The requirements a state the field already has gains, by `blockerKey`: the
 * records standing in it wait on each from then on (`requirement-sources.ts`
 * derives the wait). A new state has no record in it yet: not listed. Each
 * `option` is the state as it is after, holding only its gained requirements.
 * Pure.
 */
export function requirementsGained(
  live: readonly StoredEnumOption[],
  after: readonly StoredEnumOption[]
): Array<{ key: string; option: StoredEnumOption; blockerKeys: string[] }> {
  const out: Array<{
    key: string;
    option: StoredEnumOption;
    blockerKeys: string[];
  }> = [];
  for (const o of after) {
    const before = live.find((l) => l.key === o.key);
    if (!before || !Array.isArray(o.requires)) continue;
    const had = new Set((before.requires ?? []).map(blockerKeyOf));
    const gained = o.requires.filter((r) => {
      const key = blockerKeyOf(r);
      return key !== null && !had.has(key);
    });
    if (gained.length === 0) continue;
    out.push({
      key: o.key,
      option: { ...o, requires: gained },
      blockerKeys: gained.map((r) => blockerKeyOf(r)!),
    });
  }
  return out;
}
