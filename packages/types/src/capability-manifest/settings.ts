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
 *                            | size | duration | app | location
 *               required     the person must give a value (a default counts)
 *               default      a value of the field's type
 *               options      choice / list of choices: the values offered
 *               choicesFrom  choice / list of choices: `{ recipe }`, a READ
 *                            recipe of the same capability (effect read,
 *                            answer json) run on the target computer; it
 *                            prints a JSON array of strings or of
 *                            `{ value, label? }`. The choices come from the
 *                            computer ONCE THE TOOL IS INSTALLED (a recipe
 *                            runs only on an installed tool,
 *                            `computer.run_recipe`): on the first install the
 *                            field takes a typed value or its default, and
 *                            the surface offers the computer's choices on
 *                            the next settings edit. So a choicesFrom field
 *                            is optional or has a default, never required
 *                            with none; a value is any string of at most 200
 *                            characters (the computer knows the rest)
 *               min / max    number, size, duration: bounds; `integer` for
 *                            whole numbers (a number; a size and a duration
 *                            are always whole)
 *               unit         size: the unit it is shown in (MB, GB, TB;
 *                            default GB), the value is always BYTES;
 *                            duration: seconds, minutes or hours (default
 *                            minutes), the value is always SECONDS
 *               boundBy      size: `freeSpace` = the form bounds it by the
 *                            live free space of the computer the setting
 *                            applies to (the last folder check, read path
 *                            `forCapability`); the pod checks min/max only
 *               engine       location (required): `{ setting, itemKind? }`,
 *                            this capability is the
 *                            engine on the storage computer and keeps the
 *                            location's folder in its own `folder` setting
 *                            of that key (see "A location" below)
 *               items        list: `{ type: "choice" }` or `{ type: "app" }`
 *                            (with options or choicesFrom on the field) or
 *                            `{ type: "object",
 *                            fields }` (text, number, boolean, choice or app
 *                            sub-fields, at most 8; a choice or an app
 *                            sub-field takes options or choicesFrom, the
 *                            same rules as a top-level one, except that a
 *                            required one needs no default: an item exists
 *                            only once someone gives it). A sub-field may
 *                            carry `showWhen: { field, tag }`: DISPLAY ONLY,
 *                            the form shows it when the sibling choice or
 *                            app `field` holds an option carrying `tag` (and
 *                            when it cannot tell: no choices known yet); the
 *                            pod never refuses a value for it. An item given
 *                            as a bare string is read as
 *                            `{ <first choice or app sub-field>: <string> }`
 *                            (a value kept from a declaration whose list
 *                            held plain apps: `apps: ["com.apple.mail"]`)
 *               maxItems     list: at most this many items (default 100)
 *
 * An `app` is a choice whose options carry an icon (`{ value, label?,
 * icon? }`, the icon a small `data:image/…;base64,` picture), usually read
 * from the computer (`choicesFrom`, the recipe prints the same objects).
 * A choice's or an app's option (and a `choicesFrom` answer's entry) may
 * carry `tags`: a few short slugs (`["browser"]`) a sub-field's `showWhen`
 * reads.
 *
 * A `location` is where a tool's data lives: `{ computerId, path }`, one of
 * the SAME person's computers (the pod refuses another's, as the install
 * door does) and an absolute folder on it, checked with the folder rules for
 * that computer's system (`locationPathProblem`: `/…` on macOS and Linux;
 * no `~`, the folder is named as the storage computer sees it). It has no
 * default (only the person knows their computers). It never fills a
 * placeholder: the computer that stores the data reads the folder from its
 * own `folder` setting, the one `engine.setting` names, which the pod sets
 * when it ensures the location (install and update): the folder exists and
 * is writable there (the built-in `computer-files` recipes), the engine is
 * installed there, and the library whose location is `<computer>:<path>`
 * exists. `folder` stays valid; a location is the new way to say "where the
 * data lives" when that may be another computer.
 *
 * A `folder` is a path on the target computer: absolute, `~/…` or
 * `{home}/…`, never with a `..` segment, never a whole root or home
 * (`/`, `~`, `{home}`, `/Users`, `/home`: too broad for a read-write grant).
 * The pod checks the shape; the computer checks the folder (exists,
 * writable, free space). `~` and `{home}` are expanded in ONE place,
 * `settingArgument` (through `fillComputerText` and `renderRecipe`).
 *
 * What a value can never hold, whatever its type (they reach a program's
 * argv, a LaunchAgent plist or a systemd unit): a control character
 * (U+0000-U+001F, U+007F), so no newline ever opens a second unit line; and,
 * for a setting a `{setting:<key>}` placeholder names, a leading `-`, so a
 * value never reads as an option of the pinned program. A setting is never a
 * secret: a key or label named like a credential is refused
 * (`isCredentialFieldName`).
 *
 * Pure (zod and the ask vocabulary): no database, no Node API.
 */

