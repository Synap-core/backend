/**
 * WHAT A VIEW SHOWS, FROZEN: the rows and columns of a table or a list as one
 * person sees them now, as plain text, and the page they are drawn on for
 * somebody who is not on the pod (`view-copy.ts` has the share).
 *
 * WHAT IS KEPT. Only cells of the columns the view shows, in its order.
 * `views.execute` answers whole records, every property included, so the
 * columns are chosen HERE, by the one rule of `@synap-core/types/views`
 * (`shown-columns.ts`, held to the app's own by a tripwire), and nothing else
 * of a record is copied: no id, no filter, no hidden column, no description.
 *
 * WHAT IS LEFT OUT, whole columns at a time and by name, so the person is told
 * before they send: a column that ANY kind of the view, or of its rows,
 * declares secret or pointing at another record; one whose type is not known;
 * one no kind declares; one whose values turn out to be ids. Two kinds can
 * share a field's name and not its type, so no one kind answers for the others,
 * and a row whose own kind does not declare the field has an empty cell.
 *
 * TEXT IS CLEANED. An id inside a text is hidden, an address loses its query
 * (it can carry a key) and a stored file's is dropped, and characters that
 * hide or reorder text are taken out.
 */

import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import {
  and,
  eq,
  inArray,
  ProfileResolutionService,
  type getDb,
} from "@synap/database";
import { runForPerson } from "../../access/person-grant.js";
import {
  profileProperties,
  profiles,
  propertyDefs,
  PropertyValueType,
  views,
} from "@synap/database/schema";
import {
  asRecord,
  classifyBuiltinProperty,
  resolvePropertyLabel,
  type PropertyDef,
  type PropertyKind,
} from "@synap-core/types/property-render";
import { classifyEmbedUrl } from "@synap-core/types/embed-url";
import {
  listColumnKeys,
  listFieldChoice,
  readTableColumnsConfig,
  tableColumnKeys,
} from "@synap-core/types/views";
import { humanizeToken } from "@synap-core/types/vocabulary";
import {
  formatAbsoluteDate,
  formatNumber,
} from "@synap-core/types/value-format";
import type { Locale } from "@synap-core/types/i18n";
import type { Context } from "../../types/context.js";
import { stableStringify } from "../../utils/stable-stringify.js";
import { viewPinFor } from "../../utils/view-share-pin.js";
import type { agentKeyReach } from "./published-page.js";
import { composePublishedPage } from "./published-page.js";
import { redactInternalIds } from "./public-read.js";
import { resolveSurfaceContext } from "../surfaces/surface-context.js";

type Db = Awaited<ReturnType<typeof getDb>>;
export type ViewRow = typeof views.$inferSelect;

/** The reserved snapshot key that holds a copied view. */
export const FROZEN_VIEW_KEY = "@view";
/** The most rows one copy holds; the person is told when there are more. */
export const VIEW_COPY_MAX_ROWS = 500;
/** The most text one copy holds, as a published page's reads. */
const MAX_CHARS = 1_000_000;
const MAX_CELL_CHARS = 1_000;

/** This view can't be copied as it is; `why` is what the panel says. */
export class ViewCopyRefused extends TRPCError {
  constructor(
    readonly why: "type" | "filter" | "nothing",
    message: string
  ) {
    super({ code: "PRECONDITION_FAILED", message });
  }
}

/** The view types a copy can be drawn from. */
export const COPYABLE_VIEW_TYPES = ["table", "list"] as const;
export type CopyableViewType = (typeof COPYABLE_VIEW_TYPES)[number];
export const isCopyableViewType = (type: string): type is CopyableViewType =>
  (COPYABLE_VIEW_TYPES as readonly string[]).includes(type);

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const DAY = /^\d{4}-\d{2}-\d{2}/;

/** A column every record has, named by the reader's language. */
export type CoreColumn = "title" | "created" | "updated";
const CORE: Readonly<Record<string, CoreColumn>> = {
  createdAt: "created",
  updatedAt: "updated",
};

/** `at`: a day, written in the reader's language when it is drawn. */
export type FrozenCell = string | number | boolean | null | { at: string };

