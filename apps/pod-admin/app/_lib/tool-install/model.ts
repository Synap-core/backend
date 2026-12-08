/**
 * The one install flow of a tool onto a computer (decision 8023c577), as pod
 * admin draws it: the marketplace page's "Install on a computer" and the
 * computer page's "Installed here". Pure: what each setting is drawn as, the
 * draft a form holds, what is sent, problems by field, the marks of an
 * installation. The rules themselves are the pod's (`@synap-core/types/
 * capability-manifest`, checked again by `installations.request`): nothing
 * here decides whether a value is valid, it only draws.
 *
 * Wire shapes are read off the generated `AppRouter` (`installations.*`),
 * never re-declared.
 */

import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@synap-core/api-types";
import {
  DURATION_UNIT_SECONDS,
  folderPathProblem,
  SIZE_UNIT_BYTES,
  settingFormField,
  type DurationUnit,
  type SettingField,
  type SettingsDeclaration,
  type SizeUnit,
} from "@synap-core/types/capability-manifest";

type Installations = inferRouterOutputs<AppRouter>["installations"];
export type ToolPlacement = NonNullable<Installations["forCapability"]>;
export type InstallationRow = Installations["list"][number];
export type RequestAnswer = Installations["request"];
export type InstallConsent = ToolPlacement["consent"];
export type ComputerChoice = ToolPlacement["computers"][number];
export type LocationTarget = NonNullable<
  ToolPlacement["locationTargets"]
>[number];
export type SettingsProblem = { key: string | null; message: string };

// ── What each setting is drawn as ───────────────────────────────────────────

export type FieldControl =
  | "text"
  | "number"
  | "switch"
  /** A choice among the declared options. */
  | "choice"
  /** A choice whose options the computer lists once installed: typed. */
  | "typedChoice"
  | "folder"
  /** A list of declared options, several picked. */
  | "choiceList"
  /** A list of choices the computer lists once installed: typed, one per line. */
  | "typedChoiceList"
  /** A list of small objects (rows of sub-fields). */
  | "objectList"
  /** A number of bytes, typed in its unit (`settingUnit`). */
  | "size"
  /** A number of seconds, typed in its unit (`settingUnit`). */
  | "duration"
  /** One of the person's computers and a folder on it. */
  | "computerFolder";

/**
 * What one declared setting is drawn as, from the ONE mapping onto the
 * shared form vocabulary (`settingFormField`, `@synap-core/types`): pod
 * admin only picks its HeroUI control for each form type (the form lane
 * replaces these controls with the shared renderer). Exhaustive: a form type
 * this switch does not draw fails the build (`never`).
 */
export function fieldControl(field: SettingField): FieldControl {
  const form = settingFormField(field);
  if (!form) return "objectList";
  const fromComputer = !!form.constraints?.choicesFrom;
  switch (form.type) {
    case "text":
      return field.type === "folder" ? "folder" : "text";
    case "number":
      return "number";
    case "boolean":
      return "switch";
    case "enum":
    case "app":
      if (form.constraints?.multiple)
        return fromComputer ? "typedChoiceList" : "choiceList";
      return fromComputer ? "typedChoice" : "choice";
    case "tags":
      return fromComputer ? "typedChoiceList" : "choiceList";
    case "size":
      return "size";
    case "duration":
      return "duration";
    case "computer-folder":
      return "computerFolder";
    case "date":
    case "status":
    case "priority":
    case "person":
    case "url":
    case "email":
    case "phone":
    case "currency":
    case "rating":
    case "entity-link":
    case "richtext":
    case "secret":
      // No setting maps to these (`settingsToFormSpec`): typed as text.
      return "text";
    default: {
      const never: never = form.type;
      throw new Error(`fieldControl: no control for ${String(never)}`);
    }
  }
}

/** The unit a size or a duration is typed in (the shared mapping's), else null. */
export function settingUnit(field: SettingField): string | null {
  return settingFormField(field)?.constraints?.unit ?? null;
}

/** One unit of a size or a duration, in its base (bytes, seconds). */
function unitFactor(field: SettingField): number {
  const unit = settingUnit(field);
  if (field.type === "size") return SIZE_UNIT_BYTES[unit as SizeUnit] ?? 1;
  if (field.type === "duration")
    return DURATION_UNIT_SECONDS[unit as DurationUnit] ?? 1;
  return 1;
}

/** A location as the form holds it: a computer and a folder, each possibly blank. */
export interface ComputerFolderDraft {
  computerId: string;
  path: string;
}

/** Is this draft a location's? */
export function isComputerFolderDraft(
  v: DraftValue | undefined
): v is ComputerFolderDraft {
  return !!v && typeof v === "object" && !Array.isArray(v) && "path" in v;
}

