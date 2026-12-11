/**
 * The WHOLE GRAPH a frame may draw (frame contract 20, decision 2329f2e0):
 * every thing the viewer reads in the host's lens, as a SKELETON: its id,
 * its kind and its title cut short, and the relations between two of those
 * things. Nothing else crosses: no property, no preview, no space, no date.
 *
 * The answer is COLUMNAR, not records, so 18,000 things stay a few hundred
 * KB compressed: a kind table (`kinds`), the things as parallel arrays
 * (`nodes.id[i]`, `nodes.kind[i]` an index into `kinds`, `nodes.title[i]`),
 * and the links as a flat list of triples `[source, target, relation]`, each
 * an index (source and target into `nodes`, relation into `relations`).
 *
 * A link is kept only when BOTH its ends are things of the answer: a link is
 * never a way to learn that a hidden thing exists (as `graph-maps.ts`).
 * Above `GRAPH_SKELETON_MAX_NODES` things the answer keeps the most recently
 * changed ones and says so (`cut`, `total` beside the node count), never a
 * silent cut.
 *
 * `version` is a digest of the answer's content (an ETag). A host that holds
 * a version passes it back (`version` param); when the answer would be the
 * same, the pod answers `{ unchanged: true, version }` instead of the data
 * (the HTTP 304 of the frame door).
 *
 * Pure and dependency-free, like the rest of this leaf: the server builds
 * the answer with `graphSkeletonAnswer` and digests it; a frame reads it with
 * `parseGraphSkeleton`.
 */

/** The most things one `graph.skeleton` answer carries; above it the answer is cut. */
export const GRAPH_SKELETON_MAX_NODES = 50_000;
/** The most links one answer carries (and the most relations the pod reads for it). */
export const GRAPH_SKELETON_MAX_LINKS = 200_000;
/** A thing's title is cut to this many characters. */
export const GRAPH_SKELETON_TITLE_MAX = 60;
/** The longest `version` a frame may pass back. */
export const GRAPH_SKELETON_VERSION_MAX = 64;
/**
 * The most JSON characters a `graph.skeleton` answer may take when a host
 * hands it to a frame (`cellBridgeAnswer`). Every other read is held to
 * `CELL_BRIDGE_MAX_ANSWER_CHARS` (1 M); the skeleton is bounded by its own
 * ceilings instead: at `GRAPH_SKELETON_MAX_NODES` things with full titles and
 * `GRAPH_SKELETON_MAX_LINKS` links it is about 9 M characters
 * (`graph-skeleton.test.ts` builds it). A pod admin's pod-wide graph of
 * 18,700 things was 1.7 M on 11 Dec 2026, over the 1 M cap: the host refused
 * it and the Entities page said "The entities could not be read."
 */
export const GRAPH_SKELETON_ANSWER_MAX_CHARS = 16_000_000;

/**
 * The renderer-bundle cell pod admin's Entities page places to draw the
 * whole graph (`cell:<bundle slug>:entity-graph`, `bundleCellKey`).
 */
export const WHOLE_GRAPH_CELL = "entity-graph";

/**
 * Is `typeKey` the Entities page's own whole-graph cell: the `entity-graph`
 * of the pod's active renderer bundle (`bundleSlug`, the one host set), the
 * cell pod admin places (`bundleCellKey`)? Only that cell may read a pod
 * admin's pod-wide graph (founder, 9 Dec 2026: a cell under review, a cell
 * version, a draft or any other package's cell reads what the person reads
 * as a person, never the admin-wide graph). No bundle: never.
 */
export function isWholeGraphCellKey(
  typeKey: string,
  bundleSlug: string | null
): boolean {
  return (
    typeof bundleSlug === "string" &&
    bundleSlug.length > 0 &&
    typeKey === `cell:${bundleSlug}:${WHOLE_GRAPH_CELL}`
  );
}

