/**
 * `spaceNav(shape)`: what a space's or a project's own sidebar lists (plan
 * c3968cb8 §2.1, phase S1). ONE pure derivation every host reads (pod
 * admin's scoped side nav first; the browser's space rail and a generated
 * app's switcher later), so a space looks like the same app everywhere.
 *
 * It is DERIVED from what the space already declares and holds, never a
 * hand list:
 *   - the template's `layout.sidebarItems` (when set, its order and labels
 *     win for the kinds and views it names);
 *   - `settings.intent` (the kinds it produces: the primary first, helpers
 *     last) and the kinds it holds records of;
 *   - the processes (playbooks) usable in it, each under the kind it works;
 *   - its saved views, its chats; for a project its goals and the spaces it
 *     uses.
 *
 * The output names TARGETS, never URLs: each host maps a target to its own
 * route. Chrome rows (Home, Settings, the "add a kind" invite) carry no
 * label: the host words them through its catalog. Every other label is
 * content (a view's name, a process's name) or a kind's plural noun from
 * the vocabulary door.
 *
 * A part whose read FAILED is passed as `null` and comes back in
 * `unavailable`; an empty list is an answer ("none"), never the same fact.
 * Empty groups are OMITTED (the plan's Airtable lesson).
 */

import type { Locale } from "../i18n/locale.js";
import { resolveObjectNounPlural } from "../vocabulary/index.js";

/** Where the sidebar is: a space or a project. */
export interface SpaceNavScope {
  kind: "workspace" | "project";
  id: string;
}

/** The sidebar items a template declares (`WorkspaceSidebarItem`, the fields read here). */
export interface SpaceNavSidebarItem {
  kind: string;
  profileSlug?: string;
  viewId?: string;
  viewName?: string;
  documentId?: string;
  label?: string;
}

/** What `spaceNav` reads. A part that could not be read is `null`. */
export interface SpaceNavShape {
  scope: SpaceNavScope;
  /** The template's `settings.layout.sidebarItems` (absent = none declared). */
  sidebarItems?: readonly SpaceNavSidebarItem[] | null;
  /** `settings.intent` (absent = none declared: a library, or no template). */
  intent?: {
    produces?: readonly string[];
    primary?: string;
    helpers?: readonly string[];
  } | null;
  /** The kinds the space holds records of, with their counts. */
  heldKinds?: readonly { profileSlug: string; count: number }[] | null;
  /** The processes usable in the space, with the kind each works (or none). */
  processes?:
    readonly { id: string; name: string; subjectKind: string | null }[] | null;
  /** Its saved views. */
  views?: readonly { id: string; name: string }[] | null;
  /** Its chats (group rooms). */
  chats?: readonly { id: string; title: string | null }[] | null;
  /** A project's goals. */
  goals?: readonly { id: string; name: string }[] | null;
  /** The spaces a project uses. */
  spaces?: readonly { id: string; name: string }[] | null;
}

/** Where a row leads. Hosts map each to a route. */
export type SpaceNavTarget =
  | { kind: "home" }
  | { kind: "settings" }
  | { kind: "add-kind" }
  | { kind: "kind"; profileSlug: string }
  | { kind: "all-kinds" }
  | { kind: "process"; id: string }
  | { kind: "all-processes" }
  | { kind: "view"; id: string }
  | { kind: "document"; id: string }
  | { kind: "goal"; id: string }
  | { kind: "chat"; id: string }
  | { kind: "space"; id: string };

export interface SpaceNavRow {
  /** Stable, unique in the nav. */
  key: string;
  target: SpaceNavTarget;
  /** Content or a kind's noun; absent on chrome rows (the host words them). */
  label?: string;
  /** The processes that work this kind. */
  children?: SpaceNavRow[];
}

export const SPACE_NAV_GROUPS = [
  "kinds",
  "processes",
  "views",
  "goals",
  "spaces",
  "chats",
] as const;
export type SpaceNavGroupKey = (typeof SPACE_NAV_GROUPS)[number];

export interface SpaceNavGroup {
  key: SpaceNavGroupKey;
  /** Every row, in order; the host shows the first `cap`. */
  rows: SpaceNavRow[];
  /** How many rows show before "Show all". */
  cap: number;
  /** The page listing them all, when one exists; else the host expands in place. */
  all: SpaceNavTarget | null;
}