/**
 * The note under a `choicesFrom` field: before the first install the
 * computer cannot list its choices (it runs only installed tools), so the
 * person types a value or keeps the default; on a later edit the computer's
 * list is not offered here yet either. Null for any other field.
 */
export function choicesNote(
  field: SettingField,
  firstInstall: boolean
): "later" | "notYet" | null {
  if (!field.choicesFrom) return null;
  return firstInstall ? "later" : "notYet";
}

// ── The draft a form holds ──────────────────────────────────────────────────

/**
 * One field's value as the form holds it: text inputs hold their text (a
 * number too, so "1e" is not lost while typed), a switch a boolean, a list of
 * choices the picked values, a typed list its lines, a list of objects its
 * rows (each sub-field as text or boolean).
 */
export type DraftValue =
  | string
  | boolean
  | string[]
  | Array<Record<string, string | boolean>>
  | ComputerFolderDraft;
export type Draft = Record<string, DraftValue>;

function asDraft(field: SettingField, value: unknown): DraftValue {
  const control = fieldControl(field);
  if (control === "switch") return value === true;
  if (control === "computerFolder") {
    const v = (value ?? {}) as Partial<ComputerFolderDraft>;
    return {
      computerId: typeof v.computerId === "string" ? v.computerId : "",
      path: typeof v.path === "string" ? v.path : "",
    };
  }
  if (control === "size" || control === "duration")
    return typeof value === "number"
      ? String(+(value / unitFactor(field)).toFixed(3))
      : "";
  if (control === "choiceList")
    return Array.isArray(value) ? value.map(String) : [];
  if (control === "typedChoiceList")
    return Array.isArray(value) ? value.map(String).join("\n") : "";
  if (control === "objectList") {
    if (!Array.isArray(value) || field.items?.type !== "object") return [];
    const subs = field.items.fields;
    return value.map((item) => {
      const row: Record<string, string | boolean> = {};
      for (const sub of subs) {
        const v = (item as Record<string, unknown> | null)?.[sub.key];
        row[sub.key] =
          sub.type === "boolean"
            ? v === true
            : v === undefined || v === null
              ? ""
              : String(v);
      }
      return row;
    });
  }
  return value === undefined || value === null ? "" : String(value);
}

/**
 * The form's starting values: what the installation keeps (`current`, an
 * edit), else each field's default (a first install). A field with neither
 * starts empty: never a guessed value.
 */
export function initialDraft(
  decl: SettingsDeclaration,
  current: Record<string, unknown> | null
): Draft {
  const draft: Draft = {};
  for (const f of decl.fields) {
    const has = current && Object.hasOwn(current, f.key);
    draft[f.key] = asDraft(f, has ? current![f.key] : f.default);
  }
  return draft;
}

/** A blank sub-field row for a list of objects (each sub-field's default). */
export function blankRow(
  field: SettingField
): Record<string, string | boolean> {
  const row: Record<string, string | boolean> = {};
  if (field.items?.type !== "object") return row;
  for (const sub of field.items.fields)
    row[sub.key] =
      sub.type === "boolean"
        ? sub.default === true
        : sub.default === undefined
          ? ""
          : String(sub.default);
  return row;
}

/** A text the person typed as a number; text that is not one is sent as is (the pod says why). */
function numberOf(text: string): number | string {
  const n = Number(text.trim());
  return text.trim() !== "" && Number.isFinite(n) ? n : text;
}

/** One field's draft as the value the pod receives; undefined = "say nothing". */
function wireValue(
  field: SettingField,
  value: DraftValue | undefined
): unknown {
  const control = fieldControl(field);
  if (value === undefined) return undefined;
  switch (control) {
    case "switch":
      return value === true;
    case "number":
      return typeof value === "string" && value.trim() === ""
        ? undefined
        : numberOf(String(value));
    case "size":
    case "duration": {
      // Typed in its unit, sent in its base (bytes, seconds), whole.
      if (typeof value !== "string" || value.trim() === "") return undefined;
      const n = numberOf(value);
      return typeof n === "number" ? Math.round(n * unitFactor(field)) : n;
    }
    case "computerFolder":
      return isComputerFolderDraft(value) &&
        value.computerId !== "" &&
        value.path.trim() !== ""
        ? { computerId: value.computerId, path: value.path.trim() }
        : undefined;
    case "choiceList":
      return Array.isArray(value) && value.length > 0 ? value : undefined;
    case "typedChoiceList": {
      const lines = String(value)
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      return lines.length > 0 ? lines : undefined;
    }
    case "objectList": {
      if (!Array.isArray(value) || value.length === 0) return undefined;
      if (field.items?.type !== "object") return undefined;
      const subs = field.items.fields;
      return (value as Array<Record<string, string | boolean>>).map((row) => {
        const out: Record<string, unknown> = {};
        for (const sub of subs) {
          const v = row[sub.key];
          if (sub.type === "boolean") out[sub.key] = v === true;
          else if (typeof v === "string" && v.trim() !== "")
            out[sub.key] = sub.type === "number" ? numberOf(v) : v;
        }
        return out;
      });
    }
    default:
      return typeof value === "string" && value.trim() === ""
        ? undefined
        : String(value);
  }
}