export interface FrozenView {
  v: 1;
  type: CopyableViewType;
  columns: Array<{ label: string; core: CoreColumn | null }>;
  rows: FrozenCell[][];
  /** The view holds more rows than the copy. */
  more: boolean;
  brandCss: string | null;
  takenAt: string;
}

export interface ViewFreeze {
  frozen: FrozenView;
  /** The key of each column kept, in order: what the sharer agreed to send. */
  columnKeys: string[];
  /** The labels of the columns shown but not copied. */
  leftOut: string[];
  /** The records behind the rows. Never stored, never sent. */
  recordIds: string[];
  /** The view as it was READ for these rows: its name and its rule go together. */
  view: ViewRow;
  /** What decides what this copy holds ({@link viewFingerprint}). */
  fingerprint: string;
}

/** How a view looks, and nothing of what it shows. */
const LOOK_ONLY: ReadonlySet<string> = new Set([
  "columnWidths",
  "rowHeight",
  "cardSize",
  "pinnedColumns",
  "stickyColumns",
]);

/**
 * What decides WHAT a copy of this view holds, as one value: its name, type,
 * space, the project that filters it, its kinds, its whole stored query (but the
 * page of it), its config (but how it looks), the order set by hand and the
 * columns it shows. A request
 * keeps it, and its approval is refused when it moved: the person agreed to that
 * view. The rows are not in it: they are read again on purpose. A key nobody
 * listed counts, so a new setting refuses rather than slips by.
 */
export function viewFingerprint(
  view: ViewRow,
  pin: string | null,
  shownKeys: readonly string[]
): string {
  const {
    limit: _limit,
    offset: _offset,
    ...query
  } = asRecord(view.query) ?? {};
  const config = Object.fromEntries(
    Object.entries(asRecord(view.config) ?? {}).filter(
      ([key]) => !LOOK_ONLY.has(key)
    )
  );
  return createHash("sha256")
    .update(
      stableStringify({
        name: view.name,
        type: view.type,
        space: view.workspaceId,
        pin,
        kinds: view.scopeProfileIds ?? [],
        query,
        config,
        order: asRecord(view.metadata)?.entityOrders ?? null,
        shown: shownKeys,
      })
    )
    .digest("hex");
}

interface Column {
  key: string;
  label: string;
  core: CoreColumn | null;
}

/** A field as one kind declares it. */
type Field = Omit<PropertyDef, "id">;
/** Kind id → its fields by slug. */
export type FieldsByKind = ReadonlyMap<string, ReadonlyMap<string, Field>>;

/** The columns the view shows, in its order. Pure. */
export function shownColumns(
  type: CopyableViewType,
  config: unknown,
  scopeKindIds: readonly string[],
  fields: FieldsByKind,
  /** What a list shows when the view names no field: its kind's own choice. */
  rowFields: readonly string[] = []
): Column[] {
  const declared = new Map<string, Field>();
  for (const id of scopeKindIds) {
    for (const [slug, field] of fields.get(id) ?? []) {
      if (!declared.has(slug)) declared.set(slug, field);
    }
  }
  const keys =
    type === "table"
      ? tableColumnKeys(readTableColumnsConfig(config), [...declared.keys()])
      : listColumnKeys(listFieldChoice(config) ?? rowFields);
  return keys.map((key) => ({
    key,
    // The record's own name, whatever property shares the word.
    core:
      key === "title"
        ? "title"
        : declared.has(key)
          ? null
          : (CORE[key] ?? null),
    label: resolvePropertyLabel(declared.get(key) ?? { slug: key }),
  }));
}

/**
 * The value types a cell can be made of. The ONE check that keeps a secret, an
 * object, a link to a record and a type nobody knows out of a copy.
 */
const COPYABLE_TYPES: ReadonlySet<string> = new Set([
  "string",
  "number",
  "boolean",
  "date",
  "array",
]);
/** A copyable type whose words point at another record. */
const POINTS_ELSEWHERE: ReadonlySet<PropertyKind> = new Set([
  "entity-link",
  "reference",
]);
const kindOf = (field: Field) => classifyBuiltinProperty({ ...field, id: "" });

