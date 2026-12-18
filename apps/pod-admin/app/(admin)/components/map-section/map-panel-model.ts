/**
 * The panel beside a section's map (decision 573c6a88, preview baa01864):
 * what it holds at rest, and what it holds for the node the person selected
 * on the map. Pure: `map-panel.tsx` draws it, its tests drive it.
 *
 *   rest      the section's Needs you now (capped), its four cards counted
 *             from the SAME answer the map draws (Data: kinds, entities,
 *             linked not drawn, linked to nothing; Engine: automations, the
 *             processes they start, the automations that run their own
 *             steps, the processes a person starts: round 2, decision
 *             5e8b28d8, option A: what the map leaves out is said ONCE,
 *             here), Earlier changes;
 *   selected  the node's detail, read from that answer (`data.kinds` /
 *             `engine.map`, through the frame read door, so the same
 *             floor): a kind's links in and out; an automation read top to
 *             bottom (When, If, its steps or the process it starts with
 *             who does each stage, what it writes); an event's, a
 *             process's or a tool's links, each a row that selects the
 *             other node.
 *
 * A selection the answer does not hold (a node of another section, a kind
 * the viewer no longer reads) is `missing`, said as such, never a blank
 * panel. A failed read of the answer is `failed`, never an empty detail.
 */

import {
  resolveObjectNounPlural,
  humanizeToken,
} from "@synap-core/types/vocabulary";
import {
  dataKindsDrawn,
  engineAttentionOf,
  engineRiverCreatedKinds,
  engineRiverFoldCopies,
  engineRiverMembers,
  engineRiverModel,
  engineRiverPickHoldsPerson,
  parseEngineRiverPick,
  type EngineRiverPick,
  type DataKindsAnswer,
  type EngineMapAnswer,
  type EngineMapNode,
  type EngineMapNodeType,
  type EngineMapStage,
  type EngineMapTrigger,
  type MapSelection,
} from "@synap-core/types/cell-bridge";
import {
  navHref,
  objectHrefFor,
  type NavId,
  type NavItem,
} from "../../../../lib/console-nav";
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
    : selection.type === "event" ||
        selection.type === "playbook" ||
        selection.type === "automation" ||
        selection.type === "tool" ||
        selection.type === "river";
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

/** One step of an automation's own flow, with the tool it calls when the map holds it. */
export interface FlowStepRow {
  label: string | null;
  type: string;
  tool: EngineMapNode | null;
}

/**
 * An automation read top to bottom (the preview's "How it runs"): When (its
 * trigger), If (its first condition), then EITHER the process it starts with
 * its stages and who does each, OR its own steps with the tools they call;
 * Writes (the kinds its steps create or update).
 */
export interface AutomationFlow {
  when: EngineMapTrigger | null;
  condition: string | null;
  /** The process it starts (its first), or null: it runs its own steps. */
  process: EngineMapNode | null;
  stages: EngineMapStage[];
  steps: FlowStepRow[];
  writes: string[];
}

export interface EngineDetail {
  type: EngineMapNodeType;
  node: EngineMapNode;
  groups: EngineGroup[];
  /** An automation's read, top to bottom; null for the other parts. */
  flow: AutomationFlow | null;
}

/**
 * Which groups each part has, in the order the panel draws them. An
 * automation has none: its read is its flow (`AutomationFlow`), whose steps
 * name the tools it uses and whose process is the one it starts.
 */
export const ENGINE_GROUPS: Readonly<
  Record<EngineMapNodeType, readonly EngineGroupKey[]>
> = {
  event: ["starts"],
  automation: [],
  playbook: ["startedBy", "uses"],
  tool: ["usedBy"],
};