/** JSON with every object's keys sorted: the same value reads the same, whatever its key order. */
function canonical(value: unknown): string {
  const sort = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sort)
      : v !== null && typeof v === "object"
        ? Object.fromEntries(
            Object.keys(v as Record<string, unknown>)
              .sort()
              .map((k) => [k, sort((v as Record<string, unknown>)[k])])
          )
        : v;
  return JSON.stringify(sort(value ?? null));
}

/** Two setting values are the same, whatever the key order of their objects. */
export const sameSetting = (a: unknown, b: unknown) =>
  canonical(a) === canonical(b);

/** Nothing said: no value, or an empty list (a list's "empty" is its blank). */
const isBlank = (v: unknown) =>
  v === undefined || v === null || (Array.isArray(v) && v.length === 0);

/**
 * What the form sends as `settings`: ONLY the fields the person changed
 * from where the form started (`start`, `initialDraft`), compared by value
 * whatever the key order, so opening a tool and saving nothing sends
 * nothing, and a field never touched (a boolean, a default) is never sent:
 * the pod applies the kept value or the default itself.
 *
 * A changed field that was emptied: on a first install (`current` null) it
 * says nothing (its default applies); on an edit (`current` = what the
 * installation keeps) it is sent as `null` when something was kept (clear
 * it). Sending only the changed keys means a change made meanwhile to
 * another key is never overwritten. An empty list is blank, like an empty
 * text.
 */
export function settingsToSend(
  decl: SettingsDeclaration,
  draft: Draft,
  start: Draft,
  current: Record<string, unknown> | null
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of decl.fields) {
    const v = wireValue(f, draft[f.key]);
    if (sameSetting(v, wireValue(f, start[f.key]))) continue;
    if (v !== undefined) {
      out[f.key] = v;
      continue;
    }
    if (current === null) continue;
    const kept = Object.hasOwn(current, f.key) ? current[f.key] : undefined;
    if (!isBlank(kept)) out[f.key] = null;
  }
  return out;
}

// ── Problems, by field ──────────────────────────────────────────────────────

/**
 * The pod's `INVALID_SETTINGS` problems split by field: each declared key's
 * messages, and the rest (`key: null`, or a key the form does not draw)
 * shown above the form, so none is dropped.
 */
export function problemsByField(
  decl: SettingsDeclaration | null,
  problems: readonly SettingsProblem[]
): { byKey: Record<string, string[]>; whole: string[] } {
  const keys = new Set(decl?.fields.map((f) => f.key) ?? []);
  const byKey: Record<string, string[]> = {};
  const whole: string[] = [];
  for (const p of problems) {
    if (p.key && keys.has(p.key)) (byKey[p.key] ??= []).push(p.message);
    else whole.push(p.key ? `${p.key}: ${p.message}` : p.message);
  }
  return { byKey, whole };
}

/** A folder the person typed that the pod will refuse (its own rule, read here only to warn early). */
export function folderLooksWrong(value: DraftValue | undefined): boolean {
  return (
    typeof value === "string" &&
    value !== "" &&
    folderPathProblem(value) !== null
  );
}

/** What the tool may do in the folder a setting names (`consent.folders`). */
export function folderAccessOf(
  consent: Pick<InstallConsent, "folders"> | null,
  key: string
): "r" | "rw" | null {
  let access: "r" | "rw" | null = null;
  for (const f of consent?.folders ?? []) {
    if (f.settingKey !== key) continue;
    if (f.access === "rw") return "rw";
    access = "r";
  }
  return access;
}

// ── Consent for one computer ────────────────────────────────────────────────

/**
 * The consent facts for the system of the chosen computer: its install
 * steps (null when it declares none for that system), the folders with the
 * path the person typed for a folder setting, the login item when it is
 * declared for that system, and its post-install steps.
 */
