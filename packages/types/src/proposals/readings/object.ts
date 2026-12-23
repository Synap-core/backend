/**
 * A pending request drawn ON the object it creates, changes, moves or removes
 * (wave 7, design fe9803a4 §2.1, §2.3–§2.5): ONE model of the proposed layer
 * for every surface (slice 6a: pod admin, then the desktop and the phone).
 * Each surface only draws what this returns; its words come from its own
 * catalog.
 *
 * THE FRAME. Every layer is drawn in one frame: proposed (your call), applied
 * (the object is real), set aside (it never happened), with a corner mark
 * saying what the request does ({@link ObjectLayerOp}) and, once decided, one
 * line saying who decided it and whether it can be undone
 * ({@link decidedLine}).
 *
 * THE ENTITY LAYER ({@link readObjectLayer}).
 *   rows       an entity's fields in the order ITS page plans them
 *              (`planEntityFields`: status first, then its facts by their
 *              declared order); every field the request touches is shown and
 *              marked; the fields it leaves alone are drawn plain, the first
 *              few in view and the rest folded. Another object's record keeps
 *              the record's order, capped.
 *   marks      a create's values are plain (nothing is added against
 *              nothing); an update marks each row add / change / remove; a
 *              delete strikes every value; a move puts its status pair in the
 *              status slot and drops the status row it replaces.
 *   drift      a field that moved since it was asked is marked, with its
 *              value now when the viewer can read the object.
 *   read floor a viewer who cannot read the object (its read was refused)
 *              sees only what the request sets: no before, no value now, no
 *              unchanged field (design F7).
 *   capture    the items a person may leave out of a capture (`rejectItem`)
 *              and the ones they already left out (`data.dispositions`).
 *
 * VALUES. How one stored value reads (a date, a link, a resolved ref, a
 * page) is the surface's own reader, injected ({@link ObjectLayerValues}):
 * pod admin's needs its property definitions and formats, the phone's its
 * own. The model only decides which rows exist, where, and how each is marked.
 *
 * Pure. Moved from pod admin (`proposed-object-model.ts`,
 * `document-layer-model.ts`) on 4 Dec 2026.
 */

import {
  classifyPropertyKind,
  planEntityFields,
  resolvePropertyLabel,
  type EffectivePropertyDef,
  type PropertyRenderKind,
} from "../../property-render/index.js";
import { isPlanBatch, type CompositeProposalOperation } from "../index.js";
import type { ProposalWho } from "../ended.js";
import type { StatusMoveView } from "./status-move.js";

// ─── The frame ──────────────────────────────────────────────────────────────

/** A request whose change is now in the pod. */
export function isApplied(status: string): boolean {
  return status === "approved" || status === "auto_approved";
}

export type FrameState = "proposed" | "applied" | "set-aside";

/** How the frame around the object is drawn for this status. */
export function frameStateOf(status: string, actionable: boolean): FrameState {
  if (isApplied(status)) return "applied";
  return actionable ? "proposed" : "set-aside";
}

/** What the request does to the object: the frame's corner mark. */
export type ObjectLayerOp =
  | { op: "create" }
  | { op: "update"; changes: number }
  /** A whole page replaced by another (an HTML page's new version). */
  | { op: "replace" }
  /** An entity's status moved. */
  | { op: "move" }
  /** An entity removed. */
  | { op: "delete" };

/**
 * The page header's title: what approving WILL do while it is to decide, the
 * object's own name once it applied (no "Create…" verb on a thing that
 * exists). Unnamed, the request's title stays.
 */
export function documentLayerTitle(input: {
  status: string;
  requestTitle: string;
  name: string | null;
}): string {
  const name = input.name?.trim();
  return isApplied(input.status) && name ? name : input.requestTitle;
}

/**
 * Who decided a decided request, as its line says it:
 *   you          the reader decided it;
 *   person       someone else, by name;
 *   your-rule    the reader's named standing rule (`rule` names it);
 *   rule         a standing rule with no name to give;
 *   unknown      the pod did not say.
 */
export type DecidedBy =
  | { kind: "you" }
  | { kind: "person"; name: string }
  | { kind: "your-rule" }
  | { kind: "rule" }
  | { kind: "unknown" };

