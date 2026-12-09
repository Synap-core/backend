/**
 * The panel beside a section's map (decision 573c6a88, preview baa01864):
 * what it holds at rest, and what it holds for the node the person selected
 * on the map. Pure: `map-panel.tsx` draws it, its tests drive it.
 *
 *   rest      the section's Needs you now (capped), its cards (the pages
 *             this viewer may open, as the sidebar lists them), what the
 *             map does not draw (doors to the lists), Earlier changes;
 *   selected  the node's detail, read from the SAME answer the map draws
 *             (`data.kinds` / `engine.map`, through the frame read door, so
 *             the same floor): a kind's links in and out, an engine part's
 *             starts / uses / started by / used by, each a row that selects
 *             the other node.
 *
 * A selection the answer does not hold (a node of another section, a kind
 * the viewer no longer reads) is `missing`, said as such, never a blank
 * panel. A failed read of the answer is `failed`, never an empty detail.
 */

import {
  resolveObjectNounPlural,
  humanizeToken,
} from "@synap-core/types/vocabulary";
import type {
  DataKindsAnswer,
  EngineMapAnswer,
  EngineMapNode,
  EngineMapNodeType,
  MapSelection,
} from "@synap-core/types/cell-bridge";
import { navHref, objectHrefFor } from "../../../../lib/console-nav";
import { openIn } from "../../../../lib/open-in";
import type {
  NowCard,
  ReadState,
  SectionDashboard,
} from "../section-dashboard-model";
import type { NeedsYouRow } from "../../home/_lib/needs-you";

/** The sections drawn as a map with a panel. */
export type MapSectionId = "data" | "engine";

/** Needs you rows the panel shows before "Show all". */
export const NEEDS_CAP = 3;
/** Link rows a group shows before "Show all". */
export const LINKS_CAP = 6;
/** Latest records or runs a selected node shows before "Show all". */
export const ITEMS_CAP = 4;

/** The first `cap` of `rows`, and how many were left out. */
export function capped<T>(
  rows: readonly T[],
  cap: number
): { shown: T[]; more: number } {
  return { shown: rows.slice(0, cap), more: Math.max(0, rows.length - cap) };
}

/** Whether a selection belongs to this section's map. */
export function selectionFits(
  section: MapSectionId,
  selection: MapSelection | null
): selection is MapSelection {
  if (!selection) return false;
  // A thing of the whole graph (`entity`) is the Entities page's, never a section's.
  return section === "data"
    ? selection.type === "kind"
    : selection.type === "playbook" ||
        selection.type === "automation" ||
        selection.type === "tool";
}

/** A kind's name, as the map says it (the vocabulary's plural, else its slug in words). */
export function kindName(slug: string, locale: "en" | "fr"): string {
  return resolveObjectNounPlural(slug, locale) || humanizeToken(slug);
}

// ── Data: one kind ──────────────────────────────────────────────────────────

export interface KindLinkRow {
  /** The other kind's slug. */
  kind: string;
  /** Links between the two, every relation summed. */
  links: number;
}

export interface KindDetail {
  type: "kind";
  kind: string;
  count: number;
  /** Kinds its things link to, most links first. */
  out: KindLinkRow[];
  /** Kinds whose things link to it, most links first. */
  in: KindLinkRow[];
}

function summed(rows: Iterable<[string, number]>): KindLinkRow[] {
  const by = new Map<string, number>();
  for (const [kind, n] of rows) by.set(kind, (by.get(kind) ?? 0) + n);
  return [...by.entries()]
    .map(([kind, links]) => ({ kind, links }))
    .sort((a, b) => b.links - a.links || a.kind.localeCompare(b.kind));
}

