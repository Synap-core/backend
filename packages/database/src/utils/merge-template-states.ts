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
  /** The template gave one, and the person cleared it: it says nothing here. */
  cleared?: true;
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
  /** What the template gave; "" or absent = not known. */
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
      if (live[part] !== undefined || !input.given(live.key, part)) continue;
      delete next[part];
      const theirs = statePartValue(t[part]);
      kept.push({
        key: live.key,
        part,
        now: "",
        next: theirs,
        proven: true,
        cleared: true,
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