export interface DecidedLine {
  /** Which mark leads it: a check for an applied change, a cross for a refusal. */
  mark: "approved" | "rejected";
  by: DecidedBy;
  /** Whether the line offers Undo (the pod can take it back, and may for you). */
  undo: boolean;
  /**
   * The person's rule that decided it, named from the receipt's
   * `_autoApprove.governanceRuleId`: the line offers to take it back and to
   * open it. Null when no named rule decided it.
   */
  rule: { id: string; name: string } | null;
}

/**
 * The one line a decided request shows above its object, or null for a
 * status it does not cover (withdrawn, expired, failed: those keep their own
 * end line). Undo is offered only while the pod says the change can be undone
 * (`revertable`, the revert planner) and the viewer may decide it. A rule
 * decides only an applied request: a refusal is a person's.
 */
export function decidedLine(input: {
  status: string;
  who: ProposalWho | null;
  /**
   * The reader's user id and the decider's (`reviewedBy`): the reader's own
   * decision reads "you". Ids, never names: a name is not unique, and a
   * display name never equals the email a page holds (review 0d30741a).
   */
  viewerUserId?: string | null;
  deciderUserId?: string | null;
  revertable: boolean | null | undefined;
  viewerCanReview?: boolean | null;
  /** The rule that let it run, already named (`alwaysRuleName`). */
  rule?: { id: string; name: string | null } | null;
}): DecidedLine | null {
  const applied = isApplied(input.status);
  if (!applied && input.status !== "rejected") return null;
  const who = input.who;
  const you =
    who?.kind === "decided" &&
    !!input.viewerUserId &&
    input.deciderUserId === input.viewerUserId;
  const rule =
    applied && who?.kind === "rule" && input.rule?.name
      ? { id: input.rule.id, name: input.rule.name }
      : null;
  const by: DecidedBy = you
    ? { kind: "you" }
    : who?.kind === "decided" && who.name
      ? { kind: "person", name: who.name }
      : applied && rule
        ? { kind: "your-rule" }
        : applied && who?.kind === "rule"
          ? { kind: "rule" }
          : { kind: "unknown" };
  return {
    mark: applied ? "approved" : "rejected",
    by,
    undo:
      applied && input.revertable === true && input.viewerCanReview !== false,
    rule,
  };
}

/**
 * Past the receipt's Undo window, an Undo asks once before it runs
 * (design F4): a press minutes later is less likely to be meant.
 */
export function undoNeedsConfirm(
  decidedAt: string | Date | null | undefined,
  now: number,
  windowMs: number
): boolean {
  if (!decidedAt) return true;
  const at = new Date(decidedAt).getTime();
  if (Number.isNaN(at)) return true;
  return now - at > windowMs;
}

/**
 * The document an applied request made or changed: the landed document row,
 * else the request's own target when it is a document. Null while it has not
 * applied: nothing exists to read or open yet (a create's id is not a door).
 */
export function landedDocumentOf(input: {
  status: string;
  landed: readonly { id: string; kind: string }[] | null | undefined;
  targetType: string | null | undefined;
  targetId: string | null | undefined;
}): string | null {
  if (!isApplied(input.status)) return null;
  const row = (input.landed ?? []).find((o) => o.kind === "document");
  if (row) return row.id;
  return input.targetType === "document" && input.targetId
    ? input.targetId
    : null;
}

// ─── The entity layer ───────────────────────────────────────────────────────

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

/** One field of the record the pod's diff reads as (`review.changes`). */
export interface ObjectRecordField<V> {
  /** The record field's path (`properties.website`, `title`). */
  key: string;
  label: string;
  op: "add" | "change" | "remove";
  /** `undefined` = not recorded (draw nothing); `null` = recorded empty. */
  before: V | null | undefined;
  after: V | null | undefined;
  /** The field moved after this was proposed: the `before` shown is stale. */
  stale: boolean;
  /** It needs the row's whole width. */
  wide: boolean;
}

