/**
 * What a request changes, field by field, in words: the reading every kind of
 * request shares when it has none of its own (`fields`). Pure.
 *
 * SOURCES. The before and after the POD computed (`review.changes`,
 * `buildProposalChanges`), the names it resolved for this reader
 * (`objectRefs`), and for a request that holds many records the before each
 * item stored when it was filed. Nothing is compared a second time here.
 *
 * NOTHING IS DROPPED. Every field of the request ends in one of three lists:
 *   shown     a fact in words, before and after;
 *   other     "other details": a machine field, one with no reader's word, one
 *             that stays the same, and what the pod itself left out of its list
 *             (`bookkeeping`: how the request travels, not what it changes: a
 *             surface never draws it);
 *   withheld  a secret: that it changes, never its value.
 * A value the pod never stored reads "not recorded", never "empty" (the pod
 * tells them apart: `null` is empty, absent is unknown). A record the pod did
 * not name for this reader is said to be one, never by its id.
 *
 * To withhold a field declared secret under another name, the pod would have to
 * send which fields of the kind are (`valueType: "secret"`); none is today.
 */

import {
  asRecord,
  classifyPropertyKind,
  describeValue,
  formatFieldLabel,
  isSecretPayloadKey,
  isSystemField,
  isUuid,
  parseJsonContainer,
  summarizeShape,
} from "../../property-render/index.js";
import {
  formatAbsoluteDate,
  formatDateTime,
} from "../../value-format/index.js";
import { isSecretFieldValue } from "../../vault/index.js";
import { ambientCatalogLocale } from "../../i18n/ambient.js";
import {
  STATUS_LABELS,
  hasVocabularyNoun,
  resolveNoun,
  resolveRecordKind,
  resolveStatusLabel,
} from "../../vocabulary/index.js";
import { isCompositeProposalData, type StoredProposalData } from "../index.js";
import { isItemRejected, readUpdatePackItems } from "../item-pack.js";
import { readPackItems } from "../../pod-hygiene/cleanup-pack.js";
import { changeT } from "./change-copy.js";
import { holdsLeftOut } from "./cut-row.js";

/**
 * `added` a new value; `changed` both sides recorded; `was_empty` recorded
 * empty before; `not_recorded` nothing says what it was; `removed` it goes;
 * `same` the request asks for the value it already had.
 */
export type FieldState =
  "added" | "changed" | "was_empty" | "not_recorded" | "removed" | "same";

export interface FieldRow {
  /** The field's place in the request (`properties.city`). */
  path: string;
  label: string;
  state: FieldState;
  /** In words; null when there is none to say (`state` says why). */
  before: string | null;
  after: string | null;
  /**
   * `after` may stand in a sentence, in a list anyone glances at: a status or
   * another choice, a date, a yes or no. Never free text nor a number: a
   * secret under a harmless name ("pin") would be one of those.
   */
  sayable: boolean;
  /** It moved after this was asked: `before` is out of date. */
  movedSince: boolean;
  /** In `other` only: how the request travels, not something it changes. */
  bookkeeping: boolean;
}

export interface FieldGroup {
  shown: FieldRow[];
  other: FieldRow[];
  /** Secrets: whether each changes, never its value. */
  withheld: Array<{ path: string; label: string; changes: boolean }>;
}

/** One record a request with many holds. */
export interface FieldRecord extends FieldGroup {
  /** The key its own approve or leave-out is stored under. */
  ref: string;
  id: string | null;
  kind: string | null;
  name: string | null;
  /** The act on it: `update`, `create`, or a cleanup's own (`retire_profile`). */
  act: string;
  /** The reviewer left it out: approving does not touch it. */
  leftOut: boolean;
}

export interface FieldsView extends FieldGroup {
  /** The records it holds, for a request about many; else empty. */
  records: FieldRecord[];
  /** Records present that could not be read: counted, never dropped. */
  unreadable: number;
}

/** One change as the pod sends it (`ProposalReviewChange`), read tolerantly. */
interface Change {
  path: string;
  label?: string;
  operation?: string;
  before?: unknown;
  after?: unknown;
  drift?: string;
}

type Obj = Record<string, unknown>;
type Refs = ReadonlyMap<string, string | null>;

/** Names another object by its id (the pod's `objectRefs` reads the same keys). */
const ID_KEY = /^id$|[a-z0-9]Ids?$|_ids?$/;
/** Which write an envelope asks its door for: an address, not a field. */
const ADDRESS_KEYS: ReadonlySet<string> = new Set(["op", "operation"]);
const NAMES_SHOWN = 5;
/**
 * Fields the pod leaves out of its list that change something all the same: a
 * new text, a record given to the whole pod, where a new record is put. Said
 * among the other details, never taken for how the request travels.
 */