import { z } from "zod";
import { isCredentialFieldName } from "../ask/index.js";
import {
  DURATION_UNIT_SECONDS,
  DURATION_UNITS,
  SIZE_UNIT_BYTES,
  SIZE_UNITS,
  type DurationUnit,
  type SizeUnit,
} from "../form-spec/index.js";

export const SETTING_TYPES = [
  "text",
  "number",
  "boolean",
  "choice",
  "folder",
  "list",
  "size",
  "duration",
  "app",
  "location",
] as const;
export type SettingType = (typeof SETTING_TYPES)[number];

/**
 * The scalar types: a `{setting:<key>}` placeholder can only name one of
 * these (a size fills its bytes, a duration its seconds). A `location` is an
 * object and never fills one.
 */
export const SCALAR_SETTING_TYPES = [
  "text",
  "number",
  "boolean",
  "choice",
  "folder",
  "size",
  "duration",
  "app",
] as const satisfies readonly SettingType[];

// The units a size and a duration are shown in live with the form
// vocabulary (one table, read by every form surface too).
export {
  DURATION_UNIT_SECONDS,
  DURATION_UNITS,
  SIZE_UNIT_BYTES,
  SIZE_UNITS,
  type DurationUnit,
  type SizeUnit,
};
/** What a `size` may be bounded by, live: the free space where it applies. */
export const SIZE_BOUNDS = ["freeSpace"] as const;
/** An app's icon: a small picture inlined as a data URL, at most this long. */
export const SETTING_ICON_MAX = 16_384;
const ICON_DATA_URL =
  /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;
/** Why `icon` is not an app icon (a small inlined picture), or null. */
export function settingIconProblem(icon: unknown): string | null {
  if (typeof icon !== "string" || icon.length > SETTING_ICON_MAX)
    return `an icon is a data:image/…;base64 picture of at most ${SETTING_ICON_MAX} characters`;
  return ICON_DATA_URL.test(icon)
    ? null
    : "an icon is a data:image/png|jpeg|webp|gif;base64 picture";
}

/** The sub-field types of a list of objects. */
export const SETTING_OBJECT_FIELD_TYPES = [
  "text",
  "number",
  "boolean",
  "choice",
  "app",
] as const satisfies readonly SettingType[];

/** An option's tag: a short slug (`browser`), what a `showWhen` reads. */
export const SETTING_TAG = /^[a-z][a-z0-9-]{0,31}$/;
/** At most this many tags on one option. */
export const SETTING_TAGS_MAX = 8;

export const SETTINGS_MAX_FIELDS = 24;
export const SETTING_OBJECT_MAX_FIELDS = 8;
export const SETTING_LIST_MAX_ITEMS = 100;
export const SETTING_OPTIONS_MAX = 100;
export const SETTING_TEXT_MAX = 2000;
export const SETTING_FOLDER_MAX = 1024;
/** A choice's value, from options or from the computer (`choicesFrom`). */
export const SETTING_CHOICE_MAX = 200;

/** A setting key: an identifier, so `{setting:<key>}` reads cleanly. */
export const SETTING_KEY = /^[a-z][a-zA-Z0-9_]{0,63}$/;
/** Does a string hold `{setting:<key>}`? Not global: safe for `.test`. */
export const SETTING_PLACEHOLDER = /\{setting:([^{}]*)\}/;
/** A fresh global `{setting:<key>}` pattern, for `matchAll` / `replace`. */
export function settingPlaceholderPattern(): RegExp {
  return /\{setting:([^{}]*)\}/g;
}
/**
 * A control character (U+0000-U+001F, U+007F): never in a setting's value.
 * A newline in a value written into a systemd unit opens a new directive
 * (`ExecStartPre=`); in a plist it hides what the card showed.
 */
// eslint-disable-next-line no-control-regex
export const SETTING_CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/**
 * A folder path as a person or a default gives it: absolute (`/Volumes/x`,
 * `C:\x`), in the home folder (`~/x`, `{home}/x`). No `..` segment, no
 * control character, never a whole root or home folder
 * ({@link TOO_BROAD_FOLDERS}).
 */
const FOLDER_PATH = /^(\/|~(\/|$)|\{home\}(\/|$)|[A-Za-z]:\\)/;
/**
 * Folders too broad for a tool's read-write grant: the root, a home folder
 * as a whole, the folder that holds every home, a drive's root.
 */
export const TOO_BROAD_FOLDERS = [
  "/",
  "~",
  "{home}",
  "/Users",
  "/home",
] as const;
export function folderPathProblem(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0) return "a folder path";
  if (value.length > SETTING_FOLDER_MAX)
    return `a folder path of at most ${SETTING_FOLDER_MAX} characters`;
  if (SETTING_CONTROL_CHARS.test(value))
    return "a folder path with no control characters";
  if (!FOLDER_PATH.test(value))
    return "an absolute folder path (/…, ~/… or {home}/…)";
  if (value.split(/[\\/]/).includes(".."))
    return "a folder path with no .. segment";
  const bare =
    value.length > 1 ? value.replace(/(?<![\\/])[\\/]+$/, "") : value;
  if (
    (TOO_BROAD_FOLDERS as readonly string[]).includes(bare || "/") ||
    /^[A-Za-z]:\\?$/.test(bare)
  )
    return "a folder inside your home or a disk, not the whole of it (the tool may read and write there)";
  return null;
}

