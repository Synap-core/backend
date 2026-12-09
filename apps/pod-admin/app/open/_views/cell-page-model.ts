/**
 * The pure half of a cell's own page (`/open/cell/<key>`): which cell a key
 * names when the pod holds no row for it (a built-in, from the one catalog
 * `@synap-core/types/renderables`), what it may read and change, and where
 * it is placed (`surfaces.usageHealth` narrowed to the key). `cell-view.tsx`
 * only fetches and draws.
 */
import {
  WIDGET_BY_KEY,
  dataBindingFor,
  type WidgetCapabilityDef,
} from "@synap-core/types/renderables";
import { humanizeToken, resolveObjectNoun } from "@synap-core/types/vocabulary";
import {
  consoleItemHref,
  displayTabHref,
} from "../../(admin)/display/_lib/display-tabs";
import { objectPage } from "../../_lib/object/content/markdown-model";

/**
 * The built-in cell a key names (an alias is read as the cell it names), or
 * null. A built-in is host code, not a pod row: `widgetDefinitions.get`
 * answers null for it, and this is how its page still opens.
 */
export function builtInCell(key: string): WidgetCapabilityDef | null {
  const def = Object.hasOwn(WIDGET_BY_KEY, key) ? WIDGET_BY_KEY[key] : null;
  if (!def) return null;
  if (def.aliasOf && Object.hasOwn(WIDGET_BY_KEY, def.aliasOf)) {
    return WIDGET_BY_KEY[def.aliasOf] ?? def;
  }
  return def;
}

/** What a built-in cell reads, by its declared data binding. */
export type BuiltInReads = "live" | "inline" | "none";

export function builtInReads(def: WidgetCapabilityDef): BuiltInReads {
  const binding = dataBindingFor(def);
  if (!binding) return "none";
  if (binding.supports.includes("query")) return "live";
  if (binding.supports.includes("inline")) return "inline";
  return "none";
}

/**
 * A declared read or write list (`widget_definitions.reads` / `writes`) in
 * words: one line per op ("Entities list · Deal" when the op is pinned to a
 * kind). `none` when nothing is declared (the frame answers nothing then),
 * `any` for the `"*"` declaration.
 */
export type DeclaredWords =
  { kind: "none" } | { kind: "any" } | { kind: "ops"; lines: string[] };

export function declaredWords(declared: unknown): DeclaredWords {
  if (declared === "*") return { kind: "any" };
  if (!Array.isArray(declared) || declared.length === 0)
    return { kind: "none" };
  const lines: string[] = [];
  for (const entry of declared) {
    const op =
      entry && typeof entry === "object"
        ? (entry as { op?: unknown }).op
        : undefined;
    if (typeof op !== "string" || !op) continue;
    const params = (entry as { params?: Record<string, unknown> }).params;
    const slug = params?.profileSlug;
    const words = humanizeToken(op.split(".").join(" "));
    const line =
      typeof slug === "string" && slug && slug !== "*"
        ? `${words} · ${resolveObjectNoun(slug)}`
        : words;
    if (!lines.includes(line)) lines.push(line);
  }
  return lines.length > 0 ? { kind: "ops", lines } : { kind: "none" };
}

/** One place a cell is used, as its page lists it. */
export interface CellPlacement {
  key: string;
  /** The binder's name (a view, a kind, a space). */
  name: string;
  /** What kind of place it is (the page words it: `cell.placed.<what>`). */
  what: "view" | "kind" | "space" | "object";
  /**
   * Its own page; a kind's look opens that kind's Look page (Display ›
   * Looks › the kind), or the Looks list when the binding names no kind;
   * null = no door.
   */
  href: string | null;
}

/** `surfaces.usageHealth`, the part this page reads. */
export interface CellUsageReport {
  usage: ReadonlyArray<{
    key: string;
    kind: string;
    bindings: ReadonlyArray<{
      store: string;
      id: string;
      name: string;
      subjectId?: string;
      /** The kind a profile, space-overlay or binding row draws. */
      profileSlug?: string;
    }>;
  }>;
  unavailable?: ReadonlyArray<unknown>;
}

/**
 * Where a cell is placed: every binding of the key, each with its door.
 * `partial` when a store could not be read (the list is then a floor, and
 * the page says so: never a silent "not placed").
 */
export function cellPlacements(
  report: CellUsageReport,
  key: string
): { items: CellPlacement[]; partial: boolean } {
  const items: CellPlacement[] = [];
  for (const usage of report.usage) {
    if (usage.kind !== "cell" || usage.key !== key) continue;
    for (const b of usage.bindings) {
      const place: CellPlacement =
        b.store === "view"
          ? {
              key: `view:${b.id}`,
              name: b.name,
              what: "view",
              href: objectPage("view", b.id),
            }
          : b.store === "workspace"
            ? {
                key: `space:${b.id}`,
                name: b.name,
                what: "space",
                // A space's own look for one kind: that kind's Look page.
                href: b.profileSlug
                  ? consoleItemHref("kinds", b.profileSlug)
                  : null,
              }
            : b.store === "binding" && b.subjectId
              ? {
                  key: `object:${b.id}`,
                  name: b.name,
                  what: "object",
                  href: objectPage("entity", b.subjectId),
                }
              : {
                  key: `kind:${b.store}:${b.id}`,
                  name: b.name,
                  what: "kind",
                  href: b.profileSlug
                    ? consoleItemHref("kinds", b.profileSlug)
                    : displayTabHref("kinds"),
                };
      if (!items.some((i) => i.key === place.key)) items.push(place);
    }
  }
  return { items, partial: (report.unavailable?.length ?? 0) > 0 };
}