/** May this column be copied, as EVERY kind here declares it? */
export function mayCopy(key: string, fields: FieldsByKind): boolean {
  const all = [...fields.values()].flatMap((f) => f.get(key) ?? []);
  return (
    all.length > 0 &&
    all.every(
      (f) => COPYABLE_TYPES.has(f.valueType) && !POINTS_ELSEWHERE.has(kindOf(f))
    )
  );
}

const CHOICES: ReadonlySet<PropertyKind> = new Set([
  "status",
  "priority",
  "enum",
  "multiselect",
]);

// Written as escapes: characters that hide or reorder the text around them.
const HIDING =
  // eslint-disable-next-line no-control-regex -- taking them out is the point
  /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u061C\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

/** An address with nothing in it that opens a door; a stored file's is dropped. */
function cleanAddress(raw: string): string {
  try {
    if (classifyEmbedUrl(raw, { podUrl: null }).kind === "stored-file") {
      return "";
    }
    const url = new URL(raw);
    if (!url.search && !url.hash && !url.username && !url.password) return raw;
    return `${url.origin}${url.pathname}`;
  } catch {
    return "";
  }
}

/** A person's text as it may leave the pod. */
export function cleanText(text: string): string {
  return redactInternalIds(
    text.replace(HIDING, "").replace(/\bhttps?:\/\/[^\s<>"']+/gi, cleanAddress)
  );
}

/** One value as copied, or `undefined` when it cannot be (an id, an object). */
export function cellOf(
  value: unknown,
  kind: PropertyKind
): FrozenCell | undefined {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value;
  if (value instanceof Date) return { at: value.toISOString() };
  if (typeof value === "string") {
    const text = value.trim();
    // A value that IS an id points at something. One inside a text is redacted.
    if (UUID.test(text) && text.replace(UUID, "").length <= 12) {
      return undefined;
    }
    if (kind === "date" && DAY.test(text)) return { at: text };
    const words = cleanText(CHOICES.has(kind) ? humanizeToken(text) : text);
    return words.length > MAX_CELL_CHARS
      ? `${words.slice(0, MAX_CELL_CHARS)}…`
      : words;
  }
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const item of value) {
      const cell = cellOf(item, kind);
      if (cell === undefined || (typeof cell === "object" && cell !== null)) {
        return undefined;
      }
      if (cell !== null) parts.push(String(cell));
    }
    return parts.length > 0 ? parts.join(", ").slice(0, MAX_CELL_CHARS) : null;
  }
  return undefined;
}

interface ExecutedView {
  view: ViewRow;
  entities: Array<{
    id: string;
    title: string | null;
    profileId: string | null;
    status: string | null;
    createdAt: Date;
    updatedAt: Date;
    properties: unknown;
  }>;
  droppedFilters?: unknown[];
  hasMore: boolean;
}

/** The app orders a table or list by its own sort, after the pod's order. */
function inShownOrder(
  rows: ExecutedView["entities"],
  type: CopyableViewType,
  config: unknown
): ExecutedView["entities"] {
  const bag = asRecord(config) ?? {};
  const sort =
    type === "table"
      ? readTableColumnsConfig(config).sort
      : typeof bag.sortColumn === "string" && bag.sortColumn
        ? {
            field: bag.sortColumn,
            direction: bag.sortDirection === "desc" ? "desc" : "asc",
          }
        : null;
  if (!sort) return rows;
  const of = (row: ExecutedView["entities"][number]) => {
    const value =
      asRecord(row.properties)?.[sort.field] ??
      (row as unknown as Record<string, unknown>)[sort.field] ??
      "";
    return value instanceof Date ? value.toISOString() : String(value);
  };
  const sign = sort.direction === "desc" ? -1 : 1;
  return [...rows].sort(
    (a, b) => sign * of(a).localeCompare(of(b), undefined, { numeric: true })
  );
}

/**
 * The fields of each kind, through the view's space. A kind can hold two
 * definitions of one field (its own over its parent's, a space's over the
 * base): the effective one may be plain text where the other says secret. Any
 * of them saying secret makes it one here.
 */
