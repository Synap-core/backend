/**
 * THE form vocabulary: the field types every form surface draws (the
 * property renderer's `DynamicForm`, pod admin through its renderer bundle,
 * relay, the CLI), declared ONCE here. Wave d7da2a59 (founder decision
 * 0cdd4dff, 7 Dec 2026): "every tool setting is drawn by the ONE shared form
 * system".
 *
 * Before this module the list lived only in synap-app
 * (`@synap-core/headless/property-renderer/formSpec.ts`,
 * `DynamicFormFieldType`, mirrored in `capture-pipeline/types.ts` under its
 * parity test). The four types tool settings need (`size`, `duration`, `app`,
 * `computer-folder`) are added HERE, and the synap-app union is meant to become
 * `(typeof FORM_FIELD_TYPES)[number]` (the form lane's change), so a new
 * type is added in one place and a renderer that misses one fails its
 * `satisfies Record<FormFieldType, …>` build.
 *
 *   size       a number of BYTES, shown in `unit` (MB, GB, TB; default GB);
 *              `min` / `max` in bytes; `boundBy: "freeSpace"` = bound it by
 *              the live free space of the computer it applies to (the form
 *              reads it from `forCapability`'s `locationTargets`)
 *   duration   a number of SECONDS, shown in `unit` (seconds, minutes,
 *              hours; default minutes); `min` / `max` in seconds
 *   app        a choice (or with `multiple`, several) among `options`, each
 *              `{ value, label?, icon? }`, or read from the computer
 *              (`choicesFrom: { recipe }`, its answer parsed by
 *              `settingChoicesFromAnswer`)
 *   computer-folder
 *              `{ computerId, path }`: one of the person's computers (the
 *              targets `forCapability` lists, with their system and online
 *              state) and an absolute folder on it. The setting type is
 *              `location`; the form type is not, because the property
 *              renderer's `location` is a postal place (an address field).
 *
 * `date` already exists. The value of a size or a duration is always in its
 * base unit (bytes, seconds): the unit is how it is SHOWN, never stored.
 *
 * Pure: no import, no runtime beyond constants.
 */

/** Every field type a form draws. The property-renderer kinds, `secret`, and the tool-setting types. */
export const FORM_FIELD_TYPES = [
  "text",
  "number",
  "boolean",
  "date",
  "enum",
  "status",
  "priority",
  "person",
  "tags",
  "url",
  "email",
  "phone",
  "currency",
  "rating",
  "entity-link",
  "richtext",
  "secret",
  "size",
  "duration",
  "app",
  "computer-folder",
] as const;
export type FormFieldType = (typeof FORM_FIELD_TYPES)[number];

/** The types this module added for tool settings (wave d7da2a59). */
export const SETTING_FORM_FIELD_TYPES = [
  "size",
  "duration",
  "app",
  "computer-folder",
] as const satisfies readonly FormFieldType[];

/** One option of an `enum`, `tags` or `app` field. */
export interface FormFieldOption {
  value: string;
  label?: string;
  /** `app` only: a small `data:image/…;base64,` picture. */
  icon?: string;
}

/**
 * The constraints a field may carry. The first four are the existing
 * `DynamicFormFieldConstraints` (the secret picker's `choices` / `allowNew`
 * live only in synap-app: the pod never authors a secret field); the rest
 * are the tool-setting additions, each optional.
 */
export interface FormFieldConstraints {
  enum?: string[];
  min?: number;
  max?: number;
  pattern?: string;
  /** `number`: whole numbers only. */
  integer?: boolean;
  /** `size`: MB | GB | TB; `duration`: seconds | minutes | hours. Display only. */
  unit?: string;
  /** `size`: bounded live by the free space where it applies. */
  boundBy?: "freeSpace";
  /** `enum` / `tags` / `app`: the values offered, with labels (and icons for an app). */
  options?: FormFieldOption[];
  /** `enum` / `tags` / `app`: the values come from this read recipe on the computer. */
  choicesFrom?: { recipe: string };
  /** `app`: several may be picked (a list of apps). */
  multiple?: boolean;
  /** `tags` / `app` with `multiple`: at most this many. */
  maxItems?: number;
}

export interface FormField {
  key: string;
  label: string;
  type: FormFieldType;
  constraints?: FormFieldConstraints;
  required?: boolean;
  help?: string;
}

export interface FormSpec {
  title?: string;
  note?: string;
  fields: FormField[];
}

/** The units a `size` is shown in; its value is always bytes (decimal, as disks are sold). */
export const SIZE_UNITS = ["MB", "GB", "TB"] as const;
export type SizeUnit = (typeof SIZE_UNITS)[number];
export const SIZE_UNIT_BYTES: Record<SizeUnit, number> = {
  MB: 1e6,
  GB: 1e9,
  TB: 1e12,
};
/** The units a `duration` is shown in; its value is always seconds. */
export const DURATION_UNITS = ["seconds", "minutes", "hours"] as const;
export type DurationUnit = (typeof DURATION_UNITS)[number];
export const DURATION_UNIT_SECONDS: Record<DurationUnit, number> = {
  seconds: 1,
  minutes: 60,
  hours: 3600,
};