/** The step types an automation's flow reads as its If, or as the process it starts: not listed as steps. */
const NOT_A_STEP = new Set(["condition", "guard", "switch", "playbook_run"]);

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
    starts: () => [...out("automation"), ...out("playbook")],
    uses: () => out("tool"),
    startedBy: () => [...into("event"), ...into("automation")],
    usedBy: () => [...into("playbook"), ...into("automation")],
  };
  let flow: AutomationFlow | null = null;
  if (node.type === "automation") {
    const process = out("playbook")[0] ?? null;
    flow = {
      when: node.trigger,
      condition: node.condition,
      process,
      stages: process?.stages ?? [],
      steps: process
        ? []
        : node.steps
            .filter((st) => !NOT_A_STEP.has(st.type))
            .map((st) => ({
              label: st.label,
              type: st.type,
              tool: st.tool ? (byId.get(st.tool) ?? null) : null,
            })),
      writes: node.writes,
    };
  }
  return {
    type: node.type,
    node,
    groups: ENGINE_GROUPS[node.type].map((key) => ({
      key,
      rows: rowsOf[key](),
    })),
    flow,
  };
}

// ── Engine: a box or a band of the river (frame contract 41) ───────────────

/** Automations a river pick lists before "Show all". */
export const RIVER_ROWS_CAP = 8;

/**
 * A box, a band or the person's ribbon of the Engine's river (founder, 17
 * Dec 2026, direction C): the automations it holds, copies of one read as
 * one line (the in-error first, then the busiest), how many need a look,
 * and the processes a person starts when the pick holds them. Read from the
 * same answer and the same model the frame draws (`engineRiverModel`).
 */
export interface RiverDetail {
  type: "river";
  pick: EngineRiverPick;
  /** Automations in it (copies counted one by one). */
  total: number;
  rows: Array<{ lead: EngineMapNode; copies: number }>;
  errors: number;
  warnings: number;
  /** Processes a person starts, when the pick holds them; else 0. */
  person: number;
  /** The kinds its automations create, read from every one of them (copies too), as the frame reads them. */
  created: string[];
}

/** A river pick of the `engine.map` answer, or null when its id names none. */
export function riverDetail(
  answer: EngineMapAnswer,
  id: string
): RiverDetail | null {
  const pick = parseEngineRiverPick(id);
  if (!pick) return null;
  const model = engineRiverModel(answer);
  const members = engineRiverMembers(model, pick);
  const person = engineRiverPickHoldsPerson(pick) ? model.skip : 0;
  if (members.length === 0 && person === 0) return null;
  return {
    type: "river",
    pick,
    total: members.length,
    rows: engineRiverFoldCopies(members),
    errors: members.filter((n) => engineAttentionOf(n) === "error").length,
    warnings: members.filter((n) => engineAttentionOf(n) === "warning").length,
    person,
    created: engineRiverCreatedKinds(members),
  };
}

/** A daily schedule's time ("05:00"), from its cron; null for any other. */
export function dailyTimeOf(schedule: string | null): string | null {
  if (!schedule) return null;
  const f = schedule.trim().split(/\s+/);
  if (f.length < 5) return null;
  const [min, hour, dom, mon, dow] = f;
  if (dom !== "*" || mon !== "*" || dow !== "*") return null;
  if (!/^\d+$/.test(min ?? "") || !/^\d+$/.test(hour ?? "")) return null;
  return `${hour!.padStart(2, "0")}:${min!.padStart(2, "0")}`;
}

// ── The four cards at rest (round 2, option A) ─────────────────────────────

/** A card of the panel at rest, counted from the map's own answer. */
export type RestCardKey =
  | "kinds"
  | "records"
  | "notDrawn"
  | "unlinked"
  | "automations"
  | "processes"
  | "stepsOnly"
  | "byPerson";

export interface RestCard {
  key: RestCardKey;
  count: number;
  /** How many of them are in error (automations), else 0. */
  errors: number;
  /** The list it opens; null when no list this viewer opens fits the scope. */
  href: string | null;
  /** What colours its mark: an engine family, a hue offset (a data card), or null (neutral). */
  tint: EngineMapNodeType | number | null;
  /** The answer was cut: the count is a floor ("300+"), never exact. */
  atLeast: boolean;
}

/** The console page each card opens. */
const CARD_PAGE: Record<RestCardKey, NavId> = {
  kinds: "kinds",
  records: "entities",
  notDrawn: "kinds",
  unlinked: "kinds",
  automations: "automations",
  processes: "processes",
  stepsOnly: "automations",
  byPerson: "processes",
};

/** The pages whose list takes a space (`?space=`): a card is a door there inside a space. */
const SPACE_LISTS: ReadonlySet<NavId> = new Set<NavId>([
  "entities",
  "processes",
]);