/** One kind of the `data.kinds` answer, or null when it holds none. */
export function kindDetail(
  answer: DataKindsAnswer,
  slug: string
): KindDetail | null {
  const kind = answer.kinds.find((k) => k.kind === slug);
  if (!kind) return null;
  return {
    type: "kind",
    kind: slug,
    count: kind.count,
    out: summed(
      answer.links
        .filter((l) => l.source === slug && l.target !== slug)
        .map((l) => [l.target, l.count] as [string, number])
    ),
    in: summed(
      answer.links
        .filter((l) => l.target === slug && l.source !== slug)
        .map((l) => [l.source, l.count] as [string, number])
    ),
  };
}

// ── Engine: one part ────────────────────────────────────────────────────────

/** A group of an engine part's links, named from the part's side. */
export type EngineGroupKey = "starts" | "uses" | "startedBy" | "usedBy";

export interface EngineGroup {
  key: EngineGroupKey;
  rows: EngineMapNode[];
}

export interface EngineDetail {
  type: EngineMapNodeType;
  node: EngineMapNode;
  groups: EngineGroup[];
}

/** Which groups each part has, in the order the panel draws them. */
export const ENGINE_GROUPS: Readonly<
  Record<EngineMapNodeType, readonly EngineGroupKey[]>
> = {
  automation: ["starts", "uses"],
  playbook: ["startedBy", "uses"],
  tool: ["usedBy"],
};

/** One part of the `engine.map` answer, or null when it is not there. */
export function engineDetail(
  answer: EngineMapAnswer,
  id: string
): EngineDetail | null {
  const node = answer.nodes.find((n) => n.id === id);
  if (!node) return null;
  const byId = new Map(answer.nodes.map((n) => [n.id, n]));
  const ends = (ids: string[]) => {
    const seen = new Set<string>();
    const rows: EngineMapNode[] = [];
    for (const i of ids) {
      const n = byId.get(i);
      if (!n || seen.has(i)) continue;
      seen.add(i);
      rows.push(n);
    }
    return rows.sort((a, b) => a.name.localeCompare(b.name));
  };
  const out = (type: EngineMapNodeType) =>
    ends(
      answer.edges
        .filter((e) => e.source === id && byId.get(e.target)?.type === type)
        .map((e) => e.target)
    );
  const into = (type: EngineMapNodeType) =>
    ends(
      answer.edges
        .filter((e) => e.target === id && byId.get(e.source)?.type === type)
        .map((e) => e.source)
    );
  const rowsOf: Record<EngineGroupKey, () => EngineMapNode[]> = {
    starts: () => out("playbook"),
    uses: () => out("tool"),
    startedBy: () => into("automation"),
    usedBy: () => [...into("playbook"), ...into("automation")],
  };
  return {
    type: node.type,
    node,
    groups: ENGINE_GROUPS[node.type].map((key) => ({
      key,
      rows: rowsOf[key](),
    })),
  };
}

// ── Not on the map ──────────────────────────────────────────────────────────

/** A part of the section the map links to nothing, with the list that holds it. */
export interface UnmappedRow {
  key:
    "kinds-unlinked" | "automations-alone" | "playbooks-alone" | "tools-alone";
  count: number;
  /** The console page that lists them. */
  page: "kinds" | "automations" | "processes" | "tools";
}

/**
 * What the data map draws linked to nothing: kinds whose things link to no
 * other kind. A cut answer (a cap dropped links) cannot say a kind links to
 * nothing: none is claimed.
 */
export function dataUnmapped(answer: DataKindsAnswer): UnmappedRow[] {
  if (answer.cut) return [];
  const linked = new Set<string>();
  for (const l of answer.links) {
    if (l.source === l.target) continue;
    linked.add(l.source);
    linked.add(l.target);
  }
  const count = answer.kinds.filter((k) => !linked.has(k.kind)).length;
  return count > 0 ? [{ key: "kinds-unlinked", count, page: "kinds" }] : [];
}

