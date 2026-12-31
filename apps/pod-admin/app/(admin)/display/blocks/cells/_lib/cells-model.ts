/**
 * Building blocks › Cells, the pure half: every cell this pod can draw and where
 * each is used.
 *
 * Reads (each its own door, a failed one said as such):
 *   - built-in cells: `WIDGET_DEFINITIONS` (`@synap-core/types/renderables`),
 *     the same manifest the pod reads in-process; built-ins are not rows
 *     (`widget_definitions.workspace_id` doc). Aliases are left out: they are
 *     another key of a cell already listed.
 *   - custom cells: `widgetDefinitions.listMeta` (active rows, the viewer's
 *     floor; no source blobs);
 *   - where used: `surfaces.usageHealth`, one row per bound renderer key
 *     with every binding on it; its `unavailable` stores make the count a
 *     floor, said so, never a silent "not used".
 *
 * Retire is offered ONLY on a custom cell of one space: the door
 * (`widgetDefinitions.deactivate`) retires the row of the space named in
 * the call, so a built-in (host code) and a pod-wide row cannot be retired
 * here.
 */
import { WIDGET_DEFINITIONS } from "@synap-core/types/renderables";
import { objectPage } from "../../../../../_lib/object/content/markdown-model";

export type CellOrigin = "built-in" | "custom";

/** One binding that uses a cell, as `surfaces.usageHealth` names it. */
export interface CellUse {
  store: string;
  name: string;
}

/** `surfaces.usageHealth`, the part this tab reads. */
export interface UsageReport {
  usage: ReadonlyArray<{
    key: string;
    kind: string;
    bindings: ReadonlyArray<CellUse>;
  }>;
  unavailable?: ReadonlyArray<{ source: string }>;
}

export type UsageRead =
  | { read: "ok"; report: UsageReport }
  | { read: "loading" }
  | { read: "failed" };

/** A custom cell row, as `widgetDefinitions.listMeta` returns it. */
export interface CustomCellMeta {
  typeKey: string;
  name: string;
  description: string | null;
  workspaceId: string | null;
}

/** Where a cell is used: counted, unknown (read failed or loading), or a floor. */
export type CellUsage =
  { kind: "counted"; uses: CellUse[]; partial: boolean } | { kind: "unknown" };

export interface CellRow {
  /** Unique in the list: `<origin>:<key>` (a custom key may reuse a built-in's). */
  id: string;
  key: string;
  name: string;
  description: string | null;
  origin: CellOrigin;
  /** The space a custom cell lives in; null = pod-wide (or a built-in). */
  workspaceId: string | null;
  usage: CellUsage;
  /** Retire is offered (a custom cell of one space). */
  retirable: boolean;
}

/** Built-in cells: the manifest, aliases left out. */
export function builtInCells(): CustomCellMeta[] {
  return WIDGET_DEFINITIONS.filter((d) => !d.aliasOf).map((d) => ({
    typeKey: d.key,
    name: d.name,
    description: d.description || null,
    workspaceId: null,
  }));
}

function usageOf(key: string, read: UsageRead): CellUsage {
  if (read.read !== "ok") return { kind: "unknown" };
  const row = read.report.usage.find((u) => u.kind === "cell" && u.key === key);
  return {
    kind: "counted",
    uses: row ? [...row.bindings] : [],
    partial: (read.report.unavailable?.length ?? 0) > 0,
  };
}

/**
 * The rows: custom cells first (they are what a person made and can
 * retire), then built-ins, each by name.
 */
export function cellRows(input: {
  builtIns: readonly CustomCellMeta[];
  custom: readonly CustomCellMeta[];
  usage: UsageRead;
}): CellRow[] {
  const row = (c: CustomCellMeta, origin: CellOrigin): CellRow => ({
    id: `${origin}:${c.workspaceId ?? "pod"}:${c.typeKey}`,
    key: c.typeKey,
    name: c.name,
    description: c.description,
    origin,
    workspaceId: origin === "custom" ? c.workspaceId : null,
    usage: usageOf(c.typeKey, input.usage),
    retirable: origin === "custom" && c.workspaceId !== null,
  });
  const byName = (a: CellRow, b: CellRow) => a.name.localeCompare(b.name);
  return [
    ...input.custom.map((c) => row(c, "custom")).sort(byName),
    ...input.builtIns.map((c) => row(c, "built-in")).sort(byName),
  ];
}

/**
 * A cell's own page, `/open/cell/<key>` (the one address every cell link
 * uses, `objectPage`): what it is, where it is placed, what it may read, and
 * the cell drawn in its frame when this console can run it.
 */
export function cellHref(row: Pick<CellRow, "key">): string | null {
  // null: a key no link can carry (`parseOpenParams` refuses it): no door,
  // rather than one to a page that cannot open.
  return objectPage("cell", row.key);
}

/** At most this many binding names are listed on a row; the rest is a count. */
export const USES_NAMED = 2;

/** The names a row lists, and how many more there are. */
export function usesSummary(uses: readonly CellUse[]): {
  names: string[];
  more: number;
} {
  return {
    names: uses.slice(0, USES_NAMED).map((u) => u.name),
    more: Math.max(0, uses.length - USES_NAMED),
  };
}

/**
 * How the list says a failed read, so it is never shown as an empty one:
 * filtered to custom cells, a failed custom read IS the list (an error with
 * Retry); otherwise the built-ins stay listed and the failure is a line
 * under them. A failed usage read is always a line under the list. Opened in
 * a project whose spaces could not be read (`whereFailed`), no cell can be
 * placed: that IS the list's error.
 */
export function cellsListState(input: {
  customFailed: boolean;
  usageFailed: boolean;
  origin: CellOrigin | null;
  whereFailed?: boolean;
}): { listError: boolean; customLine: boolean; usageLine: boolean } {
  const listError =
    (input.customFailed && input.origin === "custom") || !!input.whereFailed;
  return {
    listError,
    customLine: input.customFailed && !listError,
    usageLine: input.usageFailed && !listError,
  };
}

/**
 * The part of a kind's look a cell is made for (its `contentKind`), or null:
 * it draws no look, so "Apply to a kind" is not offered for it.
 */
export function lookPartOf(
  contentKind: string | null | undefined
): "card" | "detail" | null {
  if (contentKind === "entity-card") return "card";
  if (contentKind === "entity-detail") return "detail";
  return null;
}

/** The setting names a cell's config schema declares (its `properties`). */
export function schemaProps(schema: unknown): string[] {
  const props =
    schema && typeof schema === "object"
      ? (schema as { properties?: unknown }).properties
      : undefined;
  return props && typeof props === "object" && !Array.isArray(props)
    ? Object.keys(props as Record<string, unknown>)
    : [];
}
