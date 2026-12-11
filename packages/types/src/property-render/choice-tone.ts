/**
 * A choice field's DECLARED colour per option (founder decision 2a,
 * 10 Dec 2026): an option of a closed set (`constraints.enumOptions`) may
 * carry a `tone`, the NAME of a palette tone (`--synap-tone-<tone>-fill|ink`
 * on the web, the same names in Relay's theme). A chip of that value wears it
 * in a table, on a card and on a board. An option that declares none stays
 * QUIET: no colour is ever guessed from the value's words.
 *
 * The key is `tone`, the one the stored option already carries
 * (`StoredEnumOption.tone`, `LifecycleOption.tone`): a lifecycle option's
 * authored tone and a plain choice's colour are the same field, read by the
 * same rule, never a second `color` key beside it.
 *
 * `ai` is not a choice colour: it is reserved for the provenance of AI work
 * (ui-rules "AI = --synap-ai"), so a value can never look AI-made.
 */

import { UNIT_TONES, type UnitTone } from "../units/state.js";

/** The tones a choice option may declare: every palette tone but `ai`. */
export const CHOICE_OPTION_TONES = UNIT_TONES.filter(
  (tone): tone is Exclude<UnitTone, "ai"> => tone !== "ai"
);

export type ChoiceOptionTone = Exclude<UnitTone, "ai">;

/** True when `value` is a tone a choice option may declare. */
export function isChoiceOptionTone(value: unknown): value is ChoiceOptionTone {
  return (
    typeof value === "string" &&
    (CHOICE_OPTION_TONES as readonly string[]).includes(value)
  );
}

/** One option of a closed set, as stored (`constraints.enumOptions`). */
export interface ChoiceOption {
  key: string;
  label?: string;
  tone?: string;
}

/**
 * The tone a value of a choice field wears: its option's declared tone, or
 * `null` (quiet) when the field declares no option for it, the option
 * declares no tone, or the declared word is not a choice tone. ONE door for
 * every chip (table, card, board, the editor's dots).
 */
export function choiceOptionTone(
  constraints: { enumOptions?: unknown } | null | undefined,
  value: unknown
): ChoiceOptionTone | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const options = constraints?.enumOptions;
  if (!Array.isArray(options)) return null;
  const key = String(value);
  for (const option of options) {
    if (
      option &&
      typeof option === "object" &&
      (option as ChoiceOption).key === key
    ) {
      const tone = (option as ChoiceOption).tone;
      return isChoiceOptionTone(tone) ? tone : null;
    }
  }
  return null;
}

/**
 * Why a field's declared options may NOT be stored, or `null` when they may:
 * an option names a `tone` that is not a choice tone. A write door refuses it
 * with this sentence (which lists the tones) instead of storing a colour no
 * surface can draw.
 */
export function choiceOptionToneRefusal(
  constraints: { enumOptions?: unknown } | null | undefined
): string | null {
  const options = constraints?.enumOptions;
  if (!Array.isArray(options)) return null;
  const bad = options.filter(
    (option) =>
      option &&
      typeof option === "object" &&
      (option as ChoiceOption).tone !== undefined &&
      (option as ChoiceOption).tone !== null &&
      !isChoiceOptionTone((option as ChoiceOption).tone)
  ) as ChoiceOption[];
  if (bad.length === 0) return null;
  const named = bad
    .map((o) => `'${String(o.key)}' declares tone '${String(o.tone)}'`)
    .join(", ");
  return `An option's tone must be one of ${CHOICE_OPTION_TONES.join(", ")}: ${named}. Leave the tone out for a quiet chip.`;
}
