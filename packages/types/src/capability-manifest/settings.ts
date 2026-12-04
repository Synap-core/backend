/**
 * An installation's SETTINGS (founder decision 8023c577, 4 Dec 2026; design
 * a634cc30 §1-2): what a person enters when a tool goes on one of their
 * computers (which apps to record, which folder to store in), declared by the
 * capability in `spec.settings`, stored on the installation
 * (`installations.settings`), changed by an `update`, and handed to the
 * computer with every lifecycle job. Never a secret: a credential is a
 * capability param and lives in the vault.
 *
 * Why a computer block and not `params` with an `installation` scope: params
 * are filled ONCE, on the pod, when the capability is added (the applier
 * interpolates them into vault, tools and skills), and they are not part of
 * the computer blocks the installation snapshots. Settings vary per computer
 * and live as long as the installation, so they sit with the other blocks the
 * person approves for that computer (`pickComputerSpec`).
 *
 *   version   the declaration's version (default 1): bump it when the shape
 *             changes in a way the tool must migrate; the runner writes it
 *             next to the values in `{tools}/<capability>/settings.json`
 *   fields    1..24 fields, each:
 *               key          an identifier, the `{setting:<key>}` placeholder
 *               label        what the form shows; description optional
 *               type         text | number | boolean | choice | folder | list
 *               required     the person must give a value (a default counts)
 *               default      a value of the field's type
 *               options      choice / list of choices: the values offered
 *               choicesFrom  choice / list of choices: `{ recipe }`, a READ
 *                            recipe of the same capability (effect read,
 *                            answer json) run on the target computer; it
 *                            prints a JSON array of strings or of
 *                            `{ value, label? }`
 *               min / max    number: bounds; `integer` for whole numbers
 *               items        list: `{ type: "choice" }` (with options or
 *                            choicesFrom on the field) or `{ type: "object",
 *                            fields }` (text, number, boolean or choice
 *                            sub-fields, at most 8)
 *               maxItems     list: at most this many items (default 100)
 *
 * A `folder` is a path on the target computer: absolute, `~/…` or
 * `{home}/…`, never with a `..` segment. The pod checks the shape; the
 * computer checks the folder (exists, writable, free space).
 *
 * Pure (zod only): no database, no Node API.
 */

import { z } from "zod";

export const SETTING_TYPES = [
  "text",
  "number",
  "boolean",
  "choice",
  "folder",
  "list",
] as const;
export type SettingType = (typeof SETTING_TYPES)[number];

/** The scalar types: a `{setting:<key>}` placeholder can only name one of these. */
export const SCALAR_SETTING_TYPES = [
  "text",
  "number",
  "boolean",
  "choice",
  "folder",
] as const satisfies readonly SettingType[];

/** The sub-field types of a list of objects. */
export const SETTING_OBJECT_FIELD_TYPES = [
  "text",
  "number",
  "boolean",
  "choice",
] as const satisfies readonly SettingType[];

export const SETTINGS_MAX_FIELDS = 24;
export const SETTING_OBJECT_MAX_FIELDS = 8;
export const SETTING_LIST_MAX_ITEMS = 100;
export const SETTING_OPTIONS_MAX = 100;
export const SETTING_TEXT_MAX = 2000;
export const SETTING_FOLDER_MAX = 1024;

/** A setting key: an identifier, so `{setting:<key>}` reads cleanly. */
export const SETTING_KEY = /^[a-z][a-zA-Z0-9_]{0,63}$/;
/** `{setting:<key>}` in a string. */
export const SETTING_PLACEHOLDER = /\{setting:([^{}]*)\}/g;

/**
 * A folder path as a person or a default gives it: absolute (`/Volumes/x`,
 * `C:\x`), in the home folder (`~/x`, `{home}/x`). No `..` segment, no
 * control character.
 */
const FOLDER_PATH = /^(\/|~(\/|$)|\{home\}(\/|$)|[A-Za-z]:\\)/;
export function folderPathProblem(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0) return "a folder path";
  if (value.length > SETTING_FOLDER_MAX)
    return `a folder path of at most ${SETTING_FOLDER_MAX} characters`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(value))
    return "a folder path with no control characters";
  if (!FOLDER_PATH.test(value))
    return "an absolute folder path (/…, ~/… or {home}/…)";
  if (value.split(/[\\/]/).includes(".."))
    return "a folder path with no .. segment";
  return null;
}