/** The engine parts linked to nothing, per type (none claimed from a cut answer). */
export function engineUnmapped(answer: EngineMapAnswer): UnmappedRow[] {
  if (answer.cut) return [];
  const linked = new Set<string>();
  for (const e of answer.edges) {
    linked.add(e.source);
    linked.add(e.target);
  }
  const alone = (type: EngineMapNodeType) =>
    answer.nodes.filter((n) => n.type === type && !linked.has(n.id)).length;
  const rows: UnmappedRow[] = [
    {
      key: "automations-alone",
      count: alone("automation"),
      page: "automations",
    },
    { key: "playbooks-alone", count: alone("playbook"), page: "processes" },
    { key: "tools-alone", count: alone("tool"), page: "tools" },
  ];
  return rows.filter((r) => r.count > 0);
}

// ── The panel ───────────────────────────────────────────────────────────────

export type MapAnswer =
  | { section: "data"; answer: DataKindsAnswer }
  | { section: "engine"; answer: EngineMapAnswer };

export type NodeDetailState =
  | { state: "loading" }
  | { state: "failed" }
  /** The answer holds no such node (another section's, or no longer read). */
  | { state: "missing" }
  | { state: "ready"; detail: KindDetail | EngineDetail };

/**
 * The map's answer as the panel reads it: `absent` when the pod has no map
 * to draw (no Synap plan: the map's place says so, nothing failed).
 */
export type MapRead = ReadState<MapAnswer> | { state: "absent" };

/** What the map links to nothing, as far as it is known. */
export type UnmappedState =
  | { state: "loading" }
  | { state: "failed" }
  | { state: "absent" }
  | { state: "ready"; rows: UnmappedRow[] };

export type PanelState =
  | { mode: "rest"; unmapped: UnmappedState }
  | { mode: "selected"; selection: MapSelection; detail: NodeDetailState };

/**
 * The panel, from the section, the person's selection and the map's answer.
 * A selection of another section's map is no selection: the panel rests.
 */
export function panelStateOf(input: {
  section: MapSectionId;
  selection: MapSelection | null;
  map: MapRead;
}): PanelState {
  const { section, selection, map } = input;
  const answer =
    map.state === "ready" && map.value.section === section ? map.value : null;
  if (!selectionFits(section, selection)) {
    const unmapped: UnmappedState = answer
      ? {
          state: "ready",
          rows:
            answer.section === "data"
              ? dataUnmapped(answer.answer)
              : engineUnmapped(answer.answer),
        }
      : map.state === "ready"
        ? { state: "failed" }
        : { state: map.state };
    return { mode: "rest", unmapped };
  }
  if (map.state === "loading") {
    return { mode: "selected", selection, detail: { state: "loading" } };
  }
  if (map.state === "absent") {
    return { mode: "selected", selection, detail: { state: "missing" } };
  }
  if (map.state === "failed" || !answer) {
    return { mode: "selected", selection, detail: { state: "failed" } };
  }
  const detail =
    answer.section === "data"
      ? kindDetail(answer.answer, selection.id)
      : engineDetail(answer.answer, selection.id);
  return {
    mode: "selected",
    selection,
    detail: detail ? { state: "ready", detail } : { state: "missing" },
  };
}

/**
 * The panel at rest, from the section's dashboard (`buildSectionDashboard`,
 * the same rows and cards the section's page always had): Needs you now
 * capped at `NEEDS_CAP` with how many more, the cards of the pages this
 * viewer may open (a member's are fewer), and the Earlier door only for a
 * viewer who may open the Audit log.
 */
export function panelRest(dashboard: SectionDashboard): {
  needs: { shown: NeedsYouRow[]; more: number };
  cards: NowCard[];
  earlier: SectionDashboard["earlier"];
} {
  return {
    needs: capped(dashboard.needs, NEEDS_CAP),
    cards: dashboard.cards,
    earlier: dashboard.earlier,
  };
}

/**
 * The frame read door's answer to the map's op → the panel's answer, or
 * null when it is not that op's shape (read as a failure, never as an
 * empty map).
 */
export function mapAnswerOf(
  section: MapSectionId,
  data: unknown
): MapAnswer | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const read = data as Record<string, unknown>;
  if (section === "data") {
    return Array.isArray(read.kinds) && Array.isArray(read.links)
      ? { section, answer: data as DataKindsAnswer }
      : null;
  }
  return Array.isArray(read.nodes) && Array.isArray(read.edges)
    ? { section, answer: data as EngineMapAnswer }
    : null;
}