const CAN_CHANGE: ReadonlySet<string> = new Set([
  "content",
  "global",
  "projectId",
  "homeWorkspaceId",
  "targetWorkspaceId",
]);

const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;

const opened = (v: unknown): unknown =>
  typeof v === "string" ? (parseJsonContainer(v) ?? v) : v;

const isEmpty = (v: unknown): boolean =>
  v === null ||
  v === undefined ||
  (typeof v === "string" && !v.trim()) ||
  (Array.isArray(v) && v.length === 0) ||
  (asRecord(v) !== null && Object.keys(v as object).length === 0);

const anyKey = (v: unknown, is: (key: string, value: unknown) => boolean) => {
  const walk = (x: unknown): boolean =>
    x !== null &&
    typeof x === "object" &&
    Object.entries(x).some(([key, inner]) => is(key, inner) || walk(inner));
  return walk(v);
};

const holdsSecret = (key: string, value: unknown): boolean =>
  isSecretPayloadKey(key) ||
  isSecretFieldValue(value) ||
  anyKey(
    value,
    (k, inner) => isSecretPayloadKey(k) || isSecretFieldValue(inner)
  );

/** Ids the pod named for this reader, by id. An absent one is never guessed. */
function refsById(objectRefs: unknown): Refs {
  const out = new Map<string, string | null>();
  for (const raw of Object.values(asRecord(objectRefs) ?? {})) {
    const ref = asRecord(raw);
    const id = str(ref?.id);
    if (id) out.set(id, str(ref?.name));
  }
  return out;
}

interface Said {
  text: string;
  sayable: boolean;
}
const said = (text: string, sayable = false): Said => ({ text, sayable });

/** One word of a list of options, never a sentence somebody wrote. */
const OPTION = /^[a-z][a-z_-]{0,31}$/i;

/** A machine's token, whole: `share_view`, `cell-instance`, `market.install`. */
const TOKEN = /^[a-z][a-z0-9]*(?:[._-][a-z][a-z0-9]*)+$/;
/** A name, a text or an address: its dots and dashes are how it is written. */
const WRITTEN_KEY =
  /(name|title|label|text|description|content|body|file|path|url|uri|website|host|domain|email|branch|repo|slug|key|version|tag|tags)$/i;

/**
 * A machine's token in words, or null when the text is somebody's own. In a
 * record's own field only `snake_case` is a token: a person writes "x-ray".
 */
function tokenWords(path: string, value: string): string | null {
  const key = lastKey(path);
  if (WRITTEN_KEY.test(key)) return null;
  if (/(type|kind)$/i.test(key) && hasVocabularyNoun(value))
    return resolveNoun(value).one;
  if (!TOKEN.test(value)) return null;
  if (path !== key && !/^[a-z0-9_]+$/.test(value)) return null;
  // The label door keeps a dotted token whole ("Market install").
  return Object.hasOwn(STATUS_LABELS, value)
    ? resolveStatusLabel(value)
    : formatFieldLabel(value);
}

/** Records named by id: those the pod named, and how many it did not. */
function namesOf(ids: readonly string[], refs: Refs): Said {
  const t = changeT();
  const names = ids.flatMap((id) => refs.get(id) ?? []);
  const rest = ids.length - Math.min(names.length, NAMES_SHOWN);
  const parts = names.slice(0, NAMES_SHOWN);
  if (names.length > NAMES_SHOWN) {
    parts.push(t("what.others", { n: rest }));
  } else if (rest > 0) {
    parts.push(
      ids.length === 1
        ? t("field.unnamed")
        : t("field.unnamedMany", { n: rest })
    );
  }
  return said(parts.join(", "));
}

function dayOrTime(value: string): string {
  const locale = { locale: ambientCatalogLocale() };
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? formatAbsoluteDate(value, Date.now(), locale)
    : formatDateTime(value, Date.now(), locale);
}