/** The record a request writes, as a surface reads it from the pod's projections. */
export interface ObjectRecord<V, C = unknown> {
  /** The graph item's op ref, for a capture graph; `"single"` otherwise. */
  ref: string;
  title: string | null;
  /** The record's kind (a profile slug or an object kind). */
  kind: string | null;
  op: "create" | "update" | "delete";
  fields: ObjectRecordField<V>[];
  /** A document create's body, whole. */
  body?: string;
  /** The object's own text rewritten (a rule's, a skill's), both sides. */
  bodyChange?: C;
}

export interface LayerRow<V> {
  /** The record field's path (`properties.website`, `title`). */
  key: string;
  label: string;
  mark: RowMark;
  /** `undefined` = not drawn; `null` = recorded empty. */
  before: V | null | undefined;
  after: V | null | undefined;
  /** It moved since it was asked. */
  stale: boolean;
  /** Its value now, for a drifted row the viewer may read. */
  now: V | null;
  /** It needs the row's whole width (long text, code, a page, a diff). */
  wide: boolean;
}

export type LayerOp = "create" | "update" | "delete" | "move";

export interface ObjectLayerView<V, C = unknown> {
  ref: string;
  title: string | null;
  kind: string | null;
  op: LayerOp;
  /** A status move, drawn in the object's own status slot. */
  move: StatusMoveView | null;
  /** The rows in view. */
  rows: LayerRow<V>[];
  /** The rows behind "Show all N fields": never one the request changes on an entity. */
  more: LayerRow<V>[];
  /** The frame's corner mark. */
  corner: ObjectLayerOp;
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
  bodyChange?: C;
}

/** Unchanged fields drawn before the rest fold behind "Show all N fields". */
export const UNCHANGED_FIELDS_SHOWN = 4;

/** How many fields a record's card shows before "Show all N fields". */
export const RECORD_FIELDS_SHOWN = 9;

/** The surface's own reader of one stored value. */
export interface ObjectLayerValues<V> {
  /** One stored value as its type reads; null when there is nothing to read. */
  read(renderKind: PropertyRenderKind, raw: unknown): V | null;
  /** It needs the row's whole width. */
  wide(value: V | null | undefined): boolean;
}

export interface ObjectLayerInput<V, C = unknown> {
  /** The record the pod's diff reads as; `null` for a move (it has none). */
  record: ObjectRecord<V, C> | null;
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

/** The request's layer on its object, rows read by the surface's own `values`. */
export function readObjectLayer<V, C = unknown>(
  input: ObjectLayerInput<V, C>,
  values: ObjectLayerValues<V>
): ObjectLayerView<V, C> {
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
  const valueOf = (slug: string, raw: unknown): V | null =>
    values.read(
      classifyPropertyKind({ slug, value: raw, def: defs.get(slug)?.def }),
      raw
    );

  // What the request does, one row per field it touches.
  const changed: LayerRow<V>[] = (record?.fields ?? []).map((field) => {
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
          ? valueOf(slug, nowRaw)
          : values.read("text", nowRaw);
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
  const unchanged: LayerRow<V>[] = [];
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
      const after = values.read(field.renderKind, field.value);
      if (!after) continue;
      unchanged.push({
        key,
        label: resolvePropertyLabel(field.def),
        mark: "same",
        before: undefined,
        after,
        stale: false,
        now: null,
        wide: values.wide(after),
      });
    }
  }

  let rows: LayerRow<V>[];
  let more: LayerRow<V>[];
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
  const corner: ObjectLayerOp =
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
 * The items of a capture a person may leave out: a new record, or an update
 * of an existing record, of a pending graph of several items, whose
 * disposition the pod applies (`rejectItem` drops a `create_entity` or an
 * `update_entity` op, `applyGraphDispositions`). Never a connected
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
  // An update of an existing record (`update_entity`): `rejectItem` drops it
  // too, so the record stays as it is (an import's name-matched text update
  // is filed left out, the person puts it back: finding 58fee15d).
  const entityUpdates = new Set(
    ops.flatMap((op) => (op.op === "update_entity" ? [op.ref] : []))
  );
  for (const item of input.items) {
    if (
      item.op === "create" &&
      (item.source === undefined || item.source === "entities")
    ) {
      out.add(item.ref);
    } else if (
      item.op === "update" &&
      (item.source === undefined || item.source === "updates") &&
      entityUpdates.has(item.ref)
    ) {
      out.add(item.ref);
    }
  }
  return out;
}