/** The op each map page's panel reads: the one its map cell reads first. */
export const MAP_OP = { data: "data.kinds", engine: "engine.map" } as const;

/**
 * Where an engine part's own page is, for this viewer: an automation's and
 * a process's console page (a member: its `/open` page), a capability's or
 * a tool's object page. A tool an automation calls by name has no row of
 * its own (`step:<type>:<ref>`, `engineMapAnswer`): the Tools list is where
 * it is found, never an object page that cannot find it.
 */
export function enginePartHref(
  node: EngineMapNode,
  role: "admin" | "member"
): string {
  const enc = encodeURIComponent;
  if (node.type === "automation")
    return objectHrefFor(
      role,
      `${navHref("automations")}/${enc(node.id)}`,
      "automation",
      node.id
    );
  if (node.type === "playbook")
    return objectHrefFor(
      role,
      `${navHref("processes")}/${enc(node.id)}`,
      "playbook",
      node.id
    );
  if (node.id.startsWith("step:")) return navHref("tools");
  return openIn({
    kind: "object",
    objectKind: node.subtype === "capability" ? "capability" : "tool",
    id: node.id,
  }).href;
}

// ── A section inside a space or a project (decision 573c6a88) ──────────────

/** Where a map page reads: the pod, or one space or project. */
export type MapScope =
  | { kind: "pod" }
  | { kind: "workspace"; id: string }
  | { kind: "project"; id: string };

/** A scoped card: a count read from the map's own answer, a door when its list filters. */
export interface ScopedCard {
  key: "kinds" | "records" | "processes" | "automations" | "tools";
  count: number;
  /** The list filtered to the scope; null when that list cannot filter to it yet. */
  href: string | null;
}

/**
 * The cards of a section inside a scope, counted from the SAME answer the
 * map draws (the pod's own cards count the whole pod). A card is a door
 * only to a list that filters to the scope (Entities and Processes take a
 * space): a list that would show the whole pod under the scope's name is
 * not offered.
 */
export function scopedCards(
  map: MapAnswer,
  scope: Exclude<MapScope, { kind: "pod" }>
): ScopedCard[] {
  const space = scope.kind === "workspace" ? scope.id : null;
  // The scope rides along (`?scope=`): the sidebar stays the space's there.
  const inScope = { scope: `${scope.kind}:${scope.id}` };
  if (map.section === "data") {
    return [
      { key: "kinds", count: map.answer.kinds.length, href: null },
      {
        key: "records",
        count: map.answer.total,
        href: space ? navHref("entities", { space, ...inScope }) : null,
      },
    ];
  }
  const count = (type: EngineMapNodeType) =>
    map.answer.nodes.filter((n) => n.type === type).length;
  return [
    {
      key: "processes",
      count: count("playbook"),
      href: space ? navHref("processes", { space, ...inScope }) : null,
    },
    { key: "automations", count: count("automation"), href: null },
    { key: "tools", count: count("tool"), href: null },
  ];
}

/**
 * The panel's read of the map's op, through the frame read door as the
 * map's own cell, in the page's scope: a space is its lens, a project its
 * project lens (one map of its spaces), the pod neither. The frame reads in
 * the same lens (`GraphMapView`'s scope), so the panel and the map agree.
 */
export function mapReadInput(
  section: MapSectionId,
  cellKey: string,
  scope: MapScope
): {
  surface: { kind: "cell"; typeKey: string };
  op: (typeof MAP_OP)[MapSectionId];
  params: Record<string, never>;
  workspaceId: string | null;
  projectId?: string;
} {
  return {
    surface: { kind: "cell", typeKey: cellKey },
    op: MAP_OP[section],
    params: {},
    workspaceId: scope.kind === "workspace" ? scope.id : null,
    ...(scope.kind === "project" ? { projectId: scope.id } : {}),
  };
}
