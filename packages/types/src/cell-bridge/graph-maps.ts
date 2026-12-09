/**
 * The three pod-wide MAPS a frame may draw (frame contract 17, graph
 * consolidation step 7, inventory 4049a8d4): what the pod holds as kinds
 * (`kinds.map`), its things and how they link (`data.map`), and what runs
 * (`engine.map`). Each answer is a lean NETWORK, the shape headless
 * `NetworkGraph` is built from: nodes with a type the cell colours by, edges
 * between two returned nodes only, and a `cut` that says when a cap dropped
 * part of it.
 *
 * Each fold is an ALLOWLIST over rows the server already read as the viewer
 * (like `automationsListAnswer`): a column added to a table later reaches no
 * frame until it is named here. An edge whose end is not a returned node is
 * dropped: an edge is never a way to learn that a hidden thing exists. A part
 * that is not a list was not that read: the fold throws, so the frame gets an
 * error, never an empty map.
 *
 * Pure and dependency-free, like the rest of this leaf.
 */

const recordOf = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
const textOrNull = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.length > 0 ? v.slice(0, max) : null;
const countOrNull = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null;
function listOf(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${what} could not be read.`);
  return value;
}

/** The most kinds a `kinds.map` answer carries. */
export const KINDS_MAP_MAX_KINDS = 300;
/** The most links a `kinds.map` answer carries. */
export const KINDS_MAP_MAX_LINKS = 1000;
/** The most things a `data.map` answer carries (the server's own cap). */
export const DATA_MAP_MAX_NODES = 250;
/** The most of each machinery type an `engine.map` answer carries. */
export const ENGINE_MAP_MAX_PER_TYPE = 300;
/** The most tools an `engine.map` answer carries. */
export const ENGINE_MAP_MAX_TOOLS = 200;
/** The most edges an `engine.map` answer carries. */
export const ENGINE_MAP_MAX_EDGES = 1000;

// ── kinds.map ───────────────────────────────────────────────────────────────

export interface KindsMapKind {
  id: string;
  slug: string;
  name: string;
  /** A kind is what a thing IS; a role is a hat it wears. */
  profileKind: "kind" | "role";
  /** The icon name the kind declares (`uiHints.icon`), else null. */
  icon: string | null;
  /** How many things of it the viewer reads; null when not counted. */
  count: number | null;
  /** The kind's space; null = pod-wide. */
  workspaceId: string | null;
}

export interface KindsMapLink {
  id: string;
  /** Kind slugs, both in `kinds`. */
  source: string;
  target: string;
  /** The relation's slug, or `applies_to` for a role's kinds. */
  relation: string;
  label: string | null;
  directional: boolean;
  /** `relation`: a declared relation between kinds; `role`: a role that applies to a kind. */
  via: "relation" | "role";
}

export interface KindsMapAnswer {
  kinds: KindsMapKind[];
  links: KindsMapLink[];
  /** True when a cap dropped kinds or links. */
  cut: boolean;
}

export interface KindsMapParts {
  /** `profiles.list`'s rows, as the viewer reads them. */
  profiles: unknown;
  /** `entities.countByProfileAll`'s `counts` (slug → count); null: not counted. */
  counts: unknown;
  /** `profile_relations` rows whose two kinds the viewer reads. */
  relations: unknown;
  /** `relationDefs.list`'s rows, as the viewer reads them (labels). */
  relationDefs: unknown;
}

/**
 * The `kinds.map` answer: every kind and role the viewer reads, with the
 * relations declared between kinds (`profile_relations`) and the kinds each
 * role applies to. A relation to a kind the viewer does not read is dropped.
 */
export function kindsMapAnswer(parts: KindsMapParts): KindsMapAnswer {
  const profiles = listOf(recordOf(parts.profiles).profiles, "The kinds");
  const relations = listOf(parts.relations, "The kinds' relations");
  const defs = listOf(
    recordOf(parts.relationDefs).relationDefs,
    "The relation types"
  );
  const counts =
    parts.counts === null ? null : recordOf(recordOf(parts.counts).counts);

  const rows = profiles
    .map(recordOf)
    .filter((p) => typeof p.id === "string" && typeof p.slug === "string");
  const kept = rows.slice(0, KINDS_MAP_MAX_KINDS);
  const slugById = new Map<string, string>();
  const kinds: KindsMapKind[] = kept.map((p) => {
    const slug = String(p.slug).slice(0, 100);
    slugById.set(String(p.id), slug);
    return {
      id: String(p.id),
      slug,
      name: textOrNull(p.displayName, 200) ?? slug,
      profileKind: p.profileKind === "role" ? "role" : "kind",
      icon: textOrNull(recordOf(p.uiHints).icon, 64),
      count: counts ? (countOrNull(counts[slug]) ?? 0) : null,
      workspaceId: textOrNull(p.workspaceId, 64),
    };
  });
  const slugs = new Set(kinds.map((k) => k.slug));

  const defById = new Map(
    defs
      .map(recordOf)
      .filter((d) => typeof d.id === "string")
      .map((d) => [String(d.id), d] as const)
  );

  const links: KindsMapLink[] = [];
  const seen = new Set<string>();
  const push = (link: KindsMapLink) => {
    const key = `${link.via}:${link.source}:${link.target}:${link.relation}`;
    if (seen.has(key)) return;
    seen.add(key);
    links.push(link);
  };
  for (const r of relations.map(recordOf)) {
    const source = slugById.get(String(r.sourceProfileId));
    const target = slugById.get(String(r.targetProfileId));
    if (!source || !target) continue;
    const def = defById.get(String(r.relationDefId));
    // A relation type the viewer does not read names nothing: dropped.
    if (!def) continue;
    const relation = textOrNull(def.slug, 100) ?? "related";
    // A profile relation's key is its three ids (composite primary key).
    push({
      id: `relation:${source}:${target}:${relation}`,
      source,
      target,
      relation,
      label: textOrNull(def.displayName, 200),
      directional: def.isDirectional !== false,
      via: "relation",
    });
  }
  for (const p of kept) {
    if (p.profileKind !== "role" || !Array.isArray(p.applicableKinds)) continue;
    const role = slugById.get(String(p.id));
    if (!role) continue;
    for (const kind of p.applicableKinds) {
      if (typeof kind !== "string" || !slugs.has(kind) || kind === role)
        continue;
      push({
        id: `role:${role}:${kind}`,
        source: role,
        target: kind,
        relation: "applies_to",
        label: null,
        directional: true,
        via: "role",
      });
    }
  }
  return {
    kinds,
    links: links.slice(0, KINDS_MAP_MAX_LINKS),
    cut:
      rows.length > KINDS_MAP_MAX_KINDS || links.length > KINDS_MAP_MAX_LINKS,
  };
}

// ── data.map ────────────────────────────────────────────────────────────────

export interface DataMapNode {
  id: string;
  /** The thing's kind slug. */
  kind: string;
  title: string | null;
  /** The roles it wears that the viewer reads. */
  roles: string[];
  workspaceId: string | null;
}

export interface DataMapEdge {
  id: string;
  source: string;
  target: string;
  /** The relation type, or the property slug of a structural link. */
  relation: string;
  /** `relation`: a link a person or agent made; `property`: a field that names the other thing. */
  via: "relation" | "property";
}

export interface DataMapAnswer {
  nodes: DataMapNode[];
  edges: DataMapEdge[];
  /** How many things match, before the cap. */
  total: number;
  hasMore: boolean;
  /** True when a cap or an offset left part of the graph out. */
  cut: boolean;
}

/**
 * The `data.map` answer: the System Map's bounded entity graph
 * (`graph.getSystemMapEntityGraph`) without previews: id, kind, title, roles
 * and space per thing; each edge between two returned things.
 */
export function dataMapAnswer(answer: unknown): DataMapAnswer {
  const read = recordOf(answer);
  const rawNodes = listOf(read.nodes, "The things");
  const rawEdges = listOf(read.edges, "The links");
  const nodes: DataMapNode[] = rawNodes
    .map(recordOf)
    .filter((n) => typeof n.id === "string" && typeof n.type === "string")
    .slice(0, DATA_MAP_MAX_NODES)
    .map((n) => ({
      id: String(n.id),
      kind: String(n.type).slice(0, 100),
      title: textOrNull(n.title, 200),
      roles: Array.isArray(n.facetSlugs)
        ? n.facetSlugs
            .filter((s): s is string => typeof s === "string")
            .slice(0, 20)
        : [],
      workspaceId: textOrNull(n.workspaceId, 64),
    }));
  const ids = new Set(nodes.map((n) => n.id));
  const edges: DataMapEdge[] = [];
  for (const e of rawEdges.map(recordOf)) {
    const source = String(e.sourceEntityId);
    const target = String(e.targetEntityId);
    if (!ids.has(source) || !ids.has(target)) continue;
    const structural = e.edgeClass === "structural";
    const relation =
      textOrNull(structural ? e.propertySlug : e.type, 100) ?? "related";
    edges.push({
      id: `${structural ? "p" : "r"}:${source}:${target}:${relation}`,
      source,
      target,
      relation,
      via: structural ? "property" : "relation",
    });
  }
  const pagination = recordOf(read.pagination);
  return {
    nodes,
    edges,
    total: countOrNull(read.total) ?? nodes.length,
    hasMore: pagination.hasMore === true,
    cut: read.complete !== true || rawNodes.length > nodes.length,
  };
}

// ── engine.map ──────────────────────────────────────────────────────────────

export type EngineMapNodeType = "playbook" | "automation" | "tool";

export interface EngineMapNode {
  /**
   * A row's id; a tool an automation's flow calls by name (a `capability`,
   * `skill` or `tool` step) is `step:<step type>:<its verb, skill or tool>`,
   * one node however many automations call it.
   */
  id: string;
  type: EngineMapNodeType;
  name: string;
  status: string | null;
  /**
   * A tool's kind: a tool row's (`mcp`, `api`...), `capability` for a granted
   * capability, or the flow step's type (`capability`, `skill`, `tool`) for a
   * tool an automation calls; null for the others.
   */
  subtype: string | null;
  workspaceId: string | null;
}

export interface EngineMapEdge {
  id: string;
  source: string;
  target: string;
  /**
   * `runs`: an automation starts the playbook; `grants`: the playbook may use
   * the tool; `uses`: an automation's flow calls the tool (a step).
   */
  relation: "runs" | "grants" | "uses";
}

/** The flow step types that call a tool by name, and the data key(s) naming it. */
const TOOL_STEP_KEYS: Record<string, readonly string[]> = {
  capability: ["verbId"],
  skill: ["skillName", "skillId"],
  tool: ["toolName", "toolId"],
};

/** A flow step that calls a tool: its node id and the name a person reads; null for any other step. */
function toolStepOf(
  step: Record<string, unknown>
): { id: string; name: string; subtype: string } | null {
  const type = typeof step.type === "string" ? step.type : "";
  const keys = TOOL_STEP_KEYS[type];
  if (!keys) return null;
  const data = recordOf(step.data);
  for (const key of keys) {
    const ref = textOrNull(data[key], 200);
    if (!ref) continue;
    // A skill or tool named only by its id reads by the step's label.
    const name =
      key === "skillId" || key === "toolId"
        ? (textOrNull(data.label, 200) ?? ref)
        : ref;
    return { id: `step:${type}:${ref}`, name, subtype: type };
  }
  return null;
}

export interface EngineMapAnswer {
  nodes: EngineMapNode[];
  edges: EngineMapEdge[];
  /** True when a cap dropped machinery or edges. */
  cut: boolean;
}

export interface EngineMapParts {
  /** `playbooks.listAllPage`'s answer, as the viewer reads it. */
  playbooks: unknown;
  /** `automations.list`'s answer, as the viewer reads it. */
  automations: unknown;
  /** `playbook_automations` rows of the playbooks read. */
  joins: unknown;
  /** `links` rows `playbook --grants--> tool | capability` of the playbooks read. */
  grants: unknown;
  /** The granted `tools` rows the viewer reads. */
  tools: unknown;
  /** The granted `capabilities` rows the viewer reads. */
  capabilities: unknown;
}

/**
 * The `engine.map` answer: the playbooks, automations and tools the viewer
 * reads, an automation linked to each playbook it runs (its flow's
 * `playbook_run` steps, the playbook's own flow automation, or a
 * `playbook_automations` row), and each playbook to the tools and
 * capabilities it is granted.
 */
export function engineMapAnswer(parts: EngineMapParts): EngineMapAnswer {
  const playbookRows = listOf(
    recordOf(parts.playbooks).playbooks,
    "The playbooks"
  ).map(recordOf);
  const automationRows = (
    Array.isArray(parts.automations)
      ? parts.automations
      : listOf(recordOf(parts.automations).automations, "The automations")
  ).map(recordOf);
  const joins = listOf(parts.joins, "The playbooks' automations").map(recordOf);
  const grants = listOf(parts.grants, "The playbooks' tools").map(recordOf);
  const toolRows = listOf(parts.tools, "The tools").map(recordOf);
  const capabilityRows = listOf(parts.capabilities, "The capabilities").map(
    recordOf
  );

  const nodes: EngineMapNode[] = [];
  const ids = new Set<string>();
  const add = (n: EngineMapNode) => {
    if (ids.has(n.id)) return;
    ids.add(n.id);
    nodes.push(n);
  };
  const playbooks = playbookRows
    .filter((p) => typeof p.id === "string")
    .slice(0, ENGINE_MAP_MAX_PER_TYPE);
  const automations = automationRows
    .filter((a) => typeof a.id === "string")
    .slice(0, ENGINE_MAP_MAX_PER_TYPE);
  for (const p of playbooks) {
    add({
      id: String(p.id),
      type: "playbook",
      name: textOrNull(p.name, 200) ?? "",
      status: textOrNull(p.status, 32),
      subtype: null,
      workspaceId: textOrNull(p.workspaceId, 64),
    });
  }
  for (const a of automations) {
    add({
      id: String(a.id),
      type: "automation",
      name: textOrNull(a.name, 200) ?? "",
      status: textOrNull(a.status, 32),
      subtype: null,
      workspaceId: textOrNull(a.workspaceId, 64),
    });
  }
  const tools = [
    ...toolRows
      .filter((t) => typeof t.id === "string")
      .map((t) => ({
        id: String(t.id),
        name: textOrNull(t.name, 200) ?? "",
        status: textOrNull(t.status, 32),
        subtype: textOrNull(t.kind, 32),
        workspaceId: textOrNull(t.workspaceId, 64),
      })),
    ...capabilityRows
      .filter((c) => typeof c.id === "string")
      .map((c) => ({
        id: String(c.id),
        name: textOrNull(c.name, 200) ?? "",
        status: null,
        subtype: "capability",
        workspaceId: textOrNull(c.workspaceId, 64),
      })),
  ];
  // The tools the automations' flows call by name (a `capability`, `skill`
  // or `tool` step): one node per tool, after the granted ones.
  const toolSteps = new Map<
    string,
    { id: string; name: string; subtype: string }
  >();
  const stepsOf = (a: Record<string, unknown>) => {
    const flowNodes = recordOf(a.flowDefinition).nodes;
    return Array.isArray(flowNodes) ? flowNodes.map(recordOf) : [];
  };
  for (const a of automations) {
    for (const step of stepsOf(a)) {
      const t = toolStepOf(step);
      if (t && !toolSteps.has(t.id)) toolSteps.set(t.id, t);
    }
  }
  tools.push(
    ...[...toolSteps.values()].map((t) => ({
      ...t,
      status: null,
      workspaceId: null,
    }))
  );
  for (const t of tools.slice(0, ENGINE_MAP_MAX_TOOLS)) {
    add({ ...t, type: "tool" });
  }

  const edges: EngineMapEdge[] = [];
  const seen = new Set<string>();
  const edge = (
    source: unknown,
    target: unknown,
    relation: EngineMapEdge["relation"]
  ) => {
    if (typeof source !== "string" || typeof target !== "string") return;
    if (!ids.has(source) || !ids.has(target)) return;
    const id = `${relation}:${source}:${target}`;
    if (seen.has(id)) return;
    seen.add(id);
    edges.push({ id, source, target, relation });
  };
  for (const a of automations) {
    for (const n of stepsOf(a)) {
      if (n.type === "playbook_run") {
        edge(a.id, recordOf(n.data).playbookId, "runs");
        continue;
      }
      const t = toolStepOf(n);
      if (t) edge(a.id, t.id, "uses");
    }
    // Already-folded rows (`automationsListAnswer`) carry the same steps.
    if (Array.isArray(a.runsPlaybooks)) {
      for (const r of a.runsPlaybooks.map(recordOf))
        edge(a.id, r.playbookId, "runs");
    }
  }
  for (const p of playbooks) edge(p.flowAutomationId, p.id, "runs");
  for (const j of joins) edge(j.automationId, j.playbookId, "runs");
  for (const g of grants) {
    if (g.linkType !== "grants" || g.fromType !== "playbook") continue;
    edge(g.fromId, g.toId, "grants");
  }
  return {
    nodes,
    edges: edges.slice(0, ENGINE_MAP_MAX_EDGES),
    cut:
      playbookRows.length > ENGINE_MAP_MAX_PER_TYPE ||
      automationRows.length > ENGINE_MAP_MAX_PER_TYPE ||
      tools.length > ENGINE_MAP_MAX_TOOLS ||
      edges.length > ENGINE_MAP_MAX_EDGES ||
      recordOf(parts.playbooks).nextCursor != null,
  };
}

// ── data.kinds ──────────────────────────────────────────────────────────────

/** The most kinds a `data.kinds` answer carries. */
export const DATA_KINDS_MAX_KINDS = 300;
/** The most kind-to-kind links a `data.kinds` answer carries. */
export const DATA_KINDS_MAX_LINKS = 1000;

export interface DataKindsKind {
  /** The kind's slug. */
  kind: string;
  /** How many things of it the viewer reads. */
  count: number;
}

export interface DataKindsLink {
  id: string;
  /** Kind slugs, both in `kinds`. */
  source: string;
  target: string;
  /** The relation type, or the property slug of a structural link. */
  relation: string;
  /** `relation`: links a person or agent made; `property`: fields that name the other thing. */
  via: "relation" | "property";
  /** How many links of this relation join a thing of `source` to a thing of `target`. */
  count: number;
}

export interface DataKindsAnswer {
  /** The kinds that hold things, most things first. */
  kinds: DataKindsKind[];
  /** How the things of two kinds link, most links first. */
  links: DataKindsLink[];
  /** How many things the viewer reads in all. */
  total: number;
  /** True when a cap dropped kinds or links. */
  cut: boolean;
}

/**
 * The `data.kinds` answer: what the pod holds, by kind. The System Map's
 * overview (`graph.getSystemMapOverview`, already folded over the things the
 * viewer reads): each kind with its count, and each relation type (or
 * property) that joins things of two kinds, with how many links. A link to a
 * kind not kept is dropped; a part that is not a list was not read: throws.
 */
export function dataKindsAnswer(answer: unknown): DataKindsAnswer {
  const read = recordOf(answer);
  const clusters = listOf(read.kindClusters, "The kinds")
    .map(recordOf)
    .filter((c) => typeof c.kind === "string" && c.kind.length > 0)
    .map((c) => ({
      kind: String(c.kind).slice(0, 100),
      count: countOrNull(c.count) ?? 0,
    }))
    .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));
  const bundles = listOf(read.relationBundles, "The links between kinds");
  const kinds = clusters.slice(0, DATA_KINDS_MAX_KINDS);
  const kept = new Set(kinds.map((k) => k.kind));
  const links: DataKindsLink[] = [];
  for (const b of bundles.map(recordOf)) {
    const source = textOrNull(b.sourceKind, 100);
    const target = textOrNull(b.targetKind, 100);
    if (!source || !target || !kept.has(source) || !kept.has(target)) continue;
    const via = b.edgeClass === "structural" ? "property" : "relation";
    const relation = textOrNull(b.type, 100) ?? "related";
    links.push({
      id: `${via === "property" ? "p" : "r"}:${source}:${target}:${relation}`,
      source,
      target,
      relation,
      via,
      count: countOrNull(b.count) ?? 0,
    });
  }
  links.sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
  const totals = recordOf(read.totals);
  return {
    kinds,
    links: links.slice(0, DATA_KINDS_MAX_LINKS),
    total:
      countOrNull(totals.entities) ??
      clusters.reduce((sum, k) => sum + k.count, 0),
    cut:
      clusters.length > DATA_KINDS_MAX_KINDS ||
      links.length > DATA_KINDS_MAX_LINKS,
  };
}

// ── The selected node of a map (frame → host) ──────────────────────────────

/**
 * A map page whose host shows the selected node beside the map (pod admin's
 * Data and Engine, decision 573c6a88): the frame tells the host which node
 * the person selected with the bridge's `updateContext` (`synap:context-update`,
 * "what the person is looking at now"; an MCP host reads the same call as
 * `ui/update-model-context`), under this one key of `meta`. No new message:
 * the host reads the key, and a host that does not read it loses nothing.
 *
 *   frame → host   `synap:context-update` { meta: { mapSelection: { type, id } } }
 *                  `{ mapSelection: null }` = the person cleared it
 *
 * The host says it shows the selection with its filters (`MAP_HOST_SELECTS`,
 * on `synap:init` `filters`): a map frame that sees it posts the selection
 * on a node's click instead of opening or drilling; without it the frame
 * keeps its own click (an older host, or a host with no panel).
 */
export const MAP_SELECTION_META_KEY = "mapSelection" as const;

/** What a map node is: a kind of the data map, or a part of the engine. */
export const MAP_SELECTION_TYPES = [
  "kind",
  "playbook",
  "automation",
  "tool",
] as const;
export type MapSelectionType = (typeof MAP_SELECTION_TYPES)[number];

export interface MapSelection {
  type: MapSelectionType;
  /** A kind's slug, or the engine part's id as `engine.map` names it. */
  id: string;
}

/** The host filter that says the host shows the selected node. */
export const MAP_HOST_SELECTS = { selection: "host" } as const;

/** Whether a frame's init `filters` say the host shows the selected node. */
export function hostShowsMapSelection(filters: unknown): boolean {
  return recordOf(filters).selection === MAP_HOST_SELECTS.selection;
}

/** The context-update meta a map frame posts for `selection`. */
export function mapSelectionMeta(
  selection: MapSelection | null
): Record<string, unknown> {
  return {
    [MAP_SELECTION_META_KEY]: selection
      ? { type: selection.type, id: selection.id }
      : null,
  };
}

/**
 * A context-update's meta → the selection it carries: the node, `null` when
 * the person cleared it, or `undefined` when the meta says nothing about a
 * selection (another key, or a selection that is not one: an unknown type,
 * an id that is not a short string). A malformed one is ignored, never read
 * as "cleared".
 */
export function parseMapSelection(
  meta: unknown
): MapSelection | null | undefined {
  const read = recordOf(meta);
  if (!Object.prototype.hasOwnProperty.call(read, MAP_SELECTION_META_KEY))
    return undefined;
  const value = read[MAP_SELECTION_META_KEY];
  if (value === null) return null;
  const sel = recordOf(value);
  const type = sel.type;
  const id = sel.id;
  if (
    typeof type !== "string" ||
    !(MAP_SELECTION_TYPES as readonly string[]).includes(type) ||
    typeof id !== "string" ||
    id.length === 0 ||
    id.length > 200
  ) {
    return undefined;
  }
  return { type: type as MapSelectionType, id };
}

// ── A map read across a project's spaces (decision 573c6a88) ───────────────

/**
 * Data's map of a project: the `data.kinds` answers of each of its spaces
 * the caller reads, as ONE answer of the same shape (each kind's things
 * summed, each link's count summed by its id, the totals summed, cut when
 * any was). A thing lives in one space, so a sum counts it once.
 */
export function mergeDataKinds(
  answers: readonly DataKindsAnswer[]
): DataKindsAnswer {
  const kinds = new Map<string, number>();
  const links = new Map<string, DataKindsLink>();
  let total = 0;
  let cut = false;
  for (const a of answers) {
    for (const k of a.kinds)
      kinds.set(k.kind, (kinds.get(k.kind) ?? 0) + k.count);
    for (const l of a.links) {
      const seen = links.get(l.id);
      links.set(
        l.id,
        seen ? { ...seen, count: seen.count + l.count } : { ...l }
      );
    }
    total += a.total;
    cut = cut || a.cut;
  }
  const kindRows = [...kinds.entries()]
    .map(([kind, count]) => ({ kind, count }))
    .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));
  const linkRows = [...links.values()].sort(
    (a, b) => b.count - a.count || a.id.localeCompare(b.id)
  );
  return {
    kinds: kindRows.slice(0, DATA_KINDS_MAX_KINDS),
    links: linkRows.slice(0, DATA_KINDS_MAX_LINKS),
    total,
    cut:
      cut ||
      kindRows.length > DATA_KINDS_MAX_KINDS ||
      linkRows.length > DATA_KINDS_MAX_LINKS,
  };
}

/**
 * Engine's map of a project: the `engine.map` answers of each of its
 * spaces as ONE answer. A pod-wide part (a playbook or a tool with no
 * space) shows in every space's read: kept once, by id, and so is each
 * edge. Cut when any was.
 */
export function mergeEngineMaps(
  answers: readonly EngineMapAnswer[]
): EngineMapAnswer {
  const nodes = new Map<string, EngineMapNode>();
  const edges = new Map<string, EngineMapEdge>();
  let cut = false;
  for (const a of answers) {
    for (const n of a.nodes) if (!nodes.has(n.id)) nodes.set(n.id, n);
    for (const e of a.edges) if (!edges.has(e.id)) edges.set(e.id, e);
    cut = cut || a.cut;
  }
  const edgeRows = [...edges.values()];
  return {
    nodes: [...nodes.values()],
    edges: edgeRows.slice(0, ENGINE_MAP_MAX_EDGES),
    cut: cut || edgeRows.length > ENGINE_MAP_MAX_EDGES,
  };
}