async function fieldsOf(
  database: Db,
  kindIds: Iterable<string>,
  workspaceId: string | null
): Promise<FieldsByKind> {
  const resolver = new ProfileResolutionService(database as never);
  const out = new Map<string, Map<string, Field>>();
  for (const id of new Set(kindIds)) {
    const defs = await resolver.getEffectiveProperties(id, workspaceId);
    const kinds = (await resolver.getProfileHierarchy(id)).map((k) => k.id);
    const secret = new Set(
      kinds.length > 0
        ? (
            await database
              .select({ slug: propertyDefs.slug })
              .from(profileProperties)
              .innerJoin(
                propertyDefs,
                eq(propertyDefs.id, profileProperties.propertyDefId)
              )
              .where(
                and(
                  inArray(profileProperties.profileId, kinds),
                  eq(propertyDefs.valueType, PropertyValueType.SECRET)
                )
              )
          ).map((d) => d.slug)
        : []
    );
    out.set(
      id,
      new Map(
        defs.map((d) => [
          d.slug,
          {
            ...(d as unknown as Field),
            ...(secret.has(d.slug) ? { valueType: "secret" as const } : {}),
          },
        ])
      )
    );
  }
  return out;
}

/** What a kind says its rows show, when the view is of that one kind. */
async function rowFieldsOf(
  database: Db,
  kindIds: readonly string[]
): Promise<string[]> {
  if (kindIds.length !== 1) return [];
  const [kind] = await database
    .select({ uiHints: profiles.uiHints })
    .from(profiles)
    .where(eq(profiles.id, kindIds[0]!))
    .limit(1);
  const presentation = asRecord(asRecord(kind?.uiHints)?.presentation);
  const row = asRecord(presentation?.fields)?.row;
  return Array.isArray(row) ? row.filter((f) => typeof f === "string") : [];
}

/**
 * Read `view` as `userId` and keep what it shows. The read is the view's own
 * door (`views.execute`), on that person's floor; `reach` narrows it further to
 * an agent's key when an agent asked.
 */