/** One value in words, or null when it is empty. Never called on a secret. */
function say(path: string, value: unknown, refs: Refs): Said | null {
  const key = lastKey(path);
  if (isEmpty(value)) return null;
  const t = changeT();
  if (holdsLeftOut(value)) return said(t("field.leftOut"));
  if (key === "profileSlug" && typeof value === "string")
    return said(resolveRecordKind(value), OPTION.test(value));
  if (typeof value === "boolean")
    return said(t(value ? "field.yes" : "field.no"), true);
  if (isUuid(value)) return namesOf([value], refs);
  if (Array.isArray(value) && value.every(isUuid)) return namesOf(value, refs);
  if (typeof value === "string") {
    const kind = classifyPropertyKind({ slug: key, value });
    // With no definition a status is known by its name alone.
    if (key === "status" || kind === "priority")
      return said(resolveStatusLabel(value), OPTION.test(value));
    const words = tokenWords(path, value);
    if (words) return said(words);
  }
  if (Array.isArray(value) && value.every((v) => typeof v === "string"))
    return said(value.map((v) => tokenWords(path, v) ?? v).join(", "));
  const shape = describeValue(value);
  switch (shape.kind) {
    case "text":
      return said(shape.text);
    case "date":
      return said(dayOrTime(shape.iso) || shape.iso, true);
    case "objectRef":
      return namesOf([shape.ref.id], refs);
    case "objectRefs":
      return namesOf(
        shape.refs.map((r) => r.id),
        refs
      );
    case "record":
    case "recordList":
    case "list":
    case "json": {
      // A name written beside an id is a record this reader may not open:
      // counted, never copied from the request.
      const parts = Array.isArray(value) ? value.length : 1;
      const named = anyKey({ value }, (_, v) => isUuid(v));
      const text = named ? "" : summarizeShape(shape);
      return said(text || t("field.items", { n: parts }));
    }
    default:
      return said(summarizeShape(shape));
  }
}

const lastKey = (path: string) =>
  path.startsWith("properties.") ? path.slice("properties.".length) : path;

/** The pod's own words for a field, unless they are only its key capitalised. */
function labelOf(
  change: Change,
  labels: Readonly<Record<string, string>>
): string {
  const key = lastKey(change.path);
  if (str(labels[key])) return labels[key]!.trim();
  if (key === "profileSlug") return resolveNoun("kind").one;
  const own = str(change.label);
  const words = own && (own.includes(" ") || !/[A-Z]/.test(key.slice(1)));
  return !change.path.startsWith("properties.") && words
    ? own
    : formatFieldLabel(key);
}

/** Two texts a list left out are not known to be the same. */
const sameValue = (a: unknown, b: unknown): boolean =>
  !holdsLeftOut(a) && JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function stateOf(change: Change): FieldState {
  if (change.operation === "delete") return "removed";
  if (change.operation === "create") return "added";
  const recorded = change.before !== undefined;
  if (recorded && sameValue(change.before, change.after)) return "same";
  if (isEmpty(change.after))
    return recorded && isEmpty(change.before) ? "same" : "removed";
  if (!recorded) return "not_recorded";
  return isEmpty(change.before) ? "was_empty" : "changed";
}

/** Each change into the one list it belongs in. */
function split(
  changes: readonly Change[],
  opts: {
    refs: Refs;
    labels?: Readonly<Record<string, string>>;
    targetId?: string | null;
    bookkeeping?: boolean;
  }
): FieldGroup {
  const group: FieldGroup = { shown: [], other: [], withheld: [] };
  const named = (v: unknown): boolean =>
    (Array.isArray(v) ? v : [v]).some((id) => !!opts.refs.get(id));
  for (const raw of changes) {
    // A value stored as JSON text is read as the value it holds.
    const change = {
      ...raw,
      before: opened(raw.before),
      after: opened(raw.after),
    };
    const key = lastKey(change.path);
    const label = labelOf(change, opts.labels ?? {});
    const state = stateOf(change);
    if (holdsSecret(key, change.after) || holdsSecret(key, change.before)) {
      group.withheld.push({
        path: change.path,
        label,
        changes: state !== "same",
      });
      continue;
    }
    const before = say(change.path, change.before, opts.refs);
    const after = say(change.path, change.after, opts.refs);
    // The id of the very thing the request is about says nothing new, nor does
    // "not for the whole pod": nearly every record is made so.
    const address =
      ADDRESS_KEYS.has(change.path) ||
      (change.path === "global" && change.after === false) ||
      (!!opts.targetId && change.after === opts.targetId);
    const machine =
      key !== "profileSlug" &&
      (isSystemField(key) ||
        (ID_KEY.test(key) && !named(change.after) && !named(change.before)));
    const row: FieldRow = {
      path: change.path,
      label,
      state,
      before: before?.text ?? null,
      after: after?.text ?? null,
      sayable: after?.sayable ?? false,
      movedSince: change.drift === "changed_since",
      bookkeeping:
        (opts.bookkeeping === true && !CAN_CHANGE.has(change.path)) || address,
    };
    const says =
      state !== "same" &&
      (before !== null || after !== null || state === "removed");
    (says && !machine && !row.bookkeeping ? group.shown : group.other).push(
      row
    );
  }
  return group;
}

