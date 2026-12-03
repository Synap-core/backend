/**
 * A pending request drawn ON the object it creates, changes, moves or removes
 * (wave 7 slice 2, design fe9803a4 §2.4): the rules, pure, so each one is
 * tested apart from the markup (`ProposedObject.tsx` only draws them).
 *
 *   rows       an entity's fields in the order ITS page plans them
 *              (`planEntityFields`: status first, then its facts by their
 *              declared order); every field the request touches is shown and
 *              marked, before struck and after underlined; the fields it
 *              leaves alone are drawn plain, the first few in view and the
 *              rest folded. Another object's record keeps the record's order.
 *   marks      a create's values are plain (nothing is added against
 *              nothing); an update marks each row add / change / remove; a
 *              delete strikes every value; a move puts its status pair in
 *              the status slot and drops the status row it replaces.
 *   drift      a field that moved since it was asked is marked, with its
 *              value now when the viewer can read the object.
 *   read floor a viewer who cannot read the object (its read was refused)
 *              sees only what the request sets: no before, no value now, no
 *              unchanged field (design F7).
 *   capture    the items a person may leave out of a capture (`rejectItem`)
 *              and the ones they already left out (`data.dispositions`).
 */

import {
  classifyPropertyKind,
  planEntityFields,
  resolvePropertyLabel,
  type EffectivePropertyDef,
} from "@synap-core/types/property-render";
import {
  isPlanBatch,
  type CompositeProposalOperation,
} from "@synap-core/types/proposals";
import type { StatusMoveView } from "@synap-core/types/proposals/readings";
import type { DocumentLayerOp } from "./document-layer-model";
import {
  RECORD_FIELDS_SHOWN,
  recordValue,
  type ProposedRecord,
  type RecordValue,
} from "./proposal-record-model";

/**
 * The object as it is now, read on the VIEWER's floor while the request is
 * to decide (`entities.get`). `null` = not read (a create, a decided request,
 * a record that is not an entity).
 */
export type TargetRead =
  | { state: "loading" }
  /** Refused or not found for this viewer: they cannot read it. */
  | { state: "hidden" }
  /** The read failed: said, with Try again, never drawn as empty. */
  | { state: "error" }
  | {
      state: "entity";
      title: string | null;
      properties: Record<string, unknown>;
    };

/**
 * How one row is marked: `new` a create's value (plain), `add` / `change` /
 * `remove` what an update does to it, `same` a field the request leaves alone.
 */
export type RowMark = "new" | "add" | "change" | "remove" | "same";

export interface LayerRow {
  /** The record field's path (`properties.website`, `title`). */
  key: string;
  label: string;
  mark: RowMark;
  /** `undefined` = not drawn; `null` = recorded empty. */
  before: RecordValue | null | undefined;
  after: RecordValue | null | undefined;
  /** It moved since it was asked. */
  stale: boolean;
  /** Its value now, for a drifted row the viewer may read. */
  now: RecordValue | null;
  /** It needs the row's whole width (long text, code, a page, a diff). */
  wide: boolean;
}

export type LayerOp = "create" | "update" | "delete" | "move";

export interface ObjectLayerView {
  ref: string;
  title: string | null;
  kind: string | null;
  op: LayerOp;
  /** A status move, drawn in the object's own status slot. */
  move: StatusMoveView | null;
  /** The rows in view. */
  rows: LayerRow[];
  /** The rows behind "Show all N fields": never one the request changes on an entity. */
  more: LayerRow[];
  /** The frame's corner mark. */
  corner: DocumentLayerOp;
  /** The viewer cannot read the object: only what the request sets is drawn. */
  beforeHidden: boolean;
  /**
   * What the read of the object as it is now answered, for an entity being
   * changed: `failed` is said with Try again (its unchanged fields are not
   * drawn, never as if it had none); `none` = no read applies.
   */
  live: "read" | "loading" | "failed" | "none";
  /** A document create's body, whole. */
  body?: string;
  /** The object's own text rewritten (a rule's, a skill's). */
  bodyChange?: ProposedRecord["bodyChange"];
}

/** Unchanged fields drawn before the rest fold behind "Show all N fields". */
export const UNCHANGED_FIELDS_SHOWN = 4;