/** The parts `spaceNav` reads; a failed one is named in `unavailable`. */
export type SpaceNavPart =
  | "sidebarItems"
  | "intent"
  | "heldKinds"
  | "processes"
  | "views"
  | "chats"
  | "goals"
  | "spaces";

export interface SpaceNav {
  scope: SpaceNavScope;
  home: SpaceNavRow;
  groups: SpaceNavGroup[];
  /** The scope's settings (a space has them; a project has none in pod admin yet). */
  settings: SpaceNavRow | null;
  /** A space that names no kind at all: INVITE to add one. */
  invite: SpaceNavRow | null;
  /** Parts whose read failed: the host says so with Retry. */
  unavailable: SpaceNavPart[];
  /** Template items no host can open here (browser apps, cells, links). */
  skipped: number;
}

/** Rows shown per group before "Show all". */
export const SPACE_NAV_CAP = 8;
/** Processes shown under one kind. */
export const SPACE_NAV_PROCESSES_PER_KIND = 3;

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name);

/**
 * The kinds, in order: the template's sidebar kinds (its labels win), then
 * the declared ones (the primary first, outputs, then helpers), then the
 * kinds held but not declared, most records first.
 */
function kindOrder(shape: SpaceNavShape): { slug: string; label?: string }[] {
  const out: { slug: string; label?: string }[] = [];
  const seen = new Set<string>();
  const add = (slug: string | undefined, label?: string) => {
    if (!slug || seen.has(slug)) return;
    seen.add(slug);
    out.push(label ? { slug, label } : { slug });
  };
  for (const item of shape.sidebarItems ?? []) {
    if (item.kind === "profile") add(item.profileSlug, item.label?.trim());
  }
  const intent = shape.intent;
  if (intent) {
    const helpers = new Set(intent.helpers ?? []);
    add(intent.primary);
    for (const slug of intent.produces ?? []) if (!helpers.has(slug)) add(slug);
    for (const slug of intent.produces ?? []) if (helpers.has(slug)) add(slug);
  }
  const held = [...(shape.heldKinds ?? [])]
    .filter((k) => k.count > 0)
    .sort(
      (a, b) => b.count - a.count || a.profileSlug.localeCompare(b.profileSlug)
    );
  for (const k of held) add(k.profileSlug);
  return out;
}