/** A patch and the values it had when filed, as the pod's own rows. */
function patchChanges(patch: unknown, before?: unknown): Change[] {
  const p = asRecord(patch) ?? {};
  const was = asRecord(before) ?? {};
  const wasProps = asRecord(was.properties) ?? {};
  const had = (from: Obj, key: string) =>
    Object.hasOwn(from, key) ? (from[key] ?? null) : undefined;
  const props = asRecord(p.properties) ?? {};
  const cleared = Array.isArray(p.deleteProperties)
    ? p.deleteProperties.filter(
        (k): k is string => typeof k === "string" && !Object.hasOwn(props, k)
      )
    : [];
  return [
    ...Object.entries(p)
      .filter(([key]) => key !== "properties" && key !== "deleteProperties")
      .map(([key, after]) => ({
        path: key,
        operation: "update",
        before: had(was, key),
        after,
      })),
    ...Object.entries(props).map(([key, after]) => ({
      path: `properties.${key}`,
      operation: "update",
      before: had(wasProps, key),
      after,
    })),
    ...cleared.map((key) => ({
      path: `properties.${key}`,
      operation: "delete",
      before: had(wasProps, key),
    })),
  ];
}

/** The status a move was asked from: what approval checks, not a change. */
const PACK_CHECK_KEYS: ReadonlySet<string> = new Set(["expectedStatus"]);

/** A patch's fields; the keys only its approval checks are bookkeeping. */
function patchFields(patch: unknown, before: unknown, refs: Refs): FieldGroup {
  const changes = patchChanges(patch, before);
  const checks = split(
    changes.filter((c) => PACK_CHECK_KEYS.has(c.path)),
    { refs, bookkeeping: true }
  );
  const group = split(
    changes.filter((c) => !PACK_CHECK_KEYS.has(c.path)),
    { refs }
  );
  return { ...group, other: [...group.other, ...checks.other] };
}

/** The operations of a request that is a set of them, or null. */
export function operationsIn(row: FieldsRow, payload: unknown): Obj[] | null {
  // Only a set the pod itself reads as one: a document's edits are called
  // operations too.
  for (const from of [payload, row.data]) {
    const set = from as StoredProposalData | null | undefined;
    if (isCompositeProposalData(set))
      return set.operations.map((op): Obj => ({ ...op }));
  }
  return null;
}

/** What names the operation or its place, beside what it writes. */
const OP_FIELDS = new Set(["title", "name", "description", "content"]);

function operationRecord(
  op: Obj,
  index: number,
  data: unknown,
  refs: Refs
): FieldRecord {
  const ref = str(op.ref) ?? `$op${index}`;
  const patch = asRecord(op.patch);
  const own = patch
    ? patchFields(patch, undefined, refs)
    : split(
        patchChanges({
          ...Object.fromEntries(
            Object.entries(op).filter(([key]) => OP_FIELDS.has(key))
          ),
          properties: op.properties,
        }).map((c) => ({ ...c, operation: "create" })),
        { refs }
      );
  const rest = split(
    Object.entries(op)
      .filter(
        ([key]) =>
          !OP_FIELDS.has(key) && key !== "properties" && key !== "patch"
      )
      .map(([path, after]) => ({ path, operation: "create", after })),
    { refs, bookkeeping: true }
  );
  const id = str(op.entityId) ?? str(op.existingEntityId);
  return {
    shown: own.shown,
    other: [...own.other, ...rest.shown, ...rest.other],
    withheld: [...own.withheld, ...rest.withheld],
    ref,
    id,
    kind: str(op.profileSlug),
    name: str(op.title) ?? str(op.name) ?? (id ? (refs.get(id) ?? null) : null),
    act: str(op.op) ?? "unknown",
    leftOut: isItemRejected(data, ref),
  };
}

