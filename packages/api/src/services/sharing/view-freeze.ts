/**
 * WHAT A VIEW SHOWS, FROZEN: the rows and columns of a table or a list as one
 * person sees them now, as plain text, and the page they are drawn on for
 * somebody who is not on the pod (`view-copy.ts` has the share).
 *
 * WHAT IS KEPT. Only cells of the columns the view shows, in its order.
 * `views.execute` answers whole records, every property included, so the
 * columns are chosen HERE and nothing else of a record is copied: no id, no
 * filter, no hidden column, no description. The columns follow the app's own
 * table and list (`view-renderer`: the saved `columns`, else every property of
 * the kinds shown; a list shows `cardFields`, else the kind's projection).
 *
 * WHAT IS LEFT OUT, whole columns at a time and by name, so the person is told
 * before they send: a secret, and a column whose values point at another record
 * or a person (it would be an id, or the name of something not in the copy).
 * A column no kind of the view declares is left out too: its type is unknown.
 */

import { TRPCError } from "@trpc/server";
import {
  eq,
  inArray,
  PropertyMergingService,
  runWithGrant,
  type getDb,
} from "@synap/database";
import { profiles, views } from "@synap/database/schema";
import {
  asRecord,
  classifyBuiltinProperty,
  resolvePropertyLabel,
  type PropertyDef,
  type PropertyKind,
} from "@synap-core/types/property-render";
import { resolveKindProjection } from "@synap-core/types/projection";
import { humanizeToken } from "@synap-core/types/vocabulary";
import {
  formatAbsoluteDate,
  formatNumber,
} from "@synap-core/types/value-format";
import type { Locale } from "@synap-core/types/i18n";
import type { Context } from "../../types/context.js";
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
export type CoreColumn = "title" | "kind" | "status" | "created" | "updated";
const CORE: Readonly<Record<string, CoreColumn>> = {
  title: "title",
  type: "kind",
  profile: "kind",
  status: "status",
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
}

interface Column {
  key: string;
  label: string;
  core: CoreColumn | null;
  /** Null: no kind of the view declares it, so it is never copied. */
  kind: PropertyKind | null;
}

const slugOf = (path: string) => path.replace(/^properties\./, "");
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v) => typeof v === "string") : [];

/** The columns the view shows, in its order. Pure. */
export function shownColumns(
  type: CopyableViewType,
  rawConfig: unknown,
  properties: readonly Omit<PropertyDef, "id">[]
): Column[] {
  const config = asRecord(rawConfig) ?? {};
  const bySlug = new Map(properties.map((p) => [p.slug, p]));
  const columnOf = (path: string, title?: unknown): Column => {
    const key = slugOf(path);
    const declared = bySlug.get(key);
    // The record's own name, whatever property shares the word.
    const core =
      key === "title" ? "title" : declared ? null : (CORE[key] ?? null);
    return {
      key,
      core,
      label:
        typeof title === "string" && title.trim()
          ? title.trim()
          : resolvePropertyLabel(declared ?? { slug: key }),
      kind: core
        ? "text"
        : declared
          ? classifyBuiltinProperty({ ...declared, id: "" })
          : null,
    };
  };

  const hidden = new Set(strings(config.hiddenColumns).map(slugOf));
  const only = new Set(strings(config.visibleColumns).map(slugOf));
  let columns: Column[];
  if (type === "list") {
    const chosen = Array.isArray(config.cardFields)
      ? strings(config.cardFields)
      : resolveKindProjection({
          properties: properties.map((p) => ({
            ...p,
            uiHints: { ...p.uiHints },
          })),
        }).lineItem;
    columns = chosen.map((path) => columnOf(path));
  } else {
    const saved = (Array.isArray(config.columns) ? config.columns : []).flatMap(
      (raw) => {
        if (typeof raw === "string") return [{ path: raw, title: undefined }];
        const column = asRecord(raw);
        const path = column?.field ?? column?.id;
        if (!column || typeof path !== "string") return [];
        if (column.visible === false) hidden.add(slugOf(path));
        return [{ path, title: column.title }];
      }
    );
    columns =
      saved.length > 0
        ? saved.map((c) => columnOf(c.path, c.title))
        : properties.map((p) => columnOf(p.slug));
  }

  // The record's name leads, as in the app, whatever the view saved.
  const seen = new Set<string>();
  return [columnOf("title"), ...columns].filter((column) => {
    if (seen.has(column.key) || hidden.has(column.key)) return false;
    if (only.size > 0 && !only.has(column.key)) return false;
    seen.add(column.key);
    return true;
  });
}

const POINTS_ELSEWHERE: ReadonlySet<PropertyKind> = new Set([
  "secret",
  "entity-link",
  "reference",
  "object",
]);
const CHOICES: ReadonlySet<PropertyKind> = new Set([
  "status",
  "priority",
  "enum",
  "multiselect",
]);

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
    const words = redactInternalIds(
      CHOICES.has(kind) ? humanizeToken(text) : text
    );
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