const optionSchema = z
  .object({
    value: z.string().min(1).max(200),
    label: z.string().min(1).max(200).optional(),
  })
  .strict();

const choicesFromSchema = z
  .object({
    /** A recipe of the same capability (`spec.recipes[].name`). */
    recipe: z.string().regex(/^[a-z][a-z0-9-]*$/, "a recipe name"),
  })
  .strict();

const baseField = {
  key: z
    .string()
    .regex(
      SETTING_KEY,
      "a setting key is an identifier (storageFolder, spool_limit)"
    ),
  label: z.string().min(1).max(80),
  description: z.string().min(1).max(300).optional(),
  required: z.boolean().optional(),
  default: z.unknown().optional(),
};

const objectSubFieldSchema = z
  .object({
    ...baseField,
    type: z.enum(SETTING_OBJECT_FIELD_TYPES),
    options: z.array(optionSchema).min(1).max(SETTING_OPTIONS_MAX).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    integer: z.boolean().optional(),
  })
  .strict();

export const settingFieldSchema = z
  .object({
    ...baseField,
    type: z.enum(SETTING_TYPES),
    options: z.array(optionSchema).min(1).max(SETTING_OPTIONS_MAX).optional(),
    choicesFrom: choicesFromSchema.optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    integer: z.boolean().optional(),
    items: z
      .discriminatedUnion("type", [
        z.object({ type: z.literal("choice") }).strict(),
        z
          .object({
            type: z.literal("object"),
            fields: z
              .array(objectSubFieldSchema)
              .min(1)
              .max(SETTING_OBJECT_MAX_FIELDS),
          })
          .strict(),
      ])
      .optional(),
    maxItems: z.number().int().min(1).max(SETTING_LIST_MAX_ITEMS).optional(),
  })
  .strict();
export type SettingField = z.infer<typeof settingFieldSchema>;
type SettingObjectSubField = z.infer<typeof objectSubFieldSchema>;

export const settingsDeclarationSchema = z
  .object({
    version: z.number().int().min(1).optional(),
    fields: z.array(settingFieldSchema).min(1).max(SETTINGS_MAX_FIELDS),
  })
  .strict()
  .superRefine((decl, ctx) => {
    for (const [path, message] of settingsDeclarationProblems(decl))
      ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
  });
export type SettingsDeclaration = z.infer<typeof settingsDeclarationSchema>;

/** The declaration's version: what it says, 1 when it says nothing. */
export function settingsVersion(decl: Pick<SettingsDeclaration, "version">) {
  return decl.version ?? 1;
}

type Problem = [Array<string | number>, string];

/** Does this field take its values from a list (options or a recipe)? */
function choiceField(f: SettingField | SettingObjectSubField): boolean {
  return (
    f.type === "choice" ||
    (f.type === "list" && (f as SettingField).items?.type === "choice")
  );
}

/** The rules between a field's keys, as `[path, message]` pairs. */
function fieldShapeProblems(
  f: SettingField | SettingObjectSubField,
  path: Array<string | number>,
  sub = false
): Problem[] {
  const out: Problem[] = [];
  const full = f as SettingField;
  const hasOptions = !!f.options;
  const hasFrom = !!full.choicesFrom;
  if (choiceField(f)) {
    if (hasOptions === hasFrom)
      out.push([
        path,
        sub
          ? "a choice lists its options"
          : "a choice takes its values from options or from choicesFrom, exactly one",
      ]);
  } else {
    if (hasOptions)
      out.push([[...path, "options"], "options are for a choice"]);
    if (hasFrom)
      out.push([[...path, "choicesFrom"], "choicesFrom is for a choice"]);
  }
  if (f.type !== "number" && (f.min !== undefined || f.max !== undefined))
    out.push([path, "min and max are for a number"]);
  if (f.type !== "number" && f.integer !== undefined)
    out.push([[...path, "integer"], "integer is for a number"]);
  if (f.min !== undefined && f.max !== undefined && f.min > f.max)
    out.push([path, "min is above max"]);
  if (f.type === "list" && !full.items)
    out.push([[...path, "items"], "a list says what its items are"]);
  if (f.type !== "list" && (full.items || full.maxItems !== undefined))
    out.push([path, "items and maxItems are for a list"]);
  if (full.items?.type === "object") {
    const keys = new Set<string>();
    full.items.fields.forEach((sub, i) => {
      const subPath = [...path, "items", "fields", i];
      if (keys.has(sub.key))
        out.push([
          [...subPath, "key"],
          `the key "${sub.key}" is declared twice`,
        ]);
      keys.add(sub.key);
      out.push(...fieldShapeProblems(sub, subPath, true));
      if (sub.default !== undefined) {
        const bad = valueProblem(sub, sub.default);
        if (bad) out.push([[...subPath, "default"], bad]);
      }
    });
  }
  return out;
}