/** The records a request about many holds, or null when it is about one thing. */
function recordsIn(
  row: FieldsRow,
  payload: unknown,
  refs: Refs
): Pick<FieldsView, "records" | "unreadable"> | null {
  const type = String(row.proposalType ?? "")
    .split(".")
    .pop();
  if (type === "cleanup_pack") {
    const pack = readPackItems(row.data);
    return {
      unreadable: pack.unreadable,
      records: pack.items.map((item) => ({
        shown: [],
        other: [],
        withheld: [],
        ref: item.ref,
        id: item.subject.id,
        kind: item.subject.kind,
        name: str(item.subject.name),
        act: item.action,
        leftOut: isItemRejected(row.data, item.ref),
      })),
    };
  }
  if (type === "update_pack") {
    const stored = readUpdatePackItems(row.data);
    const pack = stored.batchId ? stored : readUpdatePackItems(payload);
    return {
      unreadable: pack.unreadable,
      records: pack.items.map((item) => ({
        ...patchFields(item.patch, item.before, refs),
        ref: item.ref,
        id: item.id,
        kind: item.subject.kind,
        name: str(item.subject.name),
        act: "update",
        leftOut: isItemRejected(row.data, item.ref),
      })),
    };
  }
  const operations = operationsIn(row, payload);
  if (!operations) return null;
  return {
    unreadable: 0,
    records: operations.map((op, index) =>
      operationRecord(op, index, row.data, refs)
    ),
  };
}

/** What this reading takes of a request row; every field optional. */
export interface FieldsRow {
  targetId?: string | null;
  proposalType?: string | null;
  data?: unknown;
  review?: unknown;
  objectRefs?: unknown;
  propertyLabels?: Readonly<Record<string, string>> | null;
}

/** The payload's keys the pod listed no row for: said, as other details. */
function notListed(payload: unknown, changes: readonly Change[]): Change[] {
  const p = asRecord(payload) ?? {};
  const listed = (path: string) =>
    changes.some((c) => c.path === path || c.path.startsWith(`${path}.`));
  const props = Object.entries(asRecord(p.properties) ?? {}).map(
    ([key, after]) => ({ path: `properties.${key}`, after })
  );
  return [
    ...Object.entries(p)
      .filter(([key]) => key !== "properties" && key !== "deleteProperties")
      .map(([path, after]) => ({ path, after })),
    ...props,
  ]
    .filter((c) => c.after !== undefined && !listed(c.path))
    .map((c) => ({ ...c, operation: "create" }));
}

/**
 * The reading, or null when the pod sent no list of changes for it (a request
 * arriving by socket): never built from the raw request alone.
 */
export function fieldsView(
  row: FieldsRow,
  payload: unknown
): FieldsView | null {
  const refs = refsById(row.objectRefs);
  const many = recordsIn(row, payload, refs);
  if (many) return { shown: [], other: [], withheld: [], ...many };
  const listed = asRecord(row.review)?.changes;
  if (!Array.isArray(listed)) return null;
  const changes = listed.filter(
    (c): c is Change => typeof asRecord(c)?.path === "string"
  );
  const labels = row.propertyLabels ?? {};
  const targetId = row.targetId;
  const own = split(changes, { refs, labels, targetId });
  const rest = split(notListed(payload, changes), {
    refs,
    labels,
    bookkeeping: true,
  });
  return {
    shown: own.shown,
    other: [...own.other, ...rest.shown, ...rest.other],
    withheld: [...own.withheld, ...rest.withheld],
    records: [],
    unreadable: listed.length - changes.length,
  };
}

const LINE_VALUE_MAX = 60;
const cut = (text: string): string =>
  text.length > LINE_VALUE_MAX ? `${text.slice(0, LINE_VALUE_MAX - 1)}…` : text;

/** One field in a line: "City: Lyon → Bordeaux", "City: not recorded → Bordeaux". */
export function fieldLine(row: FieldRow): string {
  const t = changeT();
  const { label, state } = row;
  const after = cut(row.after ?? t("field.empty"));
  if (state === "added" || state === "same")
    return t("field.set", { label, after });
  const before = cut(
    row.before ??
      (state === "was_empty" ? t("field.empty") : t("field.notRecorded"))
  );
  return state === "removed"
    ? t("field.removed", { label, before })
    : t("field.moved", { label, before, after });
}

/** A row of `other` that is a change all the same: said, only less well. */
export const isOtherChange = (r: FieldRow): boolean =>
  !r.bookkeeping &&
  r.state !== "same" &&
  (r.before !== null || r.after !== null || r.state === "removed");

/** What a group changes, a line a field: secrets said, bookkeeping left to its list. */
export function groupLines(group: FieldGroup): string[] {
  const t = changeT();
  return [
    ...group.shown.map(fieldLine),
    ...group.withheld
      .filter((w) => w.changes)
      .map(({ label }) => t("field.hidden", { label })),
    ...group.other.filter(isOtherChange).map(fieldLine),
  ];
}