export function consentFor(
  consent: InstallConsent,
  os: string | null,
  draft: Draft
): {
  steps: InstallConsent["systems"][number]["steps"] | null;
  folders: Array<{ path: string | null; access: "r" | "rw" }>;
  network: string[];
  devices: string[];
  loginItem: NonNullable<InstallConsent["loginItem"]> | null;
  postInstall: InstallConsent["postInstall"][number] | null;
} {
  const system = consent.systems.find((s) => s.os === os);
  return {
    steps: system ? system.steps : null,
    folders: consent.folders.map((f) => {
      if (!f.settingKey) return { path: f.path, access: f.access };
      const typed = draft[f.settingKey];
      return {
        path: typeof typed === "string" && typed.trim() ? typed.trim() : null,
        access: f.access,
      };
    }),
    network: consent.network,
    devices: consent.devices,
    loginItem:
      consent.loginItem &&
      os &&
      (consent.loginItem.systems as string[]).includes(os)
        ? consent.loginItem
        : null,
    postInstall: consent.postInstall.find((p) => p.os === os) ?? null,
  };
}

// ── An installation's marks ─────────────────────────────────────────────────

/**
 * What an installation row says, in order of what a person acts on: the
 * pod's word on a pod-filed ask that needs them (`statusDetail`), then why it
 * is not healthy (`healthDetail`), then the tool's own state when it is not
 * simply running, then a broken post-install block. Each is a fact the pod
 * returned; nothing is derived here but the order.
 */
export function installationNotes(
  row: InstallationRow
): Array<
  | { kind: "statusDetail"; text: string }
  | { kind: "health"; text: string }
  | { kind: "tool"; state: "paused" | "stopped"; reason: string | null }
  | { kind: "postInstallProblem"; text: string }
> {
  const out: ReturnType<typeof installationNotes> = [];
  if (row.statusDetail)
    out.push({ kind: "statusDetail", text: row.statusDetail });
  // A stopped tool's reason IS the degraded health's detail: said once.
  const toolSaysIt =
    row.toolState?.state === "stopped" && row.health === "degraded";
  if (row.healthDetail && !toolSaysIt && row.healthDetail !== row.statusDetail)
    out.push({ kind: "health", text: row.healthDetail });
  if (row.toolState && row.toolState.state !== "running")
    out.push({
      kind: "tool",
      state: row.toolState.state,
      reason: row.toolState.reason,
    });
  if (row.postInstallProblem)
    out.push({ kind: "postInstallProblem", text: row.postInstallProblem });
  return out;
}

/**
 * The installation's one state mark: its lifecycle while it is not
 * installed; once installed, its health when it is not ok, else the tool's
 * own pause; nothing when all is well (an empty mark reads "all good").
 * The words and tones come from the caller's vocabulary doors.
 */
export function installationMarkToken(row: InstallationRow): string | null {
  if (row.status !== "installed") return row.status;
  if (row.health && row.health !== "ok") return row.health;
  if (row.toolState?.state === "paused") return "paused";
  return null;
}

/** The versions line: observed, else approved, else nothing. A content hash (`h-…`) is not a version a person reads. */
export function versionOf(row: InstallationRow): string | null {
  const v = row.observedVersion ?? row.desiredVersion;
  return v && !v.startsWith("h-") ? v : null;
}

// ── After an answer ─────────────────────────────────────────────────────────

/**
 * What an install answer changed, so the card reads again only that: the
 * installations on any outcome but a plain refusal; the pod's copy of the
 * capability when it was added from the catalog (even when the install
 * itself was then refused: it is on the pod now); the card itself when its
 * definition moved (`DEFINITION_CHANGED`: it reloads with what installs
 * now, and the person reads it again). And the words the card says.
 */
export function afterAnswer(out: RequestAnswer): {
  reload: Array<"installations" | "marketplace" | "capabilities">;
  say:
    | "done"
    | "proposed"
    | "fixFields"
    | "changed"
    | "addedNotInstalled"
    | "refused";
} {
  const added =
    (out.status === "approved" || out.status === "refused") && out.addedToPod;
  const reload: Array<"installations" | "marketplace" | "capabilities"> = [];
  if (out.status !== "refused" || added || out.code === "DEFINITION_CHANGED")
    reload.push("installations");
  if (added) reload.push("marketplace", "capabilities");
  const say =
    out.status === "approved"
      ? "done"
      : out.status === "proposed"
        ? "proposed"
        : out.code === "INVALID_SETTINGS"
          ? "fixFields"
          : out.code === "DEFINITION_CHANGED"
            ? "changed"
            : out.addedToPod
              ? "addedNotInstalled"
              : "refused";
  return { reload, say };
}

/** How many rows a section shows before "Show all". */
export const INSTALLED_PREVIEW = 5;