/** The rules a declaration must keep beyond its shape. */
export function settingsDeclarationProblems(
  decl: SettingsDeclaration
): Problem[] {
  const out: Problem[] = [];
  const keys = new Set<string>();
  decl.fields.forEach((f, i) => {
    const path = ["fields", i];
    if (keys.has(f.key))
      out.push([[...path, "key"], `the key "${f.key}" is declared twice`]);
    keys.add(f.key);
    out.push(...fieldShapeProblems(f, path));
    // A default is checked against the field, except a choice whose values
    // come from a recipe: only the computer knows them.
    if (f.default !== undefined) {
      const bad = valueProblem(f, f.default);
      if (bad) out.push([[...path, "default"], bad]);
    }
  });
  return out;
}

/**
 * Why `value` is not a value of this field, or null. A choice from a recipe
 * is checked for its type only (its values are known on the computer).
 */
function valueProblem(
  f: SettingField | SettingObjectSubField,
  value: unknown
): string | null {
  const full = f as SettingField;
  const optionValues = f.options?.map((o) => o.value);
  switch (f.type) {
    case "text":
      return typeof value === "string" && value.length <= SETTING_TEXT_MAX
        ? null
        : `a text of at most ${SETTING_TEXT_MAX} characters`;
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value))
        return "a number";
      if (f.integer && !Number.isInteger(value)) return "a whole number";
      if (f.min !== undefined && value < f.min) return `at least ${f.min}`;
      if (f.max !== undefined && value > f.max) return `at most ${f.max}`;
      return null;
    }
    case "boolean":
      return typeof value === "boolean" ? null : "true or false";
    case "choice":
      if (typeof value !== "string" || value.length === 0) return "a choice";
      return optionValues && !optionValues.includes(value)
        ? `one of ${optionValues.join(", ")}`
        : null;
    case "folder":
      return folderPathProblem(value);
    case "list": {
      const max = full.maxItems ?? SETTING_LIST_MAX_ITEMS;
      if (!Array.isArray(value)) return "a list";
      if (value.length > max) return `a list of at most ${max} items`;
      if (full.items?.type === "choice") {
        for (const item of value) {
          if (typeof item !== "string" || item.length === 0)
            return "a list of choices";
          if (optionValues && !optionValues.includes(item))
            return `a list of: ${optionValues.join(", ")}`;
        }
        if (new Set(value).size !== value.length)
          return "a list with no repeated choice";
        return null;
      }
      if (full.items?.type === "object") {
        for (const [n, item] of value.entries()) {
          if (!item || typeof item !== "object" || Array.isArray(item))
            return `a list of objects (item ${n + 1} is not one)`;
          const bad = objectProblem(
            full.items.fields,
            item as Record<string, unknown>
          );
          if (bad) return `a list of objects: item ${n + 1}: ${bad}`;
        }
        return null;
      }
      return "a list";
    }
  }
}

function objectProblem(
  fields: SettingObjectSubField[],
  item: Record<string, unknown>
): string | null {
  for (const k of Object.keys(item))
    if (!fields.some((f) => f.key === k))
      return `${k} is not one of its fields`;
  for (const f of fields) {
    const v = item[f.key] ?? f.default;
    if (v === undefined) {
      if (f.required) return `${f.key} is required`;
      continue;
    }
    const bad = valueProblem(f, v);
    if (bad) return `${f.key} must be ${bad}`;
  }
  return null;
}

