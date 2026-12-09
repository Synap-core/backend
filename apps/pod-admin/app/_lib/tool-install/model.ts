/**
 * The one install flow of a tool onto a computer (decision 8023c577), as pod
 * admin draws it: the marketplace page's "Install on a computer" and the
 * computer page's "Installed here". Pure: the form's rows (the ONE mapping
 * `settingsToFormSpec` onto the shared form vocabulary), the draft a form
 * holds, where a size or a location applies (free space), what is sent, problems by field, the marks of an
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
  SIZE_UNIT_BYTES,
  type DurationUnit,
  type FormField,
  type SizeUnit,
} from "@synap-core/types/form-spec";
import {
  folderPathProblem,
  settingsToFormSpec,
  type SettingField,
  type SettingsDeclaration,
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

// ── The form: the shared vocabulary, one field per setting ──────────────────

/**
 * One row of a tool's settings form, in declaration order. A setting the
 * shared mapping draws is a `field` of THE form vocabulary
 * (`settingsToFormSpec`, `@synap-core/types/form-spec`): pod admin never
 * maps a setting type itself. A list of objects is the one shape the flat
 * form does not carry (`unmapped`): it stays an `objectList` of sub-field
 * rows (the screen recorder's window titles), so nothing a person could
 * edit before is lost.
 */
export type FormRow =
  | { kind: "field"; field: FormField }
  | { kind: "objectList"; setting: SettingField };

/** The rows of a declaration's form, from the ONE mapping. */
export function formRows(decl: SettingsDeclaration): FormRow[] {
  const { spec } = settingsToFormSpec(decl);
  const byKey = new Map(spec.fields.map((f) => [f.key, f]));
  return decl.fields.map((s): FormRow => {
    const field = byKey.get(s.key);
    return field
      ? { kind: "field", field }
      : { kind: "objectList", setting: s };
  });
}

/** The keys a folder setting holds (a host folder: its rules and access are said). */
export function folderKeys(decl: SettingsDeclaration): Set<string> {
  return new Set(
    decl.fields.filter((f) => f.type === "folder").map((f) => f.key)
  );
}

/** A field whose choices the computer lists (`choicesFrom`): typed for now. */
export const choicesFromComputer = (field: FormField) =>
  !!field.constraints?.choicesFrom;

/** A field that holds several values (tags, or an app with `multiple`). */
export const holdsMany = (field: FormField) =>
  field.type === "tags" ||
  (field.type === "app" && field.constraints?.multiple === true);

/**
 * The note under a `choicesFrom` field: before the first install the
 * computer cannot list its choices (it runs only installed tools), so the
 * person types a value or keeps the default; on a later edit the computer's
 * list is not offered here yet either. Null for any other field.
 */
export function choicesNote(
  field: FormField,
  firstInstall: boolean
): "later" | "notYet" | null {
  if (!choicesFromComputer(field)) return null;
  return firstInstall ? "later" : "notYet";
}