export interface ObjectLayerInput {
  /** The record the pod's diff reads as; `null` for a move (it has none). */
  record: ProposedRecord | null;
  /** A move's object, named by the request. */
  ref?: string;
  name?: string | null;
  kind?: string | null;
  move?: StatusMoveView | null;
  /** An entity: laid out by its kind's field plan, its live fields read. */
  entity: boolean;
  /** The kind's property definitions; absent = the record's own order. */
  definitions?: readonly EffectivePropertyDef[];
  target?: TargetRead | null;
}

const PROPERTY = "properties.";

function slugOf(key: string): string | null {
  return key.startsWith(PROPERTY) ? key.slice(PROPERTY.length) : null;
}

function isWide(value: RecordValue | null | undefined): boolean {
  return (
    (value?.kind === "text" && value.long) ||
    value?.kind === "code" ||
    value?.kind === "page" ||
    value?.kind === "changes"
  );
}

function valueOf(
  slug: string,
  raw: unknown,
  def: EffectivePropertyDef | undefined
): RecordValue | null {
  return recordValue(
    classifyPropertyKind({ slug, value: raw, def }),
    raw,
    undefined
  );
}

/**
 * A field's place on its page: what the record says before its properties (a
 * renamed title leads), then the status-like fields, then the others in their
 * declared order, then properties the kind does not declare.
 */
function rankOf(
  key: string,
  defs: ReadonlyMap<string, { def: EffectivePropertyDef; index: number }>
): number {
  const slug = slugOf(key);
  if (slug === null) return -1;
  const known = defs.get(slug);
  if (!known) return 1_000_000;
  const kind = classifyPropertyKind({ slug, value: undefined, def: known.def });
  const hero = kind === "status" || kind === "priority";
  return (hero ? 0 : 100_000) + known.index;
}

export function objectLayerOf(input: ObjectLayerInput): ObjectLayerView {
  const { record, entity } = input;
  const move = input.move ?? null;
  const op: LayerOp = move ? "move" : (record?.op ?? "update");
  const target = entity ? (input.target ?? null) : null;
  const beforeHidden = target?.state === "hidden";
  const live = target?.state === "entity" ? target : null;
  const defs = new Map(
    [...(input.definitions ?? [])]
      .sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0))
      .map((def, index) => [def.slug, { def, index }])
  );

  // What the request does, one row per field it touches.
  const changed: LayerRow[] = (record?.fields ?? []).map((field) => {
    const slug = slugOf(field.key);
    const mark: RowMark =
      op === "create"
        ? "new"
        : op === "delete"
          ? "remove"
          : field.op === "add"
            ? "add"
            : field.op === "remove"
              ? "remove"
              : "change";
    const stale = !beforeHidden && field.stale;
    const nowRaw =
      stale && live
        ? slug !== null
          ? live.properties[slug]
          : field.key === "title"
            ? live.title
            : undefined
        : undefined;
    const now =
      nowRaw === undefined
        ? null
        : slug !== null
          ? valueOf(slug, nowRaw, defs.get(slug)?.def)
          : recordValue("text", nowRaw);
    return {
      key: field.key,
      label: field.label,
      mark,
      before: beforeHidden ? undefined : field.before,
      after: field.after,
      stale,
      now,
      wide: field.wide,
    };
  });

  // The fields it leaves alone: the entity as it is now, by its page's plan.
  const touched = new Set(changed.map((row) => row.key));
  const unchanged: LayerRow[] = [];
  if (live && (op === "update" || op === "move")) {
    const plan = planEntityFields({
      definitions: [...defs.values()].map((d) => d.def),
      values: live.properties,
      header: { title: live.title },
    });
    for (const field of [
      ...plan.hero,
      ...plan.primary,
      ...plan.secondary,
      ...plan.body,
    ]) {
      const key = `${PROPERTY}${field.def.slug}`;
      if (touched.has(key)) continue;
      // The move's own status: its pair stands in the status slot.
      if (
        move &&
        field.renderKind === "status" &&
        typeof field.value === "string" &&
        (field.value === move.from?.key || field.value === move.to.key)
      ) {
        continue;
      }
      const after = recordValue(field.renderKind, field.value);
      if (!after) continue;
      unchanged.push({
        key,
        label: resolvePropertyLabel(field.def),
        mark: "same",
        before: undefined,
        after,
        stale: false,
        now: null,
        wide: isWide(after),
      });
    }
  }

  let rows: LayerRow[];
  let more: LayerRow[];
  if (entity) {
    // Every row in its page's place; every change in view, the unchanged
    // ones after the first few behind the fold.
    const all = [...changed, ...unchanged]
      .map((row, i) => ({ row, i, rank: rankOf(row.key, defs) }))
      .sort((a, b) => a.rank - b.rank || a.i - b.i)
      .map((x) => x.row);
    rows = [];
    more = [];
    let same = 0;
    for (const row of all) {
      if (row.mark !== "same") rows.push(row);
      else if (same++ < UNCHANGED_FIELDS_SHOWN) rows.push(row);
      else more.push(row);
    }
  } else {
    // Another object's record: its own order (what must be read leads),
    // capped, the rest one press away.
    rows = changed.slice(0, RECORD_FIELDS_SHOWN);
    more = changed.slice(RECORD_FIELDS_SHOWN);
  }

  const changes = changed.length;
  const corner: DocumentLayerOp =
    op === "create"
      ? { op: "create" }
      : op === "delete"
        ? { op: "delete" }
        : op === "move"
          ? { op: "move" }
          : { op: "update", changes };

  return {
    ref: record?.ref ?? input.ref ?? "single",
    title: record?.title ?? input.name?.trim() ?? null,
    kind: record?.kind ?? input.kind ?? null,
    op,
    move,
    rows,
    more,
    corner,
    beforeHidden,
    live:
      !target || target.state === "hidden" || op === "create"
        ? "none"
        : target.state === "entity"
          ? "read"
          : target.state === "loading"
            ? "loading"
            : "failed",
    ...(record?.body !== undefined ? { body: record.body } : {}),
    ...(record?.bodyChange !== undefined
      ? { bodyChange: record.bodyChange }
      : {}),
  };
}