export function spaceNav(
  shape: SpaceNavShape,
  locale: Locale = "en"
): SpaceNav {
  const { scope } = shape;
  const unavailable: SpaceNavPart[] = [];
  const parts: [SpaceNavPart, unknown][] =
    scope.kind === "workspace"
      ? [
          ["sidebarItems", shape.sidebarItems],
          ["intent", shape.intent],
          ["heldKinds", shape.heldKinds],
          ["processes", shape.processes],
          ["views", shape.views],
          ["chats", shape.chats],
        ]
      : [
          ["goals", shape.goals],
          ["spaces", shape.spaces],
          ["chats", shape.chats],
        ];
  for (const [part, value] of parts) if (value === null) unavailable.push(part);

  const groups: SpaceNavGroup[] = [];
  let skipped = 0;
  let invite: SpaceNavRow | null = null;

  if (scope.kind === "workspace") {
    // ── Kinds, each with the processes that work it ──────────────────
    const kinds = kindOrder(shape);
    const processes = [...(shape.processes ?? [])].sort(byName);
    const kindRows: SpaceNavRow[] = kinds.map(({ slug, label }) => {
      const children = processes
        .filter((p) => p.subjectKind === slug)
        .slice(0, SPACE_NAV_PROCESSES_PER_KIND)
        .map((p): SpaceNavRow => ({
          key: `process:${p.id}`,
          target: { kind: "process", id: p.id },
          label: p.name,
        }));
      return {
        key: `kind:${slug}`,
        target: { kind: "kind", profileSlug: slug },
        label: label || resolveObjectNounPlural(slug, locale),
        ...(children.length > 0 ? { children } : {}),
      };
    });
    if (kindRows.length > 0) {
      groups.push({
        key: "kinds",
        rows: kindRows,
        cap: SPACE_NAV_CAP,
        all: { kind: "all-kinds" },
      });
    }
    // Every process not drawn under its kind (it works no listed kind, or
    // its kind already shows its first few) still needs a door.
    const shownUnder = new Set(
      kindRows.flatMap((r) => (r.children ?? []).map((c) => c.key))
    );
    const loose = processes
      .filter((p) => !shownUnder.has(`process:${p.id}`))
      .map((p): SpaceNavRow => ({
        key: `process:${p.id}`,
        target: { kind: "process", id: p.id },
        label: p.name,
      }));
    if (loose.length > 0) {
      groups.push({
        key: "processes",
        rows: loose,
        cap: SPACE_NAV_CAP,
        all: { kind: "all-processes" },
      });
    }

    // ── Views: the template's first (its labels win), then the rest ──
    const views = shape.views ?? [];
    const viewById = new Map(views.map((v) => [v.id, v]));
    const viewByName = new Map(
      views.map((v) => [v.name.trim().toLowerCase(), v])
    );
    const viewRows: SpaceNavRow[] = [];
    const seenViews = new Set<string>();
    for (const item of shape.sidebarItems ?? []) {
      if (item.kind === "profile") continue;
      if (item.kind === "view") {
        const view =
          (item.viewId ? viewById.get(item.viewId) : undefined) ??
          (item.viewName
            ? viewByName.get(item.viewName.trim().toLowerCase())
            : undefined);
        // A view the space does not hold (or that could not be read) is
        // not offered: a door to nothing is worse than none.
        if (!view || seenViews.has(view.id)) continue;
        seenViews.add(view.id);
        viewRows.push({
          key: `view:${view.id}`,
          target: { kind: "view", id: view.id },
          label: item.label?.trim() || view.name,
        });
      } else if (item.kind === "document" && item.documentId) {
        viewRows.push({
          key: `document:${item.documentId}`,
          target: { kind: "document", id: item.documentId },
          ...(item.label?.trim() ? { label: item.label.trim() } : {}),
        });
      } else {
        // app, cell, external: browser-side surfaces pod admin cannot open.
        skipped += 1;
      }
    }
    for (const view of [...views].sort(byName)) {
      if (seenViews.has(view.id)) continue;
      seenViews.add(view.id);
      viewRows.push({
        key: `view:${view.id}`,
        target: { kind: "view", id: view.id },
        label: view.name,
      });
    }
    if (viewRows.length > 0) {
      groups.push({
        key: "views",
        rows: viewRows,
        cap: SPACE_NAV_CAP,
        all: null,
      });
    }

    // A space that names no kind (declared, held or in its sidebar) and
    // reads fine: INVITE to add one. A failed read never invites.
    if (
      kindRows.length === 0 &&
      shape.heldKinds !== null &&
      shape.intent !== null &&
      shape.sidebarItems !== null
    ) {
      invite = { key: "add-kind", target: { kind: "add-kind" } };
    }
  } else {
    // ── A project: its goals, the spaces it uses ─────────────────────
    const goals = [...(shape.goals ?? [])].map((g): SpaceNavRow => ({
      key: `goal:${g.id}`,
      target: { kind: "goal", id: g.id },
      label: g.name,
    }));
    if (goals.length > 0)
      groups.push({ key: "goals", rows: goals, cap: SPACE_NAV_CAP, all: null });
    const spaces = [...(shape.spaces ?? [])]
      .sort(byName)
      .map((s): SpaceNavRow => ({
        key: `space:${s.id}`,
        target: { kind: "space", id: s.id },
        label: s.name,
      }));
    if (spaces.length > 0)
      groups.push({
        key: "spaces",
        rows: spaces,
        cap: SPACE_NAV_CAP,
        all: null,
      });
  }

  // ── Chats: doors to their pages (decision fca43968) ─────────────────
  const chats = (shape.chats ?? [])
    .filter((c) => (c.title ?? "").trim().length > 0)
    .map((c): SpaceNavRow => ({
      key: `chat:${c.id}`,
      target: { kind: "chat", id: c.id },
      label: (c.title ?? "").trim(),
    }));
  if (chats.length > 0)
    groups.push({ key: "chats", rows: chats, cap: SPACE_NAV_CAP, all: null });

  return {
    scope,
    home: { key: "home", target: { kind: "home" } },
    groups,
    settings:
      scope.kind === "workspace"
        ? { key: "settings", target: { kind: "settings" } }
        : null,
    invite,
    unavailable,
    skipped,
  };
}