/** One unit of a size or a duration, in its base (bytes, seconds); 1 otherwise. */
export function unitFactor(field: FormField): number {
  const unit = field.constraints?.unit;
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

// ── Where a size or a location applies: the computers and their free space ──

export type KnownFolder = LocationTarget["folders"][number];

/**
 * The folder a computer reported that holds `path` (the path itself or its
 * nearest parent it reported), when its free space is known. A sub-folder
 * sits on its parent's disk, so its free space is the parent's. On macOS
 * the disk ignores case (`/Users/Me` is `/users/me`), so the match does too.
 */
export function folderHolding(
  target: LocationTarget | null | undefined,
  path: string
): KnownFolder | null {
  const fold = (p: string) => (target?.os === "darwin" ? p.toLowerCase() : p);
  const want = fold(path.trim().replace(/\/+$/, ""));
  if (!target || !want) return null;
  let best: KnownFolder | null = null;
  for (const f of target.folders) {
    if (f.freeBytes === null) continue;
    const at = fold(f.path.replace(/\/+$/, "")) || "/";
    const holds = want === at || want.startsWith(at === "/" ? "/" : `${at}/`);
    if (holds && (!best || at.length > best.path.replace(/\/+$/, "").length))
      best = f;
  }
  return best;
}

/**
 * The free space a size bound by `freeSpace` is capped by, and where it was
 * read:
 *   known    a folder's last check (`checkedAt`, said with it): the
 *            location this form names (its computer and folder); a form
 *            with no location: the computer it installs on (its most
 *            recently checked folder)
 *   unknown  the computers were read, but nothing answers: the form's
 *            location is still blank (never the install computer's disk
 *            instead: the data goes to the location), or no folder check
 *   unread   the pod did not send the computers (`locationTargets` null):
 *            never shown as "no free space"
 *
 * The contract's `boundBy: "freeSpace"` names no setting or folder it
 * applies to; this order is pod admin's reading of it (pod finding
 * 72123153).
 */
export type FreeSpace =
  | {
      state: "known";
      freeBytes: number;
      path: string;
      computerName: string;
      checkedAt: string;
    }
  | { state: "unknown" }
  | { state: "unread" };

export function freeSpaceFor(
  rows: readonly FormRow[],
  draft: Draft,
  targets: readonly LocationTarget[] | null,
  installComputerId: string | null
): FreeSpace {
  if (targets === null) return { state: "unread" };
  const location = rows.find(
    (r) => r.kind === "field" && r.field.type === "computer-folder"
  );
  if (location?.kind === "field") {
    const v = draft[location.field.key];
    if (!isComputerFolderDraft(v) || !v.computerId || !v.path.trim())
      return { state: "unknown" };
    const target = targets.find((t) => t.id === v.computerId) ?? null;
    const f = folderHolding(target, v.path);
    return f && target
      ? {
          state: "known",
          freeBytes: f.freeBytes!,
          path: f.path,
          computerName: target.name,
          checkedAt: f.checkedAt,
        }
      : { state: "unknown" };
  }
  const target = targets.find((t) => t.id === installComputerId) ?? null;
  const latest = (target?.folders ?? [])
    .filter((f) => f.freeBytes !== null)
    .sort((a, b) => b.checkedAt.localeCompare(a.checkedAt))[0];
  return latest && target
    ? {
        state: "known",
        freeBytes: latest.freeBytes!,
        path: latest.path,
        computerName: target.name,
        checkedAt: latest.checkedAt,
      }
    : { state: "unknown" };
}

/**
 * The largest value a size field may take, in its unit: the declared max,
 * capped by the free space where it applies (`boundBy: "freeSpace"`).
 * Null when neither is known (no slider is drawn without an end).
 */
export function sizeCeiling(field: FormField, free: FreeSpace): number | null {
  const factor = unitFactor(field);
  const declared =
    field.constraints?.max !== undefined ? field.constraints.max : null;
  const bound =
    field.constraints?.boundBy === "freeSpace" && free.state === "known"
      ? free.freeBytes
      : null;
  const bytes =
    declared !== null && bound !== null
      ? Math.min(declared, bound)
      : (declared ?? bound);
  return bytes === null ? null : +(bytes / factor).toFixed(3);
}

// ── What the form shows at rest (rule surfaces §3: at most 15 controls) ────

/**
 * The form's share of the card's 15-control budget: the card keeps three
 * for itself (the computer pick, the one action, the "more settings"
 * disclosure).
 */
export const FORM_CONTROL_BUDGET = 12;

/** How many controls one row draws at rest (a chip's remove button counts). */
export function restingControls(
  row: FormRow,
  draft: Draft,
  free: FreeSpace
): number {
  const value = draft[row.kind === "field" ? row.field.key : row.setting.key];
  if (row.kind === "objectList") {
    const subs =
      row.setting.items?.type === "object" ? row.setting.items.fields : [];
    const rows = Array.isArray(value) ? value.length : 0;
    return rows * (subs.length + 1) + 1;
  }
  const f = row.field;
  if (f.type === "computer-folder") return 2;
  if (f.type === "size") {
    const ceiling = sizeCeiling(f, free);
    const floor = (f.constraints?.min ?? 0) / unitFactor(f);
    return ceiling !== null && ceiling > floor ? 2 : 1;
  }
  if (holdsMany(f) && !(f.type === "tags" && f.constraints?.options))
    return (Array.isArray(value) ? value.length : 0) + 1;
  return 1;
}

/**
 * The rows folded behind "more settings": none while the form fits its
 * budget; over it, every row the tool sets by itself (a declared default,
 * not required). What needs the person (required, no default) stays in
 * view, and so do a list of rows and a location: what the tool works on
 * (the recorder's apps) and where its data lives are the person's choice,
 * never a tuning knob, even with a default. The form also keeps in view a
 * folded row the pod refused. Read once
 * when the form opens (the form latches it), so a row never vanishes while
 * the person types.
 */
export function foldedKeys(
  rows: readonly FormRow[],
  draft: Draft,
  free: FreeSpace,
  defaults: Record<string, unknown>
): Set<string> {
  const total = rows.reduce((n, r) => n + restingControls(r, draft, free), 0);
  if (total <= FORM_CONTROL_BUDGET) return new Set();
  const out = new Set<string>();
  for (const r of rows) {
    if (
      r.kind === "objectList" ||
      (r.kind === "field" && r.field.type === "computer-folder")
    )
      continue;
    const key = r.kind === "field" ? r.field.key : r.setting.key;
    const required =
      r.kind === "field"
        ? r.field.required === true
        : r.setting.required === true;
    if (Object.hasOwn(defaults, key) && !required) out.add(key);
  }
  return out;
}

// ── The draft a form holds ──────────────────────────────────────────────────

/**
 * One field's value as the form holds it: text inputs hold their text (a
 * number too, so "1e" is not lost while typed; a size or a duration in its
 * unit), a switch a boolean, a field of several values (tags, apps) the
 * values, a location its computer and folder, a list of objects its rows
 * (each sub-field as text or boolean).
 */
export type DraftValue =
  | string
  | boolean
  | string[]
  | Array<Record<string, string | boolean>>
  | ComputerFolderDraft;
export type Draft = Record<string, DraftValue>;

/** A form field's kept value as the form holds it. Exhaustive over the form vocabulary. */
function fieldDraft(field: FormField, value: unknown): DraftValue {
  const text = value === undefined || value === null ? "" : String(value);
  switch (field.type) {
    case "boolean":
      return value === true;
    case "computer-folder": {
      const v = (value ?? {}) as Partial<ComputerFolderDraft>;
      return {
        computerId: typeof v.computerId === "string" ? v.computerId : "",
        path: typeof v.path === "string" ? v.path : "",
      };
    }
    case "size":
    case "duration":
      return typeof value === "number"
        ? String(+(value / unitFactor(field)).toFixed(3))
        : "";
    case "tags":
    case "app":
      if (holdsMany(field))
        return Array.isArray(value) ? value.map(String) : [];
      return text;
    case "text":
    case "number":
    case "date":
    case "enum":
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
      return text;
    default: {
      const never: never = field.type;
      throw new Error(`fieldDraft: no draft for ${String(never)}`);
    }
  }
}

/** A list of objects' kept value as rows of sub-field drafts. */
function objectRows(
  setting: SettingField,
  value: unknown
): Array<Record<string, string | boolean>> {
  if (!Array.isArray(value) || setting.items?.type !== "object") return [];
  const subs = setting.items.fields;
  return value.map((item) => {
    const row: Record<string, string | boolean> = {};
    for (const sub of subs) {
      // A sub-field the item does not carry (or carries as null) starts at
      // its default, as a new row does (`blankRow`) and as the pod fills it
      // (`resolveSettings`).
      const own = (item as Record<string, unknown> | null)?.[sub.key];
      const v = own === undefined || own === null ? sub.default : own;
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

const rowKey = (r: FormRow) =>
  r.kind === "field" ? r.field.key : r.setting.key;

/**
 * The form's starting values: what the installation keeps (`current`, an
 * edit), else each field's default (a first install), as the ONE mapping
 * reads them (`settingsToFormSpec(...).initial`). A field with neither
 * starts empty: never a guessed value.
 */
export function initialDraft(
  decl: SettingsDeclaration,
  current: Record<string, unknown> | null
): Draft {
  const { initial } = settingsToFormSpec(decl, current);
  const draft: Draft = {};
  for (const r of formRows(decl)) {
    const v = initial[rowKey(r)];
    draft[rowKey(r)] =
      r.kind === "field" ? fieldDraft(r.field, v) : objectRows(r.setting, v);
  }
  return draft;
}

type ObjectSubField = Extract<
  NonNullable<SettingField["items"]>,
  { type: "object" }
>["fields"][number];

/**
 * Is this sub-field drawn for this row? DISPLAY ONLY (`showWhen`, the pod
 * never refuses a value for it): shown when its sibling's chosen option is
 * known and carries the tag. When it cannot tell (nothing chosen yet, or the
 * sibling's choices are not known here: a `choicesFrom` sibling is typed in
 * this form), shown only when the row already holds a value for it, so a
 * kept value stays visible and editable without the field showing on every
 * row (the recorder's title filter on Claude and Mail).
 */
export function subFieldShown(
  sub: ObjectSubField,
  row: Record<string, string | boolean>,
  subs: readonly ObjectSubField[]
): boolean {
  const when = sub.showWhen;
  if (!when) return true;
  const sibling = subs.find((s) => s.key === when.field);
  const chosen = row[when.field];
  const held = row[sub.key];
  const holdsValue = held !== undefined && held !== "" && held !== false;
  const option =
    sibling?.options && typeof chosen === "string" && chosen !== ""
      ? sibling.options.find((o) => o.value === chosen)
      : undefined;
  if (!option) return holdsValue;
  return (option.tags ?? []).includes(when.tag);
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

/** One form field's draft as the value the pod receives; undefined = "say nothing". */
function fieldWire(field: FormField, value: DraftValue | undefined): unknown {
  if (value === undefined) return undefined;
  switch (field.type) {
    case "boolean":
      return value === true;
    case "number":
    case "currency":
    case "rating":
      // Drawn as numbers (`CONTROLS`), sent as numbers.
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
    case "computer-folder":
      return isComputerFolderDraft(value) &&
        value.computerId !== "" &&
        value.path.trim() !== ""
        ? { computerId: value.computerId, path: value.path.trim() }
        : undefined;
    case "tags":
    case "app":
      if (holdsMany(field)) {
        const list = Array.isArray(value)
          ? (value as unknown[]).map((v) => String(v).trim()).filter(Boolean)
          : [];
        return list.length > 0 ? list : undefined;
      }
      return typeof value === "string" && value.trim() === ""
        ? undefined
        : String(value);
    case "text":
    case "date":
    case "enum":
    case "status":
    case "priority":
    case "person":
    case "url":
    case "email":
    case "phone":
    case "entity-link":
    case "richtext":
    case "secret":
      return typeof value === "string" && value.trim() === ""
        ? undefined
        : String(value);
    default: {
      const never: never = field.type;
      throw new Error(`fieldWire: no value for ${String(never)}`);
    }
  }
}

/** A list of objects' rows as the value the pod receives. */
function objectWire(setting: SettingField, value: DraftValue | undefined) {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  if (setting.items?.type !== "object") return undefined;
  const subs = setting.items.fields;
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

const wireValue = (r: FormRow, value: DraftValue | undefined) =>
  r.kind === "field" ? fieldWire(r.field, value) : objectWire(r.setting, value);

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
  for (const r of formRows(decl)) {
    const key = rowKey(r);
    const v = wireValue(r, draft[key]);
    if (sameSetting(v, wireValue(r, start[key]))) continue;
    if (v !== undefined) {
      out[key] = v;
      continue;
    }
    if (current === null) continue;
    const kept = Object.hasOwn(current, key) ? current[key] : undefined;
    if (!isBlank(kept)) out[key] = null;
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
 * What an installation row says, in order of what a person acts on: why a
 * planned one has not started (`waiting`), the
 * pod's word on a pod-filed ask that needs them (`statusDetail`), then why it
 * is not healthy (`healthDetail`), then the tool's own state when it is not
 * simply running, then a broken post-install block. Each is a fact the pod
 * returned; nothing is derived here but the order.
 */
export function installationNotes(
  row: InstallationRow
): Array<
  | { kind: "waiting"; text: string }
  | { kind: "statusDetail"; text: string }
  | { kind: "health"; text: string }
  | { kind: "tool"; state: "paused" | "stopped"; reason: string | null }
  | { kind: "postInstallProblem"; text: string }
> {
  const out: ReturnType<typeof installationNotes> = [];
  // A planned install that has not started says why, first (the pod derives
  // it: the switch, the key, the computer's runner, or queued).
  if (row.waiting) out.push({ kind: "waiting", text: row.waiting.text });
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