/** The systems a location's folder is checked for (`users.agent_metadata.platform`). */
const POSIX_SYSTEMS = new Set(["darwin", "linux"]);

/**
 * Folders a tool never keeps its data in, per system of the STORAGE
 * computer: the system's own trees (equal to one, or inside one). macOS
 * compares without case (its default file system folds case: `/users` is
 * `/Users`).
 */
export const LOCATION_SYSTEM_FOLDERS: Record<
  "darwin" | "linux",
  readonly string[]
> = {
  darwin: [
    "/System",
    "/Library",
    "/private",
    "/usr",
    "/bin",
    "/sbin",
    "/etc",
    "/var",
    "/tmp",
    "/dev",
    "/cores",
    "/Applications",
  ],
  linux: [
    "/etc",
    "/usr",
    "/bin",
    "/sbin",
    "/lib",
    "/lib64",
    "/proc",
    "/sys",
    "/dev",
    "/boot",
    "/root",
    "/run",
    "/tmp",
    "/var/lib",
    "/var/run",
  ],
};

/**
 * Why `path` is not a location's folder on a computer running `os`, or null.
 * The folder rules of {@link folderPathProblem}, plus, for THAT computer's
 * system:
 *   - absolute as it names it (`/…`), never `~` or `{home}` (the folder is
 *     named as the storage computer sees it; a library's location is
 *     `<computer>:/path`), with no `.` segment;
 *   - never a whole home (`/Users/<name>`, `/home/<name>`, `/root`), never a
 *     whole disk (`/Volumes/<disk>` on macOS, `/mnt/<disk>`, `/media/<user>`
 *     and `/media/<user>/<disk>` on Linux): a folder INSIDE one is fine
 *     (`/Volumes/T7/clips`, `/data/screen-library`);
 *   - never inside the system's own trees ({@link LOCATION_SYSTEM_FOLDERS});
 *   - on macOS without case (`/users/me` is a whole home too).
 * A computer whose system is unknown or not macOS or Linux cannot hold a
 * location yet.
 */
export function locationPathProblem(
  path: unknown,
  os: string | null | undefined
): string | null {
  const bad = folderPathProblem(path);
  if (bad) return bad;
  if (!os || !POSIX_SYSTEMS.has(os))
    return os
      ? `a folder on macOS or Linux (this computer runs ${os}, which cannot hold a location yet)`
      : "a folder on a computer whose system is known (it has not reported it yet: run its runner once)";
  const raw = path as string;
  if (!raw.startsWith("/"))
    return "an absolute folder path on that computer (/…), not ~ or {home}";
  const segments = raw.split("/").filter((s) => s !== "");
  if (segments.includes(".")) return "a folder path with no . segment";
  const fold = os === "darwin";
  const norm = (p: string) => (fold ? p.toLowerCase() : p);
  const bare = norm(`/${segments.join("/")}`);
  const parts = norm(segments.join("/")).split("/");
  const tooBroad =
    bare === "/" ||
    (parts.length <= 2 &&
      (parts[0] === (fold ? "users" : "home") ||
        (fold && parts[0] === "volumes") ||
        (!fold && parts[0] === "mnt"))) ||
    (!fold && parts[0] === "media" && parts.length <= 3) ||
    bare === "/root";
  if (tooBroad)
    return "a folder inside a home or a disk, not the whole of it (the tool may read and write there)";
  const system = LOCATION_SYSTEM_FOLDERS[os as "darwin" | "linux"].find(
    (root) => {
      const r = norm(root);
      return bare === r || bare.startsWith(`${r}/`);
    }
  );
  if (system)
    return `a folder outside the system's own folders (${system} belongs to ${os === "darwin" ? "macOS" : "Linux"})`;
  return null;
}

/** A location's value: one of the person's computers and an absolute folder on it. */
export interface LocationValue {
  computerId: string;
  path: string;
}
const LOCATION_ID_MAX = 200;

/**
 * Why `value` is not a location by its SHAPE, or null: an object of exactly
 * `computerId` and `path`, the path an absolute folder (`/…`, no `~`, the
 * folder rules). Whose computer it is and its system are the pod's to check
 * (`locationPathProblem` with that computer's system).
 */