/** The slice of a tRPC error this reads. */
interface ReadError {
  data?: { code?: string } | null;
}

/**
 * The answer of the object's read (`entities.get` on the viewer's floor) as
 * the layer reads it. Refused or not found: the viewer cannot read it. Any
 * other failure is a failed read, never an empty object.
 */
export function targetReadOf(read: {
  enabled: boolean;
  isLoading: boolean;
  error: ReadError | null | undefined;
  data:
    | {
        entity?: {
          title?: string | null;
          properties?: Record<string, unknown> | null;
        };
      }
    | null
    | undefined;
}): TargetRead | null {
  if (!read.enabled) return null;
  const code = read.error?.data?.code;
  if (code === "NOT_FOUND" || code === "FORBIDDEN") return { state: "hidden" };
  if (read.error) return { state: "error" };
  const entity = read.data?.entity;
  if (entity) {
    return {
      state: "entity",
      title: entity.title?.trim() || null,
      properties: entity.properties ?? {},
    };
  }
  // No answer yet (in flight, or pending before its first fetch, as on the
  // server render): not a failure. An answer that carries no entity is one.
  return read.isLoading || read.data === undefined
    ? { state: "loading" }
    : { state: "error" };
}

/** The refs a person already left out (`data.dispositions`, `rejectItem`). */
export function leftOutRefs(data: unknown): ReadonlySet<string> {
  const out = new Set<string>();
  if (!data || typeof data !== "object") return out;
  const map = (data as { dispositions?: unknown }).dispositions;
  if (!map || typeof map !== "object") return out;
  for (const [ref, value] of Object.entries(map as Record<string, unknown>)) {
    if (
      value &&
      typeof value === "object" &&
      (value as { status?: unknown }).status === "reject"
    ) {
      out.add(ref);
    }
  }
  return out;
}

/**
 * The items of a capture a person may leave out: a new record of a pending
 * graph of several items, whose disposition the pod applies (`rejectItem`
 * drops a `create_entity` op, `applyGraphDispositions`). Never a connected
 * plan: it applies whole (decision D3), so its parts have no Leave out.
 */
export function leaveOutRefs(input: {
  pending: boolean;
  /** The graph's stored operations (`payload.operations`). */
  operations: unknown;
  /** The drawn items: `source` is the projection's key, absent on an older pod. */
  items: readonly { ref: string; op: string; source?: string }[];
}): ReadonlySet<string> {
  const out = new Set<string>();
  if (!input.pending || !Array.isArray(input.operations)) return out;
  const ops = (input.operations as unknown[]).filter(
    (op): op is CompositeProposalOperation => !!op && typeof op === "object"
  );
  if (isPlanBatch(ops)) return out;
  if (input.items.length < 2) return out;
  for (const item of input.items) {
    if (
      item.op === "create" &&
      (item.source === undefined || item.source === "entities")
    ) {
      out.add(item.ref);
    }
  }
  return out;
}