/** One problem with a set of values, by setting key (`null` = the whole set). */
export interface SettingsProblem {
  key: string | null;
  message: string;
}

export type ResolvedSettings =
  | { ok: true; values: Record<string, unknown> }
  | { ok: false; problems: SettingsProblem[] };

/**
 * The values an installation keeps, from what is asked now (`given`) over
 * what it kept before (`previous`, an update) over each field's default.
 * Strict: a key the declaration does not have, a value of the wrong type or
 * a required field with no value is a problem, each named. A key given as
 * `null` clears it (then its default, if any, applies). Keys the declaration
 * no longer has are dropped from `previous` (a new definition removed them).
 * With no declaration, any value given is a problem and the values are `{}`.
 */
export function resolveSettings(
  decl: SettingsDeclaration | null | undefined,
  given: Record<string, unknown> | null | undefined,
  previous: Record<string, unknown> | null | undefined = null
): ResolvedSettings {
  const asked = given ?? {};
  if (!decl) {
    const keys = Object.keys(asked);
    return keys.length === 0
      ? { ok: true, values: {} }
      : {
          ok: false,
          problems: [
            {
              key: null,
              message: "this capability declares no settings",
            },
          ],
        };
  }
  const problems: SettingsProblem[] = [];
  for (const key of Object.keys(asked))
    if (!decl.fields.some((f) => f.key === key))
      problems.push({
        key,
        message: `${key} is not a setting of this capability`,
      });
  const values: Record<string, unknown> = {};
  for (const f of decl.fields) {
    const v =
      f.key in asked
        ? asked[f.key] === null
          ? f.default
          : asked[f.key]
        : (previous?.[f.key] ?? f.default);
    if (v === undefined || v === null) {
      if (f.required)
        problems.push({ key: f.key, message: `${f.label} is required` });
      continue;
    }
    const bad = valueProblem(f, v);
    if (bad) {
      problems.push({ key: f.key, message: `${f.label} must be ${bad}` });
      continue;
    }
    values[f.key] = v;
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, values };
}

/** The settings declaration a computer block carries, when valid; null otherwise. */
export function settingsDeclarationOf(
  manifest: Record<string, unknown> | null | undefined
): SettingsDeclaration | null {
  const raw = manifest?.settings;
  if (raw === undefined) return null;
  const parsed = settingsDeclarationSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** The setting keys a string names (`{setting:<key>}`), in order. */
export function settingRefs(text: string): string[] {
  return [...text.matchAll(SETTING_PLACEHOLDER)].map((m) => m[1]!);
}

/**
 * Where a `{setting:<key>}` placeholder may stand, and what it may name:
 *
 *   permissions.filesystem[].path   a `folder` setting (the folders the tool
 *                                   may touch follow the person's choice)
 *   loginItem.<os>.args             any scalar setting
 *   recipes[].steps[].args          any scalar setting
 *
 * Never in install, verify or uninstall: what is installed and how it is
 * checked do not change with a person's settings, so a settings change never
 * changes what runs as the install, and a pinned script keeps its argv.
 */
export const SETTING_PLACEHOLDER_SITES = [
  "permissions.filesystem[].path",
  "loginItem.<os>.args",
  "recipes[].steps[].args",
] as const;

/**
 * Why `{setting:<key>}` cannot stand here, or null when it can. `folderOnly`:
 * the site needs a folder (permissions.filesystem).
 */
export function settingRefProblem(
  decl: SettingsDeclaration | null | undefined,
  key: string,
  folderOnly: boolean
): string | null {
  const f = decl?.fields.find((x) => x.key === key);
  if (!f) return `{setting:${key}} names no declared setting`;
  if (folderOnly && f.type !== "folder")
    return `{setting:${key}} is a ${f.type}: only a folder setting can name a path here`;
  if (!(SCALAR_SETTING_TYPES as readonly string[]).includes(f.type))
    return `{setting:${key}} is a list: a placeholder names a single value`;
  return null;
}

/** A setting's value as it fills a `{setting:<key>}` placeholder. */
export function settingText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}
