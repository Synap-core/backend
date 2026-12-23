/**
 * The states of one field after a template's update, when the field is already
 * on the space. The person's list is the base: its order stays, their own
 * states included, and
 *   - a state the template names keeps its label unless that label is still the
 *     one the template gave;
 *   - a new one goes just after the state it follows in the template;
 *   - one the space no longer has comes back only when `mayAdd` says so.
 * Everything else a template says of a state (its category, its tone) follows
 * the template. Pure.
 */
import type { StoredEnumOption } from "./property-enum.js";

export interface KeptLabel {
  key: string;
  /** The label here, and the template's. */
  now: string;
  next: string;
  /** Does the record prove the person chose it? */
  proven: boolean;
}

export function mergeTemplateStates(input: {
  live: readonly StoredEnumOption[];
  template: readonly StoredEnumOption[];
  /** The label the template gave a state; "" or absent = not known. */
  givenLabel: (key: string) => string | undefined;
  mayAdd: (option: StoredEnumOption) => boolean;
}): { states: StoredEnumOption[]; kept: KeptLabel[] } {
  const { template } = input;
  const declared = new Map(template.map((t) => [t.key, t]));
  const kept: KeptLabel[] = [];
  const states = input.live.map((live) => {
    const t = declared.get(live.key);
    if (!t) return live;
    const next = { ...live, ...t };
    if (!live.label || !t.label || live.label === t.label) return next;
    const given = input.givenLabel(live.key);
    if (given === live.label) return next;
    // The template says what it said before: the person's label simply stays.
    if (given !== t.label)
      kept.push({
        key: live.key,
        now: live.label,
        next: t.label,
        proven: !!given,
      });
    return { ...next, label: live.label };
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
