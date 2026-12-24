/**
 * A tool's settings as ONE form (wave d7da2a59, founder decision 0cdd4dff):
 * the single pure mapping from a capability's settings declaration
 * (`settings.ts`, the strict contract the pod validates) onto the shared form
 * vocabulary (`@synap-core/types/form-spec`, the types every form surface
 * draws). The CLI, pod admin (through its renderer bundle) and the headless
 * renderer all read THIS function, so a tool setting is drawn one way
 * everywhere.
 *
 * Why a mapping and not the form names in the declaration: the declaration is
 * a published capability contract (`choice`, `folder`, `list` are in the
 * catalog's packages and in every installation's approved snapshot) with
 * semantics a form never needs (`choicesFrom` recipes, `{setting:x}`
 * placeholders, a location's engine). Renaming its types would migrate every
 * published package for no gain. The mapping is EXHAUSTIVE over
 * `SettingType` (a `switch` with a `never` default): a new setting type does
 * not build until it says how it is drawn. There is still one form
 * vocabulary: the new types (`size`, `duration`, `app`, `computer-folder`) are form
 * types, declared once in `form-spec`.
 *
 *   text      → text
 *   number    → number (min, max, integer)
 *   boolean   → boolean
 *   choice    → enum (options as `enum` + `options`, or `choicesFrom`)
 *   folder    → text (a path on the computer it is installed on; the pod
 *               checks it, `folderPathProblem`)
 *   list      → choices: tags (`enum`/`options`/`choicesFrom`, `maxItems`);
 *               apps: app with `multiple`; objects: NOT drawn (the form is
 *               flat by construction): the key is in `unmapped`, the surface
 *               draws its sub-fields itself; its initial value has each
 *               bare-string item read as an object (`objectListItems`)
 *   size      → size (bytes; unit, min, max, boundBy)
 *   duration  → duration (seconds; unit, min, max)
 *   app       → app (options with icons, or choicesFrom)
 *   location  → computer-folder (`{ computerId, path }`; the form type is
 *               not `location`, the property renderer's postal place)
 *
 * Pure.
 */

import type {
  FormField,
  FormFieldConstraints,
  FormFieldOption,
  FormSpec,
} from "../form-spec/index.js";
import {
  objectListItems,
  type SettingField,
  type SettingsDeclaration,
} from "./settings.js";

/** The display unit a size or a duration takes when it declares none. */
export const DEFAULT_SIZE_UNIT = "GB";
export const DEFAULT_DURATION_UNIT = "minutes";

export interface SettingsForm {
  spec: FormSpec;
  /**
   * What the form starts from: the installation's kept value, else the
   * field's default (a list of objects included, though it is not drawn).
   * Never validated here: the pod checks what is sent (`resolveSettings`).
   */
  initial: Record<string, unknown>;
  /** Keys the flat form cannot draw (a list of objects): kept as they are. */
  unmapped: string[];
}

function optionsOf(f: SettingField): FormFieldOption[] | undefined {
  return f.options?.map((o) => ({
    value: o.value,
    ...(o.label ? { label: o.label } : {}),
    ...(o.icon ? { icon: o.icon } : {}),
  }));
}

/** The choices of a choice-like field: its options, or the recipe that lists them. */
function choices(f: SettingField): FormFieldConstraints {
  const options = optionsOf(f);
  return options
    ? { enum: options.map((o) => o.value), options }
    : f.choicesFrom
      ? { choicesFrom: { recipe: f.choicesFrom.recipe } }
      : {};
}

function bounds(f: SettingField): FormFieldConstraints {
  return {
    ...(f.min !== undefined ? { min: f.min } : {}),
    ...(f.max !== undefined ? { max: f.max } : {}),
  };
}

/** The form field one setting is drawn as, or null when the flat form cannot draw it. */
export function settingFormField(f: SettingField): FormField | null {
  const base = {
    key: f.key,
    label: f.label,
    ...(f.required ? { required: true } : {}),
    ...(f.description ? { help: f.description } : {}),
  };
  const withConstraints = (
    type: FormField["type"],
    constraints: FormFieldConstraints
  ): FormField =>
    Object.keys(constraints).length > 0
      ? { ...base, type, constraints }
      : { ...base, type };
  switch (f.type) {
    case "text":
    case "folder":
      return withConstraints("text", {});
    case "number":
      return withConstraints("number", {
        ...bounds(f),
        ...(f.integer ? { integer: true } : {}),
      });
    case "boolean":
      return withConstraints("boolean", {});
    case "choice":
      return withConstraints("enum", choices(f));
    case "app":
      return withConstraints("app", choices(f));
    case "size":
      return withConstraints("size", {
        ...bounds(f),
        unit: f.unit ?? DEFAULT_SIZE_UNIT,
        ...(f.boundBy ? { boundBy: f.boundBy } : {}),
      });
    case "duration":
      return withConstraints("duration", {
        ...bounds(f),
        unit: f.unit ?? DEFAULT_DURATION_UNIT,
      });
    case "location":
      return withConstraints("computer-folder", {});
    case "list": {
      const maxItems = f.maxItems !== undefined ? { maxItems: f.maxItems } : {};
      if (f.items?.type === "choice")
        return withConstraints("tags", { ...choices(f), ...maxItems });
      if (f.items?.type === "app")
        return withConstraints("app", {
          ...choices(f),
          multiple: true,
          ...maxItems,
        });
      return null;
    }
    default: {
      const never: never = f.type;
      throw new Error(`settingFormField: no form type for ${String(never)}`);
    }
  }
}

/**
 * THE form of a tool's settings: one field per setting the flat form can
 * draw, in declaration order, with the values it starts from (`current`: the
 * installation's settings, over each default).
 */
export function settingsToFormSpec(
  decl: SettingsDeclaration | null | undefined,
  current: Record<string, unknown> | null | undefined = null,
  meta: { title?: string; note?: string } = {}
): SettingsForm {
  const fields: FormField[] = [];
  const initial: Record<string, unknown> = {};
  const unmapped: string[] = [];
  for (const f of decl?.fields ?? []) {
    const kept =
      current && Object.hasOwn(current, f.key) ? current[f.key] : undefined;
    // A list of objects starts from object items: a bare string kept from
    // an older declaration reads as its first choice or app (`objectListItems`).
    const value = objectListItems(f, kept ?? f.default);
    if (value !== undefined) initial[f.key] = value;
    const field = settingFormField(f);
    if (field) fields.push(field);
    else unmapped.push(f.key);
  }
  return {
    spec: {
      ...(meta.title ? { title: meta.title } : {}),
      ...(meta.note ? { note: meta.note } : {}),
      fields,
    },
    initial,
    unmapped,
  };
}