export function locationShapeProblem(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return "a location: one of your computers and a folder on it ({ computerId, path })";
  const v = value as Record<string, unknown>;
  for (const k of Object.keys(v))
    if (k !== "computerId" && k !== "path")
      return `a location of computerId and path only (${k} is not one of them)`;
  if (
    typeof v.computerId !== "string" ||
    v.computerId.length === 0 ||
    v.computerId.length > LOCATION_ID_MAX ||
    SETTING_CONTROL_CHARS.test(v.computerId)
  )
    return "a location that names one of your computers (computerId)";
  const bad = folderPathProblem(v.path);
  if (bad) return bad;
  if (!(v.path as string).startsWith("/"))
    return "an absolute folder path on that computer (/…), not ~ or {home}";
  return null;
}

/** The location a value holds, or null when it is not one. */
export function asLocation(value: unknown): LocationValue | null {
  return locationShapeProblem(value) === null ? (value as LocationValue) : null;
}

/** Text with no control character (a declaration's option value, a login item arg). */
export const noControlText = (min: number, max: number) =>
  z
    .string()
    .min(min)
    .max(max)
    .refine((v) => !SETTING_CONTROL_CHARS.test(v), {
      message: "no control characters (no newline, no tab)",
    });

const optionSchema = z
  .object({
    value: noControlText(1, SETTING_CHOICE_MAX),
    label: z.string().min(1).max(200).optional(),
    /** An app's icon (`settingIconProblem`); only an app's options carry one. */
    icon: z
      .string()
      .max(SETTING_ICON_MAX)
      .refine((v) => settingIconProblem(v) === null, {
        message: "an icon is a data:image/png|jpeg|webp|gif;base64 picture",
      })
      .optional(),
    /** Short slugs a sub-field's `showWhen` reads (`["browser"]`). */
    tags: z
      .array(z.string().regex(SETTING_TAG, "a tag is a short slug (browser)"))
      .max(SETTING_TAGS_MAX)
      .optional(),
  })
  .strict();

const choicesFromSchema = z
  .object({
    /** A recipe of the same capability (`spec.recipes[].name`). */
    recipe: z.string().regex(/^[a-z][a-z0-9-]*$/, "a recipe name"),
  })
  .strict();

/** One choice a `choicesFrom` recipe offered (an app's carries its icon). */
export interface SettingChoice {
  value: string;
  label?: string;
  icon?: string;
  /** Short slugs (`SETTING_TAG`) a sub-field's `showWhen` reads. */
  tags?: string[];
}

/** The valid tags of a raw `tags` value, deduplicated, at most {@link SETTING_TAGS_MAX}; others dropped. */
function tagsOf(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const t of raw)
    if (typeof t === "string" && SETTING_TAG.test(t) && !out.includes(t)) {
      out.push(t);
      if (out.length >= SETTING_TAGS_MAX) break;
    }
  return out;
}

/**
 * The choices a `choicesFrom` read recipe printed: a JSON array of strings or
 * of `{ value, label?, icon?, tags? }`. A malformed entry is dropped, never the whole
 * answer; an icon that is not a small inlined picture, or a tag that is not a
 * short slug, is dropped from its choice (the choice stays). At most {@link SETTING_OPTIONS_MAX} kept. Null
 * when the answer is not an array at all (a FAILED read, never "no choices").
 */