export async function freezeView(
  database: Db,
  asked: ViewRow,
  opts: {
    userId: string;
    agentUserId?: string | null;
    reach?: NonNullable<Awaited<ReturnType<typeof agentKeyReach>>> | null;
  }
): Promise<ViewFreeze> {
  const notCopyable = () =>
    new ViewCopyRefused(
      "type",
      "Only a table or a list can be sent as a copy."
    );
  if (!isCopyableViewType(asked.type)) throw notCopyable();
  const { viewsRouter } = await import("../../routers/views.js");
  const ctx = {
    db: database,
    authenticated: true,
    userId: opts.userId,
    workspaceId: asked.workspaceId,
    ...(opts.agentUserId
      ? {
          agentUserId: opts.agentUserId,
          keyWorkspaceId: opts.reach?.keyWorkspaceId ?? null,
        }
      : {}),
  } as unknown as Context;
  // The pin is asked under the same grant as the rows: a limited key's answer
  // differs, and the approver's own grant is not the asker's.
  const run = async () => {
    const executed = (await viewsRouter.createCaller(ctx).execute({
      id: asked.id,
      limit: VIEW_COPY_MAX_ROWS,
      offset: 0,
      includeRelations: false,
    })) as unknown as ExecutedView;
    return {
      ...executed,
      pin: await viewPinFor(executed.view, opts.userId),
    };
  };
  // The key's grant AND the person's team-role grant (runForPerson).
  const read = await runForPerson(opts.userId, opts.reach?.grant, run);
  // From here on, the view these rows were read by: it may have moved since
  // the caller loaded it.
  const { view } = read;
  if (!isCopyableViewType(view.type)) throw notCopyable();
  // A filter the pod could not read WIDENS the rows: never send those.
  if (read.droppedFilters?.length) {
    throw new ViewCopyRefused(
      "filter",
      "One of this view's filters can't be read, so a copy could show more than you mean. Fix the filter first."
    );
  }

  const records = inShownOrder(read.entities, view.type, view.config);
  const scope = view.scopeProfileIds ?? [];
  // The rows' own kinds too: a view of a role shows records of several.
  const fields = await fieldsOf(
    database,
    [...scope, ...records.flatMap((r) => r.profileId ?? [])],
    view.workspaceId
  );
  const shown = shownColumns(
    view.type,
    view.config,
    scope,
    fields,
    view.type === "list" ? await rowFieldsOf(database, scope) : []
  );

  const cellAt = (
    record: ExecutedView["entities"][number],
    column: Column
  ): FrozenCell | undefined => {
    switch (column.core) {
      case "title":
        // A name that is an id is hidden, never the whole column.
        return cellOf(record.title, "text") ?? null;
      case "created":
        return cellOf(record.createdAt, "date");
      case "updated":
        return cellOf(record.updatedAt, "date");
      case null: {
        const field =
          record.profileId && fields.get(record.profileId)?.get(column.key);
        return field
          ? cellOf(asRecord(record.properties)?.[column.key], kindOf(field))
          : null;
      }
    }
  };

  const kept: Array<{ column: Column; cells: FrozenCell[] }> = [];
  const leftOut: string[] = [];
  for (const column of shown) {
    const cells =
      column.core || mayCopy(column.key, fields)
        ? records.map((record) => cellAt(record, column))
        : null;
    if (!cells || cells.some((c) => c === undefined)) {
      leftOut.push(cleanText(column.label));
    } else {
      kept.push({ column, cells: cells as FrozenCell[] });
    }
  }
  if (kept.length === 0) {
    throw new ViewCopyRefused(
      "nothing",
      "Nothing this view shows can be copied."
    );
  }

  const rows: FrozenCell[][] = [];
  let used = 0;
  for (let i = 0; i < records.length; i++) {
    const row = kept.map((c) => c.cells[i] ?? null);
    used += JSON.stringify(row).length;
    if (used > MAX_CHARS) break;
    rows.push(row);
  }

  const context = view.workspaceId
    ? await resolveSurfaceContext(
        {
          userId: opts.userId,
          anchor: { kind: "workspace", id: view.workspaceId },
          theme: "light",
        },
        database
      )
    : null;
  return {
    frozen: {
      v: 1,
      type: view.type,
      columns: kept.map(({ column }) => ({
        label: cleanText(column.label),
        core: column.core,
      })),
      rows,
      more: read.hasMore || rows.length < records.length,
      brandCss: context?.ok ? (context.context.brand?.css ?? null) : null,
      takenAt: new Date().toISOString(),
    },
    columnKeys: kept.map(({ column }) => column.key),
    leftOut,
    recordIds: records.slice(0, rows.length).map((r) => r.id),
    view,
    fingerprint: viewFingerprint(
      view,
      read.pin,
      shown.map((column) => column.key)
    ),
  };
}

/** Load a view by id, or nothing. */
export async function loadViewRow(
  database: Db,
  viewId: string
): Promise<ViewRow | undefined> {
  return database.query.views.findFirst({ where: eq(views.id, viewId) });
}

/** Decode a stored copy, fail-closed: anything unreadable is null. */
export function readFrozenView(raw: unknown): FrozenView | null {
  const f = asRecord(raw);
  if (!f || f.v !== 1 || !isCopyableViewType(String(f.type))) return null;
  if (!Array.isArray(f.columns) || !Array.isArray(f.rows)) return null;
  if (!f.columns.every((c) => typeof asRecord(c)?.label === "string")) {
    return null;
  }
  const width = f.columns.length;
  if (!f.rows.every((r) => Array.isArray(r) && r.length === width)) return null;
  return f as unknown as FrozenView;
}

// ── Drawing ──────────────────────────────────────────────────────────────────

const WORDS = {
  en: {
    title: "Title",
    created: "Created",
    updated: "Updated",
    yes: "Yes",
    no: "No",
    untitled: "Untitled",
    empty: "This view had no rows.",
    colon: ": ",
  },
  fr: {
    title: "Titre",
    created: "Créé le",
    updated: "Modifié le",
    yes: "Oui",
    no: "Non",
    untitled: "Sans titre",
    empty: "Cette vue ne contenait aucune ligne.",
    colon: "\u00a0: ",
  },
} as const satisfies Record<Locale, Record<string, string>>;