/**
 * The panel's four cards, counted from the SAME answer the map draws (the
 * map draws what is left; the panel says what it leaves out, once: option A,
 * decision 5e8b28d8). Data: its kinds, its things, the linked kinds the map
 * does not draw and the kinds linked to nothing (`dataKindsDrawn`, the
 * frame's own choice). Engine: its automations (and how many are in error),
 * the processes an automation starts, the automations that run their own
 * steps (start no process) and the processes a person starts. A count a cut
 * answer cannot claim is not offered. A member sees what they read, no
 * more: the first two. A card is a door only to a page this viewer opens,
 * and inside a scope only to a list that filters to it.
 */
export function restCards(
  map: MapAnswer,
  opts: {
    scope: MapScope;
    /** The section's pages this viewer opens (`useSectionDashboard().pages`). */
    pages: readonly Pick<NavItem, "id">[];
    member: boolean;
  }
): RestCard[] {
  const { scope, pages, member } = opts;
  const opens = new Set(pages.map((p) => p.id));
  const space = scope.kind === "workspace" ? scope.id : null;
  const hrefOf = (key: RestCardKey): string | null => {
    const page = CARD_PAGE[key];
    if (!opens.has(page)) return null;
    if (scope.kind === "pod") return navHref(page);
    if (space && SPACE_LISTS.has(page))
      return navHref(page, { space, scope: `workspace:${space}` });
    return null;
  };
  const card = (
    key: RestCardKey,
    count: number,
    tint: RestCard["tint"],
    errors = 0
  ): RestCard => ({
    key,
    count,
    errors,
    href: hrefOf(key),
    tint,
    atLeast: map.answer.cut,
  });
  if (map.section === "data") {
    const a = map.answer;
    const cards = [
      card("kinds", a.kinds.length, 0),
      card("records", a.total, 60),
    ];
    if (member) return cards;
    const drawn = dataKindsDrawn(a);
    cards.push(card("notDrawn", drawn.notDrawn.length, null));
    if (!a.cut) cards.push(card("unlinked", drawn.unlinked.length, null));
    return cards;
  }
  const a = map.answer;
  const automations = a.nodes.filter((n) => n.type === "automation");
  const processes = a.nodes.filter((n) => n.type === "playbook");
  const starts = new Set(
    a.edges.filter((e) => e.relation === "runs").map((e) => e.source)
  );
  const cards = [
    card(
      "automations",
      automations.length,
      "automation",
      automations.filter((n) => n.health === "error").length
    ),
    card(
      "processes",
      processes.filter((n) => n.startedBy === "automation").length,
      "playbook"
    ),
  ];
  if (member) return cards;
  if (!a.cut)
    cards.push(
      card(
        "stepsOnly",
        automations.filter((n) => !starts.has(n.id)).length,
        "automation"
      )
    );
  // Only when every process could say what starts it: one that could not
  // (a cut answer, another space) would make the count a false floor.
  if (processes.every((n) => n.startedBy !== null))
    cards.push(
      card(
        "byPerson",
        processes.filter((n) => n.startedBy === "person").length,
        "playbook"
      )
    );
  return cards;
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
  | { state: "ready"; detail: KindDetail | EngineDetail | RiverDetail };

/**
 * The map's answer as the panel reads it: `absent` when the pod has no map
 * to draw (no Synap plan: the map's place says so, nothing failed).
 */
export type MapRead = ReadState<MapAnswer> | { state: "absent" };

/** The map's answer at rest, as far as it is known (the cards read it). */
export type RestAnswerState =
  | { state: "loading" }
  | { state: "failed" }
  | { state: "absent" }
  | { state: "ready"; answer: MapAnswer };

export type PanelState =
  | { mode: "rest"; map: RestAnswerState }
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
    const rest: RestAnswerState = answer
      ? { state: "ready", answer }
      : map.state === "ready"
        ? { state: "failed" }
        : { state: map.state };
    return { mode: "rest", map: rest };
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
      : selection.type === "river"
        ? riverDetail(answer.answer, selection.id)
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
): string | null {
  const enc = encodeURIComponent;
  // An event is no object: what it starts is its door (the panel's rows).
  if (node.type === "event") return null;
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