export function settingChoicesFromAnswer(
  output: unknown
): SettingChoice[] | null {
  if (!Array.isArray(output)) return null;
  const out: SettingChoice[] = [];
  const seen = new Set<string>();
  for (const raw of output) {
    const o =
      typeof raw === "string"
        ? { value: raw }
        : raw && typeof raw === "object" && !Array.isArray(raw)
          ? (raw as Record<string, unknown>)
          : null;
    if (!o || choiceProblem(o.value) || seen.has(o.value as string)) continue;
    seen.add(o.value as string);
    const choice: SettingChoice = { value: o.value as string };
    if (typeof o.label === "string" && o.label.trim() !== "")
      choice.label = o.label.slice(0, 200);
    if (o.icon !== undefined && settingIconProblem(o.icon) === null)
      choice.icon = o.icon as string;
    const tags = tagsOf(o.tags);
    if (tags.length > 0) choice.tags = tags;
    out.push(choice);
    if (out.length >= SETTING_OPTIONS_MAX) break;
  }
  return out;
}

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
    choicesFrom: choicesFromSchema.optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    integer: z.boolean().optional(),
    /**
     * DISPLAY ONLY: the form shows this sub-field when the sibling choice or
     * app sub-field `field` holds an option carrying `tag`, and when it
     * cannot tell (no choices known yet). The pod never refuses a value for it.
     */
    showWhen: z
      .object({
        field: z.string().regex(SETTING_KEY, "a sibling sub-field's key"),
        tag: z.string().regex(SETTING_TAG, "a tag is a short slug (browser)"),
      })
      .strict()
      .optional(),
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
    /** size: MB | GB | TB; duration: seconds | minutes | hours (display only). */
    unit: z.enum([...SIZE_UNITS, ...DURATION_UNITS]).optional(),
    /** size: bounded live by the free space where it applies. */
    boundBy: z.enum(SIZE_BOUNDS).optional(),
    /**
     * location: this capability is the engine on the storage computer and
     * keeps the location's folder in its own folder setting `setting`.
     */
    engine: z
      .object({
        setting: z.string().regex(SETTING_KEY, "a setting key"),
        /** The kind the library's items are (`itemKind` on its role). */
        itemKind: z
          .string()
          .regex(/^[a-z][a-z0-9-]{0,63}$/, "a kind's slug")
          .optional(),
      })
      .strict()
      .optional(),
    items: z
      .discriminatedUnion("type", [
        z.object({ type: z.literal("choice") }).strict(),
        z.object({ type: z.literal("app") }).strict(),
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
  const items = (f as SettingField).items?.type;
  return (
    f.type === "choice" ||
    f.type === "app" ||
    (f.type === "list" && (items === "choice" || items === "app"))
  );
}

/** Is it an app, or a list of apps (options carry icons)? */
function appField(f: SettingField | SettingObjectSubField): boolean {
  return (
    f.type === "app" ||
    (f.type === "list" && (f as SettingField).items?.type === "app")
  );
}

/** The types that take min and max. */
const BOUNDED_TYPES: readonly SettingType[] = ["number", "size", "duration"];

/** A setting is never a secret: its key or label named like a credential is refused. */
function credentialProblem(
  f: SettingField | SettingObjectSubField,
  path: Array<string | number>
): Problem[] {
  return isCredentialFieldName(f.key) || isCredentialFieldName(f.label)
    ? [
        [
          path,
          `${f.key} is named like a credential: a setting is never a secret (a credential is a capability param, kept in the vault)`,
        ],
      ]
    : [];
}

/** The rules between a field's keys, as `[path, message]` pairs. */
function fieldShapeProblems(
  f: SettingField | SettingObjectSubField,
  path: Array<string | number>,
  sub = false
): Problem[] {
  const out: Problem[] = [...credentialProblem(f, path)];
  const full = f as SettingField;
  const hasOptions = !!f.options;
  const hasFrom = !!full.choicesFrom;
  if (choiceField(f)) {
    if (hasOptions === hasFrom)
      out.push([
        path,
        "a choice takes its values from options or from choicesFrom, exactly one",
      ]);
  } else {
    if (hasOptions)
      out.push([[...path, "options"], "options are for a choice"]);
    if (hasFrom)
      out.push([[...path, "choicesFrom"], "choicesFrom is for a choice"]);
  }
  // The computer lists the choices only once the tool is installed: the
  // first install takes a typed value or the default. Not for a sub-field:
  // an item exists only once someone gives it (the list's default, or a
  // row the person adds and types), so `required` there means "every item
  // names one" and never blocks a first install.
  if (!sub && hasFrom && f.required && f.default === undefined)
    out.push([
      [...path, "choicesFrom"],
      "a choice from choicesFrom is listed by the computer only once the tool is installed: give it a default or make it optional",
    ]);
  if (
    !BOUNDED_TYPES.includes(f.type) &&
    (f.min !== undefined || f.max !== undefined)
  )
    out.push([path, "min and max are for a number, a size or a duration"]);
  if (
    (f.type === "size" || f.type === "duration") &&
    ((f.min !== undefined && (!Number.isInteger(f.min) || f.min < 0)) ||
      (f.max !== undefined && (!Number.isInteger(f.max) || f.max < 0)))
  )
    out.push([
      path,
      `the bounds of a ${f.type} are whole ${f.type === "size" ? "bytes" : "seconds"}, 0 or more`,
    ]);
  if (full.unit !== undefined) {
    const units: readonly string[] =
      f.type === "size"
        ? SIZE_UNITS
        : f.type === "duration"
          ? DURATION_UNITS
          : [];
    if (!units.includes(full.unit))
      out.push([
        [...path, "unit"],
        units.length > 0
          ? `a ${f.type} is shown in ${units.join(", ")}`
          : "unit is for a size or a duration",
      ]);
  }
  if (full.boundBy !== undefined && f.type !== "size")
    out.push([[...path, "boundBy"], "boundBy is for a size"]);
  if (full.engine !== undefined && f.type !== "location")
    out.push([[...path, "engine"], "engine is for a location"]);
  if (f.type === "location" && f.default !== undefined)
    out.push([
      [...path, "default"],
      "a location has no default: only the person knows their computers",
    ]);
  if (!appField(f) && f.options?.some((o) => o.icon !== undefined))
    out.push([[...path, "options"], "an icon is for an app's options"]);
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
    const subs = full.items.fields;
    subs.forEach((sub, i) => {
      const subPath = [...path, "items", "fields", i];
      if (keys.has(sub.key))
        out.push([
          [...subPath, "key"],
          `the key "${sub.key}" is declared twice`,
        ]);
      keys.add(sub.key);
      out.push(...fieldShapeProblems(sub, subPath, true));
      if (sub.showWhen) {
        const target = subs.find((x) => x.key === sub.showWhen!.field);
        if (
          !target ||
          target.key === sub.key ||
          (target.type !== "choice" && target.type !== "app")
        )
          out.push([
            [...subPath, "showWhen", "field"],
            `showWhen names a sibling choice or app sub-field: ${sub.showWhen.field} is ${
              !target
                ? "not one of its sub-fields"
                : target.key === sub.key
                  ? "this sub-field itself"
                  : `a ${target.type}`
            }`,
          ]);
      }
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
  // A location's engine keeps the folder in a folder setting of its own,
  // which always has a value (the pod sets it on the storage computer).
  decl.fields.forEach((f, i) => {
    // Data lives where an engine of this capability runs: a location says
    // which of its own folder settings keeps it there.
    if (f.type === "location" && !f.engine)
      out.push([
        ["fields", i, "engine"],
        "a location names its engine: { setting: <the folder setting the storage computer keeps it in> }",
      ]);
    const key = f.engine?.setting;
    if (key === undefined) return;
    const target = decl.fields.find((x) => x.key === key);
    if (!target || target.type !== "folder")
      out.push([
        ["fields", i, "engine", "setting"],
        `engine.setting names the folder setting the engine keeps the location in: ${key} is ${target ? `a ${target.type}` : "not declared"}`,
      ]);
    else if (!target.required && target.default === undefined)
      out.push([
        ["fields", i, "engine", "setting"],
        `the folder setting ${key} is required or has a default, so the engine always has a folder`,
      ]);
  });
  return out;
}

/** Why `value` is not a choice: a string of 1..200 with no control character. */
function choiceProblem(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0) return "a choice";
  if (value.length > SETTING_CHOICE_MAX)
    return `a choice of at most ${SETTING_CHOICE_MAX} characters`;
  if (SETTING_CONTROL_CHARS.test(value))
    return "a choice with no control characters";
  return null;
}

/**
 * Why `value` is not a value of this field, or null. A choice from a recipe
 * is checked for its type and length only (its values are known on the
 * computer).
 */
function valueProblem(
  f: SettingField | SettingObjectSubField,
  value: unknown
): string | null {
  const full = f as SettingField;
  const optionValues = f.options?.map((o) => o.value);
  switch (f.type) {
    case "text":
      if (typeof value !== "string" || value.length > SETTING_TEXT_MAX)
        return `a text of at most ${SETTING_TEXT_MAX} characters`;
      if (SETTING_CONTROL_CHARS.test(value))
        return "a text with no control characters (no newline, no tab)";
      if (f.required && value.trim().length === 0)
        return "filled in (it is required)";
      return null;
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
    case "size":
    case "duration": {
      const what = f.type === "size" ? "bytes" : "seconds";
      if (
        typeof value !== "number" ||
        !Number.isSafeInteger(value) ||
        value < 0
      )
        return `a whole number of ${what}, 0 or more`;
      if (f.min !== undefined && value < f.min)
        return `at least ${f.min} ${what}`;
      if (f.max !== undefined && value > f.max)
        return `at most ${f.max} ${what}`;
      return null;
    }
    case "location":
      return locationShapeProblem(value);
    case "app":
    case "choice": {
      const bad = choiceProblem(value);
      if (bad) return bad;
      return optionValues && !optionValues.includes(value as string)
        ? `one of ${optionValues.join(", ")}`
        : null;
    }
    case "folder":
      return folderPathProblem(value);
    case "list": {
      const max = full.maxItems ?? SETTING_LIST_MAX_ITEMS;
      if (!Array.isArray(value)) return "a list";
      if (value.length > max) return `a list of at most ${max} items`;
      if (full.items?.type === "choice" || full.items?.type === "app") {
        for (const item of value) {
          if (choiceProblem(item)) return "a list of choices";
          if (optionValues && !optionValues.includes(item as string))
            return `a list of: ${optionValues.join(", ")}`;
        }
        if (new Set(value).size !== value.length)
          return `a list with no repeated ${full.items.type}`;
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
    const v = Object.hasOwn(item, f.key) ? item[f.key] : f.default;
    if (v === undefined || v === null) {
      if (f.required) return `${f.key} is required`;
      continue;
    }
    const bad = valueProblem(f, v);
    if (bad) return `${f.key} must be ${bad}`;
  }
  return null;
}

/**
 * A list of objects with each bare-string item read as an object: `{ <the
 * first choice or app sub-field>: <string> }` (the value a declaration whose
 * list held plain apps kept: `apps: ["com.apple.mail"]`). Any other value as
 * it is. What the pod checks (`resolveSettings`) and what a form starts from
 * read it the same way.
 */
export function objectListItems(f: SettingField, value: unknown): unknown {
  if (f.items?.type !== "object" || !Array.isArray(value)) return value;
  const first = f.items.fields.find(
    (s) => s.type === "choice" || s.type === "app"
  );
  if (!first) return value;
  return value.map((item: unknown) =>
    typeof item === "string" ? { [first.key]: item } : item
  );
}

/** A list of objects with each item's sub-field defaults filled, like a top-level field's. */
function withSubDefaults(f: SettingField, value: unknown): unknown {
  if (f.items?.type !== "object" || !Array.isArray(value)) return value;
  const fields = f.items.fields;
  return (objectListItems(f, value) as unknown[]).map((item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    const out: Record<string, unknown> = {};
    for (const sub of fields) {
      const own = item as Record<string, unknown>;
      const v =
        Object.hasOwn(own, sub.key) && own[sub.key] !== null
          ? own[sub.key]
          : sub.default;
      if (v !== undefined) out[sub.key] = v;
    }
    // Keys it does not declare stay, so `objectProblem` names them.
    for (const [k, v] of Object.entries(item as Record<string, unknown>))
      if (!fields.some((s) => s.key === k)) out[k] = v;
    return out;
  });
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
 * what it kept before (`previous`, an update) over each field's default
 * (a list of objects: each item's sub-field defaults too). Strict: a key the
 * declaration does not have, a value of the wrong type or a required field
 * with no value is a problem, each named. A key given as `null` clears it
 * (then its default, if any, applies). Keys the declaration no longer has
 * are dropped from `previous` (a new definition removed them). With no
 * declaration, any value given is a problem and the values are `{}`.
 *
 * `placeholderKeys`: the settings a `{setting:<key>}` placeholder names
 * (`settingPlaceholderKeys`); such a value may not start with `-` (it fills
 * an argument of a program, where it would read as an option). Use
 * {@link resolveSettingsFor}, which reads both from the manifest.
 */
export function resolveSettings(
  decl: SettingsDeclaration | null | undefined,
  given: Record<string, unknown> | null | undefined,
  previous: Record<string, unknown> | null | undefined = null,
  placeholderKeys: ReadonlySet<string> = new Set()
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
    const kept =
      previous && Object.hasOwn(previous, f.key) ? previous[f.key] : undefined;
    const raw = Object.hasOwn(asked, f.key)
      ? asked[f.key] === null
        ? f.default
        : asked[f.key]
      : (kept ?? f.default);
    if (raw === undefined || raw === null) {
      if (f.required)
        problems.push({ key: f.key, message: `${f.label} is required` });
      continue;
    }
    const v = withSubDefaults(f, raw);
    const bad = valueProblem(f, v);
    if (bad) {
      problems.push({ key: f.key, message: `${f.label} must be ${bad}` });
      continue;
    }
    if (placeholderKeys.has(f.key) && settingText(v).startsWith("-")) {
      problems.push({
        key: f.key,
        message: `${f.label} cannot start with "-": it is passed to the tool's program, where it would read as an option`,
      });
      continue;
    }
    values[f.key] = v;
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, values };
}

/**
 * A computer block stored on a capability (or an installation's approved
 * snapshot) that does not pass its schema: a LOUD refusal, never "none".
 * The schema may have tightened since the block was stored; an ask, an
 * approval or a card that read it as absent would wipe the person's
 * settings or hide a login item.
 */
export class ComputerBlockError extends Error {
  constructor(
    readonly block: "settings" | "postInstall" | "loginItem",
    readonly problems: string[]
  ) {
    super(
      `its ${block} block does not pass the computer contract any more (${problems.join("; ")}): the capability's definition must be fixed`
    );
    this.name = "ComputerBlockError";
  }
}

/** The zod issues of a failed parse, one line each. */
export function issueLines(error: z.ZodError): string[] {
  return error.issues.map((i) =>
    i.path.length > 0 ? `${i.path.join(".")}: ${i.message}` : i.message
  );
}

/**
 * The settings declaration a computer block carries; null when it declares
 * none. Throws {@link ComputerBlockError} when it declares one that does not
 * pass the schema.
 */
export function settingsDeclarationOf(
  manifest: Record<string, unknown> | null | undefined
): SettingsDeclaration | null {
  const raw = manifest?.settings;
  if (raw === undefined || raw === null) return null;
  const parsed = settingsDeclarationSchema.safeParse(raw);
  if (!parsed.success)
    throw new ComputerBlockError("settings", issueLines(parsed.error));
  return parsed.data;
}

/**
 * The declaration's version as the computer receives it, read without the
 * schema (the lease never fails on a block): `settings.version`, 1 when it
 * states none, null when there is no `settings` block.
 */
export function rawSettingsVersion(
  manifest: Record<string, unknown> | null | undefined
): number | null {
  const raw = manifest?.settings;
  if (!raw || typeof raw !== "object") return null;
  const v = (raw as { version?: unknown }).version;
  return typeof v === "number" && Number.isInteger(v) && v >= 1 ? v : 1;
}

/** The setting keys a string names (`{setting:<key>}`), in order. */
export function settingRefs(text: string): string[] {
  return [...text.matchAll(settingPlaceholderPattern())].map((m) => m[1]!);
}

/**
 * Every setting a `{setting:<key>}` placeholder names in these computer
 * blocks, at the sites `SETTING_PLACEHOLDER_SITES` allows (login item args,
 * filesystem paths, recipe args). Read without the schema.
 */
export function settingPlaceholderKeys(
  manifest: Record<string, unknown> | null | undefined
): Set<string> {
  const keys = new Set<string>();
  const add = (text: unknown) => {
    if (typeof text === "string") settingRefs(text).forEach((k) => keys.add(k));
  };
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  const field = (v: unknown, k: string): unknown =>
    v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined;
  const m = manifest ?? {};
  const loginItem = field(m, "loginItem");
  if (loginItem && typeof loginItem === "object")
    for (const item of Object.values(loginItem))
      list(field(item, "args")).forEach(add);
  for (const entry of list(field(field(m, "permissions"), "filesystem")))
    add(field(entry, "path"));
  for (const recipe of list(field(m, "recipes")))
    for (const step of list(field(recipe, "steps")))
      list(field(step, "args")).forEach(add);
  return keys;
}

/**
 * THE resolution an ask and an approval use: the manifest's declaration
 * (a broken one throws {@link ComputerBlockError}) and the settings its
 * placeholders name, then {@link resolveSettings}.
 */
export function resolveSettingsFor(
  manifest: Record<string, unknown> | null | undefined,
  given: Record<string, unknown> | null | undefined,
  previous: Record<string, unknown> | null | undefined = null
): ResolvedSettings {
  return resolveSettings(
    settingsDeclarationOf(manifest),
    given,
    previous,
    settingPlaceholderKeys(manifest)
  );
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
 * changes what runs as the install, and a pinned script keeps its argv. The
 * setting it names is required or has a default: a placeholder always has a
 * value to fill.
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
    return `{setting:${key}} is a ${f.type}: a placeholder names a single value (text, number, boolean, choice, folder, size, duration or app)`;
  if (!f.required && f.default === undefined)
    return `{setting:${key}} names an optional setting with no default: make it required or give it a default, so the placeholder always has a value`;
  return null;
}

/** A setting's value as text, before it fills a placeholder (no expansion). */
export function settingText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/**
 * `~`, `~/…`, `{home}` and `{home}/…` with the computer's home folder; any
 * other path as it is. The ONE expansion of a folder setting
 * ({@link settingArgument}).
 */
export function expandHome(path: string, home: string): string {
  const base = home.replace(/(?<!\/)\/+$/, "") || "/";
  const m = /^(~|\{home\})(\/.*)?$/.exec(path);
  if (!m) return path;
  return m[2] ? `${base === "/" ? "" : base}${m[2]}` : base;
}

/** What filling a `{setting:<key>}` needs on the computer. */
export interface SettingFillContext {
  /** `manifest.settings` of the approved snapshot (`settingsDeclarationOf`). */
  declaration: SettingsDeclaration | null;
  /** `installation.settings` as leased. */
  values: Record<string, unknown>;
  /** The person's home folder on this computer, to expand a folder value. */
  home?: string;
}

/**
 * THE text a `{setting:<key>}` fills, on the computer: its value (else its
 * default) as text; a folder with `~` / `{home}` expanded
 * ({@link expandHome}). Throws, naming the key, when it is not a declared
 * scalar, has no value, holds a control character, or starts with `-`
 * (it would read as an option of the program). Used by `renderRecipe`
 * (recipe args) and `fillComputerText` (login item args, filesystem
 * paths), so the runner has one way to fill a setting and cannot skip a
 * check.
 */
export function settingArgument(key: string, ctx: SettingFillContext): string {
  const f = ctx.declaration?.fields.find((x) => x.key === key);
  if (!f) throw new Error(`the setting ${key} is not declared`);
  if (!(SCALAR_SETTING_TYPES as readonly string[]).includes(f.type))
    throw new Error(
      `the setting ${key} is a ${f.type}: it fills no placeholder`
    );
  const own = Object.hasOwn(ctx.values, key) ? ctx.values[key] : undefined;
  const value = own ?? f.default;
  if (value === undefined || value === null || typeof value === "object")
    throw new Error(`the installation has no value for the setting ${key}`);
  let text = settingText(value);
  if (f.type === "folder") {
    if (/^(~|\{home\})(\/|$)/.test(text)) {
      if (!ctx.home)
        throw new Error(
          `the setting ${key} is in the home folder (${text}): the runner gives its home to expand it`
        );
      text = expandHome(text, ctx.home);
    }
  }
  if (SETTING_CONTROL_CHARS.test(text))
    throw new Error(`the setting ${key} holds a control character`);
  if (text.startsWith("-"))
    throw new Error(
      `the setting ${key} (${JSON.stringify(text)}) starts with "-": it would read as an option`
    );
  return text;
}