export interface GraphSkeletonNodes {
  /** Each thing's id. */
  id: string[];
  /** Each thing's kind, an index into `kinds`. */
  kind: number[];
  /** Each thing's title, cut to `GRAPH_SKELETON_TITLE_MAX`; "" when it has none. */
  title: string[];
}

export interface GraphSkeletonAnswer {
  unchanged?: false;
  /** The kind table, most things first. */
  kinds: string[];
  /** The relation table, most links first. */
  relations: string[];
  nodes: GraphSkeletonNodes;
  /** Flat triples `[source, target, relation]`: node, node, relation index. */
  links: number[];
  /** How many things the viewer reads in this lens (more than the nodes when cut). */
  total: number;
  /** True when a ceiling left things or links out. */
  cut: boolean;
  /** A digest of this answer's content. */
  version: string;
}

export interface GraphSkeletonUnchanged {
  unchanged: true;
  version: string;
}

export type GraphSkeletonRead = GraphSkeletonAnswer | GraphSkeletonUnchanged;

/** One thing as the server read it (already floored to the viewer). */
export interface GraphSkeletonEntityRow {
  id: string;
  type: string;
  title: string | null;
}

/** One relation as the server read it (already floored to the viewer). */
export interface GraphSkeletonRelationRow {
  sourceEntityId: string | null;
  targetEntityId: string | null;
  type: string;
}

export interface GraphSkeletonParts {
  /** The things, most recently changed first; at most `maxNodes + 1` read. */
  entities: readonly GraphSkeletonEntityRow[];
  /** The relations the viewer reads; at most `maxLinks + 1` read. */
  relations: readonly GraphSkeletonRelationRow[];
  /** How many things the viewer reads in the lens; null = `entities.length`. */
  total: number | null;
  /** The ceilings (tests lower them); default the constants above. */
  maxNodes?: number;
  maxLinks?: number;
}

/** A title as the graph shows it: one line, cut, never a broken character. */
export function graphSkeletonTitle(title: string | null | undefined): string {
  if (typeof title !== "string" || title.length === 0) return "";
  let t = title.replace(/\s+/g, " ").trim();
  if (t.length > GRAPH_SKELETON_TITLE_MAX) {
    t = t.slice(0, GRAPH_SKELETON_TITLE_MAX);
    // A cut between the two halves of a surrogate pair leaves half a character.
    const last = t.charCodeAt(t.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) t = t.slice(0, -1);
  }
  return t;
}

/** Index a list of labels by how often each is used, most used first. */
function tableOf(counts: Map<string, number>): {
  names: string[];
  index: Map<string, number>;
} {
  const names = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([name]) => name);
  return { names, index: new Map(names.map((n, i) => [n, i])) };
}

/**
 * The skeleton's content (everything but its `version`, which the server
 * digests from it). The things past `maxNodes` are left out (the rows come
 * most recently changed first), and a relation is kept only when both its
 * ends are kept things: a relation to a thing the viewer does not read, or
 * to a thing the ceiling left out, never crosses. A relation to itself and a
 * repeated `[source, target, relation]` are kept once at most.
 */