const escapeHtml = (text: string) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const RULE = "1px solid var(--synap-border-color)";
const STYLE = `*{box-sizing:border-box}
body{margin:0;padding:var(--synap-space-200,1rem);font-family:var(--synap-font-body);font-size:var(--synap-text-sm,.875rem);line-height:1.5;color:var(--synap-text);background:var(--synap-background)}
.scroll{overflow-x:auto}
table{border-collapse:collapse;width:100%}
th,td{border-bottom:${RULE};padding:var(--synap-space-075,.5rem) var(--synap-space-100,.75rem);text-align:left;vertical-align:top;white-space:pre-wrap;overflow-wrap:anywhere;min-width:7rem}
th{font-weight:var(--synap-weight-semibold,600);color:var(--synap-muted)}
ul{list-style:none;margin:0;padding:0}
li{border-bottom:${RULE};padding:var(--synap-space-100,.75rem) 0}
li p{margin:0;font-weight:var(--synap-weight-semibold,600);overflow-wrap:anywhere}
dl{display:flex;flex-wrap:wrap;gap:0 var(--synap-space-200,1rem);margin:0}
dl div{display:flex;gap:var(--synap-space-050,.25rem);min-width:0}
dt{color:var(--synap-muted)}
dd{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
@media (max-width:500px){
.stack,.stack tbody,.stack tr,.stack td{display:block}
.stack thead,.stack td:empty{display:none}
.stack tr{border-bottom:${RULE};padding:var(--synap-space-100,.75rem) 0}
.stack td{border:0;padding:0}
.stack td[data-label]::before{content:attr(data-label);color:var(--synap-muted)}
.stack .name{font-weight:var(--synap-weight-semibold,600)}
}`;

/**
 * The copy as one page: static, every word escaped, no link and no id, in the
 * same frame policy as a published page. Titles and dates follow `locale`, the
 * reader's. On a phone a table of more than two columns is one block per row
 * (its name, then "Column: value"): no column is ever out of sight.
 */
export function drawFrozenView(frozen: FrozenView, locale: Locale): string {
  const words = WORDS[locale];
  const now = Date.now();
  const labels = frozen.columns.map((c) =>
    escapeHtml(c.core ? words[c.core] : c.label)
  );
  const text = (cell: FrozenCell): string => {
    if (cell === null) return "";
    if (typeof cell === "boolean") return cell ? words.yes : words.no;
    if (typeof cell === "number") return formatNumber(cell, { locale });
    if (typeof cell === "string") return escapeHtml(cell);
    const at = new Date(cell.at);
    return escapeHtml(
      Number.isNaN(at.getTime())
        ? cell.at
        : formatAbsoluteDate(at, now, { locale })
    );
  };
  const rows = frozen.rows.map((row) => row.map(text));

  let body: string;
  if (rows.length === 0) {
    body = `<p>${words.empty}</p>`;
  } else if (frozen.type === "table") {
    const cell = (text: string, i: number) =>
      frozen.columns[i]!.core === "title"
        ? `<td class="name">${text || words.untitled}</td>`
        : `<td data-label="${labels[i]}${words.colon}">${text}</td>`;
    body =
      `<div class="scroll"><table${labels.length > 2 ? ' class="stack"' : ""}><thead><tr>${labels.map((l) => `<th scope="col">${l}</th>`).join("")}</tr></thead>` +
      `<tbody>${rows.map((r) => `<tr>${r.map(cell).join("")}</tr>`).join("")}</tbody></table></div>`;
  } else {
    const nameAt = frozen.columns.findIndex((c) => c.core === "title");
    body = `<ul>${rows
      .map((row) => {
        const name =
          nameAt >= 0 ? `<p>${row[nameAt] || words.untitled}</p>` : "";
        const facts = row
          .map((cell, i) =>
            cell && i !== nameAt
              ? `<div><dt>${labels[i]}</dt><dd>${cell}</dd></div>`
              : ""
          )
          .join("");
        return `<li>${name}${facts ? `<dl>${facts}</dl>` : ""}</li>`;
      })
      .join("")}</ul>`;
  }
  const html = `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${STYLE}</style></head><body>${body}</body></html>`;
  return redactInternalIds(
    composePublishedPage(html, {
      v: 1,
      reads: [],
      brandCss: frozen.brandCss,
      capturedAt: frozen.takenAt,
    })
  );
}