/** The app orders a table or list by the saved column, after the pod's order. */
function inShownOrder(
  rows: ExecutedView["entities"],
  rawConfig: unknown
): ExecutedView["entities"] {
  const config = asRecord(rawConfig) ?? {};
  if (typeof config.sortColumn !== "string" || !config.sortColumn) return rows;
  const key = slugOf(config.sortColumn);
  const of = (row: ExecutedView["entities"][number]) =>
    String(
      asRecord(row.properties)?.[key] ??
        (row as unknown as Record<string, unknown>)[key] ??
        ""
    );
  const sign = config.sortDirection === "desc" ? -1 : 1;
  return [...rows].sort(
    (a, b) => sign * of(a).localeCompare(of(b), undefined, { numeric: true })
  );
}

/**
 * Read `view` as `userId` and keep what it shows. The read is the view's own
 * door (`views.execute`), on that person's floor; `reach` narrows it further to
 * an agent's key when an agent asked.
 */
export async function freezeView(
  database: Db,
  view: ViewRow,
  opts: {
    userId: string;
    agentUserId?: string | null;
    reach?: NonNullable<Awaited<ReturnType<typeof agentKeyReach>>> | null;
  }
): Promise<ViewFreeze> {
  if (!isCopyableViewType(view.type)) {
    throw new ViewCopyRefused(
      "type",
      "Only a table or a list can be sent as a copy."
    );
  }
  const { viewsRouter } = await import("../../routers/views.js");
  const ctx = {
    db: database,
    authenticated: true,
    userId: opts.userId,
    workspaceId: view.workspaceId,
    ...(opts.agentUserId
      ? {
          agentUserId: opts.agentUserId,
          keyWorkspaceId: opts.reach?.keyWorkspaceId ?? null,
        }
      : {}),
  } as unknown as Context;
  const run = () =>
    viewsRouter.createCaller(ctx).execute({
      id: view.id,
      limit: VIEW_COPY_MAX_ROWS,
      offset: 0,
      includeRelations: false,
    });
  const read = (await (opts.reach
    ? runWithGrant(opts.reach.grant, run)
    : run())) as unknown as ExecutedView;
  // A filter the pod could not read WIDENS the rows: never send those.
  if (read.droppedFilters?.length) {
    throw new ViewCopyRefused(
      "filter",
      "One of this view's filters can't be read, so a copy could show more than you mean. Fix the filter first."
    );
  }

  const merged = await new PropertyMergingService(
    database as never
  ).mergePropertiesFromProfiles(
    view.scopeProfileIds ?? [],
    database as never,
    view.workspaceId
  );
  const shown = shownColumns(
    view.type,
    view.config,
    [...merged.values()].map((p) => ({
      slug: p.slug,
      valueType: p.valueType as PropertyDef["valueType"],
      constraints: p.constraints,
      uiHints: p.uiHints as PropertyDef["uiHints"],
    }))
  );

  const records = inShownOrder(read.entities, view.config);
  const kindIds = shown.some((c) => c.core === "kind")
    ? [...new Set(records.flatMap((r) => (r.profileId ? [r.profileId] : [])))]
    : [];
  const kindNames = new Map(
    kindIds.length > 0
      ? (
          await database
            .select({ id: profiles.id, name: profiles.displayName })
            .from(profiles)
            .where(inArray(profiles.id, kindIds))
        ).map((p) => [p.id, p.name])
      : []
  );
  const valueOf = (
    record: ExecutedView["entities"][number],
    column: Column
  ): unknown => {
    switch (column.core) {
      case "title":
        return record.title;
      case "kind":
        return record.profileId ? kindNames.get(record.profileId) : null;
      case "status":
        return record.status && humanizeToken(record.status);
      case "created":
        return record.createdAt;
      case "updated":
        return record.updatedAt;
      case null:
        return asRecord(record.properties)?.[column.key];
    }
  };

  const kept: Array<{ column: Column; cells: FrozenCell[] }> = [];
  const leftOut: string[] = [];
  for (const column of shown) {
    const { kind } = column;
    const cells =
      kind === null || POINTS_ELSEWHERE.has(kind)
        ? null
        : records.map((record) =>
            // A name that happens to be an id is hidden, never the whole column.
            column.core === "title"
              ? (cellOf(record.title, "text") ?? null)
              : cellOf(valueOf(record, column), kind)
          );
    if (!cells || cells.some((c) => c === undefined)) {
      leftOut.push(column.label);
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
        label: redactInternalIds(column.label),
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
  };
}

/** Load a view by id, or nothing. */
export async function loadViewRow(
  database: Db,
  viewId: string
): Promise<ViewRow | undefined> {
  const [row] = await database
    .select()
    .from(views)
    .where(eq(views.id, viewId))
    .limit(1);
  return row;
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
    kind: "Type",
    status: "Status",
    created: "Created",
    updated: "Updated",
    yes: "Yes",
    no: "No",
    untitled: "Untitled",
    empty: "This view had no rows.",
  },
  fr: {
    title: "Titre",
    kind: "Type",
    status: "Statut",
    created: "Créé le",
    updated: "Modifié le",
    yes: "Oui",
    no: "Non",
    untitled: "Sans titre",
    empty: "Cette vue ne contenait aucune ligne.",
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
dd{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}`;

/**
 * The copy as one page: static, every word escaped, no link and no id, in the
 * same frame policy as a published page. Titles and dates follow `locale`, the
 * reader's.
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
    body =
      `<div class="scroll"><table><thead><tr>${labels.map((l) => `<th scope="col">${l}</th>`).join("")}</tr></thead>` +
      `<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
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