export function graphSkeletonAnswer(
  parts: GraphSkeletonParts
): Omit<GraphSkeletonAnswer, "version"> {
  const maxNodes = parts.maxNodes ?? GRAPH_SKELETON_MAX_NODES;
  const maxLinks = parts.maxLinks ?? GRAPH_SKELETON_MAX_LINKS;
  const rows = parts.entities.slice(0, maxNodes);
  const nodeIndex = new Map<string, number>();
  const kindCounts = new Map<string, number>();
  const kept: GraphSkeletonEntityRow[] = [];
  for (const row of rows) {
    if (typeof row.id !== "string" || nodeIndex.has(row.id)) continue;
    const kind =
      typeof row.type === "string" && row.type.length > 0
        ? row.type.slice(0, 100)
        : "thing";
    nodeIndex.set(row.id, kept.length);
    kept.push({ id: row.id, type: kind, title: row.title });
    kindCounts.set(kind, (kindCounts.get(kind) ?? 0) + 1);
  }
  const kinds = tableOf(kindCounts);

  const relationRows = parts.relations.slice(0, maxLinks);
  const seen = new Set<string>();
  const pairs: Array<[number, number, string]> = [];
  const relationCounts = new Map<string, number>();
  for (const r of relationRows) {
    if (!r.sourceEntityId || !r.targetEntityId) continue;
    const s = nodeIndex.get(r.sourceEntityId);
    const d = nodeIndex.get(r.targetEntityId);
    if (s === undefined || d === undefined || s === d) continue;
    const type =
      typeof r.type === "string" && r.type.length > 0
        ? r.type.slice(0, 100)
        : "related";
    const key = `${s}:${d}:${type}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push([s, d, type]);
    relationCounts.set(type, (relationCounts.get(type) ?? 0) + 1);
  }
  const relations = tableOf(relationCounts);
  const links = new Array<number>(pairs.length * 3);
  pairs.forEach(([s, d, type], i) => {
    links[i * 3] = s;
    links[i * 3 + 1] = d;
    links[i * 3 + 2] = relations.index.get(type)!;
  });

  const total = Math.max(parts.total ?? parts.entities.length, kept.length);
  return {
    kinds: kinds.names,
    relations: relations.names,
    nodes: {
      id: kept.map((n) => n.id),
      kind: kept.map((n) => kinds.index.get(n.type)!),
      title: kept.map((n) => graphSkeletonTitle(n.title)),
    },
    links,
    total,
    cut:
      parts.entities.length > maxNodes ||
      total > kept.length ||
      parts.relations.length > maxLinks,
  };
}

const isIndex = (v: unknown, below: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v < below;

/**
 * A `graph.skeleton` answer as a frame reads it: the data, or "unchanged"
 * with its version. An answer that is not one (a missing column, columns of
 * different lengths, an index out of its table) THROWS: the frame says the
 * read failed, never draws an empty or a wrong graph.
 */
export function parseGraphSkeleton(answer: unknown): GraphSkeletonRead {
  const read =
    answer && typeof answer === "object" && !Array.isArray(answer)
      ? (answer as Record<string, unknown>)
      : null;
  if (!read || typeof read.version !== "string" || read.version.length === 0) {
    throw new Error("The graph could not be read.");
  }
  if (read.unchanged === true) {
    return { unchanged: true, version: read.version };
  }
  const nodes =
    read.nodes && typeof read.nodes === "object"
      ? (read.nodes as Record<string, unknown>)
      : null;
  const kinds = read.kinds;
  const relations = read.relations;
  const links = read.links;
  if (
    !nodes ||
    !Array.isArray(kinds) ||
    !Array.isArray(relations) ||
    !Array.isArray(links) ||
    !Array.isArray(nodes.id) ||
    !Array.isArray(nodes.kind) ||
    !Array.isArray(nodes.title) ||
    nodes.id.length !== nodes.kind.length ||
    nodes.id.length !== nodes.title.length ||
    links.length % 3 !== 0 ||
    typeof read.total !== "number" ||
    typeof read.cut !== "boolean"
  ) {
    throw new Error("The graph could not be read.");
  }
  const n = nodes.id.length;
  for (let i = 0; i < n; i++) {
    if (
      typeof nodes.id[i] !== "string" ||
      typeof nodes.title[i] !== "string" ||
      !isIndex(nodes.kind[i], kinds.length)
    ) {
      throw new Error("The graph could not be read.");
    }
  }
  for (let i = 0; i < links.length; i += 3) {
    if (
      !isIndex(links[i], n) ||
      !isIndex(links[i + 1], n) ||
      !isIndex(links[i + 2], relations.length)
    ) {
      throw new Error("The graph could not be read.");
    }
  }
  return {
    kinds: kinds.map(String),
    relations: relations.map(String),
    nodes: {
      id: nodes.id as string[],
      kind: nodes.kind as number[],
      title: nodes.title as string[],
    },
    links: links as number[],
    total: read.total,
    cut: read.cut,
    version: read.version,
  };
}
