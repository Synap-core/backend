/**
 * Connections — THE one rule for how an entity's named ties are grouped,
 * labelled and ordered, shared by web (browser entity page) and phone (relay).
 *
 * Neither surface may fork a RULE (CLAUDE.md), so both map their graph read
 * into {@link ConnectionNeighbor} and call {@link groupConnections}; no mirror,
 * no convergence tripwire needed. Pure and dependency-free apart from the
 * vocabulary leaf — every human word comes from `../vocabulary`, never a local
 * label map.
 *
 * The rule (C-design §3, founder-accepted defaults):
 *   1. PROVENANCE is split out — the capture it was made from, the session it
 *      happened in, the proposal that governed it, its rooms. Those are "where
 *      did it come from", read as a quiet line / the Why pane, never a group.
 *   2. Render once: a neighbour the page already DRAWS is dropped — a key /
 *      subtitle fact (by entity id, or by name for a fact typed as text), and
 *      every provenance target (by id only — a DIFFERENT object that merely
 *      shares a provenance target's title is a real connection and stays).
 *   3. Data edges group by `(edgeType, direction)`. A symmetric (non-directional)
 *      type merges EVERY direction — incoming, outgoing and `structural` — into
 *      one `both` group: it reads the same from either end, so a direction can
 *      never split it.
 *   4. Label = def `displayName` outgoing, `inverseLabel` incoming, both
 *      sentence-cased (`sentenceCaseLabel`: "Works At" → "Works at", so stored
 *      Title Case never sits beside a humanized "Met at"); with no
 *      inverse label an incoming directional group keeps the forward label and
 *      is flagged `reversed` (the renderer draws the arrow mark) — a forward
 *      label read from the wrong end is never presented as if it were right.
 *      Unknown slugs humanize, never leak.
 *   5. Order: groups of people, then groups of organisations, then everything
 *      else; within a rank by count desc, then label alpha. Untyped edges last.
 */

import {
  humanizeToken,
  isMachineToken,
  normalizeObjectKind,
  resolveObjectNoun,
  resolvePrivateObjectLabel,
  sentenceCaseLabel,
} from "../vocabulary/index.js";

export * from "./wire.js";
export * from "./neighbourhood.js";
export * from "./dependency.js";
export * from "./edge-view.js";
export * from "./neighbour-state.js";
export * from "./graph-health.js";
import { isProvenanceRole } from "./neighbourhood.js";

export type ConnectionDirection = "outgoing" | "incoming" | "structural";

/**
 * The minimal neighbour shape both reads map to. Web: `graph.getObjectGraph`
 * neighbours map 1:1 (`kind/subtype/edgeType/direction/via`). Relay: the same
 * read (`useMadeFrom` already uses it).
 */
export interface ConnectionNeighbor {
  id: string;
  name: string;
  /** The graph kind of the far end (`entity`, `session`, `capture`, …). */
  kind: string;
  /** In-kind discriminator — for an entity, its profile slug (`person`, …). */
  subtype?: string | null;
  /** Relation slug / property slug / link type. */
  edgeType: string;
  direction: ConnectionDirection;
  /** Which substrate the edge came from (`relations`, `property`, `links`, `governed`, …). */
  via?: string | null;
  /** Caller override: force this edge into provenance. */
  isProvenance?: boolean;
  /** The far end's raw lifecycle status; `undefined` = not read. */
  status?: string | null;
  /** The far end's last change, ISO-8601; `undefined` = not read. */
  updatedAt?: string | null;
  /** The far end is on the edge but invisible to the reader (see `WireGraphNeighbor.hidden`). */
  hidden?: true;
}

/** One relation-type catalog row (`relations.listTypes` / `relationDefs.list`). */
export interface ConnectionRelationType {
  slug: string;
  displayName?: string | null;
  inverseLabel?: string | null;
  /** `false` = symmetric (both directions read the same). Unknown ⇒ directional. */
  isDirectional?: boolean | null;
}

export interface ConnectionItem {
  id: string;
  name: string;
  /** The OBJECT kind to route/identify by: an entity's profile slug, else the graph kind. */
  kind: string;
  /** The graph kind (routing table key). */
  graphKind: string;
  edgeType: string;
  direction: ConnectionDirection;
  via: string | null;
  /**
   * The far end is on the edge but the reader cannot see it: `name` is the
   * private placeholder (`resolvePrivateObjectLabel`), and the item has no
   * door. Never a provenance line's session or capture.
   */
  hidden?: true;
}

export interface ConnectionGroup {
  /** Stable key: `${edgeType}:${direction}` (`:both` for a merged symmetric type). */
  key: string;
  label: string;
  edgeType: string;
  direction: ConnectionDirection | "both";
  /** Incoming directional edge with no inverse label — draw a reversed mark. */
  reversed: boolean;
  items: ConnectionItem[];
  /** Count before the caller's cap. */
  total: number;
}

export interface ConnectionProvenance {
  /**
   * EVERY capture this was made from (incoming `produced` edges from a
   * capture), in input order, once per capture. An entity structured from two
   * memos names both: hosts lead with `[0]` and say "+N" for the rest (a door
   * to the full lineage) — never silently the first only. Empty when unknown.
   */
  madeFrom: ConnectionItem[];
  /** The session the work happened in. */
  inSession: ConnectionItem | null;
  /** Every provenance edge, in input order — the Why pane body. */
  all: ConnectionItem[];
}

export interface GroupConnectionsInput {
  neighbors: readonly ConnectionNeighbor[];
  relationTypes?: readonly ConnectionRelationType[];
  /**
   * What the card already draws as facts: entity ids, and/or name keys
   * ({@link drawnNameKey}) for facts that name a thing in text. Build it with
   * `keyFactEntityIds(model)`.
   */
  keyFactIds?: Iterable<string>;
  /** Max items per group (total still counts all). Omit for no cap. */
  cap?: number;
}

export interface GroupedConnections {
  provenance: ConnectionProvenance;
  groups: ConnectionGroup[];
  /** Data edges remaining after provenance + key facts are removed. */
  total: number;
}

/**
 * Substrates that describe WHERE an object came from, not what it is tied to:
 * governed, produced-in, body, channel, session — and `links` EXCEPT its
 * `produced` edge (the capture/session lineage). DECLARED once, as the
 * `provenance` flag of the edge-role table (`./neighbourhood.ts`), so the
 * provenance line and the node neighbourhood can never disagree.
 */
const PRODUCED_EDGE = "produced";
/**
 * `<anchor> --attaches--> view|document|cell_instance`: a screen put on the
 * object. Its own page lists it under Surfaces (`surfaces.forObject`), so the
 * object's Connected never lists it a second time (founder review e870b7f6:
 * a design's page listed twice). Seen from the screen (incoming), the object
 * it hangs on stays a connection.
 */
const SURFACE_ATTACH_EDGE = "attaches";
const CAPTURE_KIND = "capture";

export function isProvenanceEdge(n: ConnectionNeighbor): boolean {
  if (n.isProvenance) return true;
  return isProvenanceRole(n.via, n.edgeType);
}

/**
 * Party rank for ordering: people first, organisations second. A RANK, not a
 * label map — the words still come from the vocabulary. Keyed on the
 * normalized kind so aliases (`contact`, `companies`) land on their kind.
 */
export const CONNECTION_PARTY_RANK: Readonly<Record<string, number>> = {
  person: 0,
  contact: 0,
  company: 1,
  organization: 1,
  organisation: 1,
};
const OTHER_RANK = 2;

function partyRank(kind: string): number {
  return CONNECTION_PARTY_RANK[normalizeObjectKind(kind)] ?? OTHER_RANK;
}

/**
 * The key under which a NAME drawn on the page matches a neighbour's name:
 * `name:` + case-folded, whitespace-collapsed, trailing punctuation dropped
 * ("Probeworks SAS" ≡ "probeworks  sas."). The prefix keeps it disjoint from
 * entity ids in one `keyFactIds` set. Empty text ⇒ `null`.
 */
export function drawnNameKey(text: string | null | undefined): string | null {
  const norm = (text ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/(?<![\s.,;:!?…。])[\s.,;:!?…。]+$/u, "");
  return norm ? `name:${norm}` : null;
}

/**
 * The ONE name pass for a connection: what a reader may see, never an id. A
 * hidden far end is named by the private placeholder (an older pod sends its
 * id as its name); a name that is a machine token (`isMachineToken`: a uuid,
 * a build tag) gives way to the object's noun. An EMPTY name stays empty:
 * the host owns its empty copy.
 */
function readableName(n: ConnectionNeighbor, kind: string): string {
  if (n.hidden) return resolvePrivateObjectLabel(kind);
  return isMachineToken(n.name ?? "") ? resolveObjectNoun(kind) : n.name;
}

function toItem(n: ConnectionNeighbor): ConnectionItem {
  const subtype = n.subtype?.trim();
  const kind = n.kind === "entity" && subtype ? subtype : n.kind;
  return {
    id: n.id,
    name: readableName(n, kind),
    kind,
    graphKind: n.kind,
    edgeType: n.edgeType,
    direction: n.direction,
    via: n.via ?? null,
    ...(n.hidden ? { hidden: true as const } : {}),
  };
}

/**
 * Relation types the pod accepts WITHOUT a `relation_defs` row — the database's
 * `SYSTEM_RELATION_TYPES` and the api's `IMPACT_RELATION_TYPES` — so no
 * catalog read can ever supply their words. They still reach a node page (the
 * role table zones them), and without this an incoming `embedded_in` drew the
 * forward word plus a reversed-arrow mark. A def row, when one exists, wins.
 * Kept equal to those two lists by the api tripwire
 * `builtin-relation-labels.tripwire.test.ts`.
 */
export const BUILTIN_RELATION_TYPES: Readonly<
  Record<string, ConnectionRelationType>
> = {
  embedded_in: {
    slug: "embedded_in",
    displayName: "Embedded in",
    inverseLabel: "Embeds",
    isDirectional: true,
  },
  visualized_in: {
    slug: "visualized_in",
    displayName: "Shown in",
    inverseLabel: "Shows",
    isDirectional: true,
  },
  same_subject: {
    slug: "same_subject",
    displayName: "Same subject as",
    isDirectional: false,
  },
};

/** Label + reversed flag for a (type, direction) from THIS side. */
export function resolveConnectionLabel(
  edgeType: string,
  direction: ConnectionDirection | "both",
  catalogDef: ConnectionRelationType | undefined
): { label: string; reversed: boolean } {
  const def =
    catalogDef ??
    (Object.prototype.hasOwnProperty.call(BUILTIN_RELATION_TYPES, edgeType)
      ? BUILTIN_RELATION_TYPES[edgeType]
      : undefined);
  const forward =
    sentenceCaseLabel(def?.displayName ?? "") || humanizeToken(edgeType);
  if (direction !== "incoming") return { label: forward, reversed: false };
  const inverse = sentenceCaseLabel(def?.inverseLabel ?? "");
  if (inverse) return { label: inverse, reversed: false };
  // Symmetric type: the forward label is true from both ends.
  if (def && def.isDirectional === false) {
    return { label: forward, reversed: false };
  }
  return { label: forward, reversed: true };
}

export function groupConnections(
  input: GroupConnectionsInput
): GroupedConnections {
  const defs = new Map<string, ConnectionRelationType>();
  for (const d of input.relationTypes ?? []) defs.set(d.slug, d);
  const keyFacts = new Set(input.keyFactIds ?? []);

  const provenance: ConnectionProvenance = {
    madeFrom: [],
    inSession: null,
    all: [],
  };

  // A relation and the entity_id property that auto-created it name the SAME
  // tie — keep the relation, drop the property twin (render once).
  const relationPairs = new Set(
    input.neighbors
      .filter((n) => n.via === "relations")
      .map((n) => `${n.id}:${n.direction}`)
  );

  const buckets = new Map<
    string,
    {
      edgeType: string;
      direction: ConnectionDirection | "both";
      items: ConnectionItem[];
      seen: Set<string>;
    }
  >();

  // Pass 1 — provenance, so pass 2 can drop what the header line draws.
  for (const n of input.neighbors) {
    if (isProvenanceEdge(n)) {
      const item = toItem(n);
      provenance.all.push(item);
      // The provenance LINE names only what the reader can open: a hidden
      // capture or session stays in `all` (the Why pane), never "in Private
      // session" on the header.
      if (n.hidden) continue;
      if (
        n.edgeType === PRODUCED_EDGE &&
        n.direction === "incoming" &&
        n.kind === CAPTURE_KIND
      ) {
        if (!provenance.madeFrom.some((c) => c.id === item.id)) {
          provenance.madeFrom.push(item);
        }
      } else if (
        !provenance.inSession &&
        n.kind === "session" &&
        (n.via === "produced-in" || n.edgeType === PRODUCED_EDGE)
      ) {
        provenance.inSession = item;
      }
    }
  }
  const provenanceIds = new Set(provenance.all.map((p) => p.id));
  // Pass 2 — data edges.
  for (const n of input.neighbors) {
    if (isProvenanceEdge(n) || provenanceIds.has(n.id)) continue;
    if (n.edgeType === SURFACE_ATTACH_EDGE && n.direction === "outgoing") {
      continue;
    }
    if (keyFacts.has(n.id)) continue;
    const nameKey = n.kind === "entity" ? drawnNameKey(n.name) : null;
    if (nameKey && keyFacts.has(nameKey)) continue;
    if (n.via === "property" && relationPairs.has(`${n.id}:${n.direction}`)) {
      continue;
    }

    const edgeType = n.edgeType?.trim() ?? "";
    const def = defs.get(edgeType);
    const direction: ConnectionDirection | "both" =
      def && def.isDirectional === false ? "both" : n.direction;
    const key = `${edgeType}:${direction}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { edgeType, direction, items: [], seen: new Set() };
      buckets.set(key, bucket);
    }
    if (bucket.seen.has(n.id)) continue;
    bucket.seen.add(n.id);
    bucket.items.push(toItem(n));
  }

  const cap = input.cap;
  const ranked = [...buckets.entries()].map(([key, b]) => {
    const untyped = b.edgeType === "";
    const { label, reversed } = untyped
      ? { label: "Also linked", reversed: false }
      : resolveConnectionLabel(b.edgeType, b.direction, defs.get(b.edgeType));
    // A group ranks as people only if EVERY item is a person (max, not min):
    // one person among ten tasks must not float a "Relates to" group first.
    const rank = untyped
      ? OTHER_RANK + 1
      : Math.max(...b.items.map((i) => partyRank(i.kind)));
    const group: ConnectionGroup = {
      key,
      label,
      edgeType: b.edgeType,
      direction: b.direction,
      reversed,
      items: cap !== undefined ? b.items.slice(0, Math.max(0, cap)) : b.items,
      total: b.items.length,
    };
    return { group, rank };
  });

  ranked.sort(
    (a, b) =>
      a.rank - b.rank ||
      b.group.total - a.group.total ||
      a.group.label.localeCompare(b.group.label)
  );

  const groups = ranked.map((r) => r.group);
  return {
    provenance,
    groups,
    total: groups.reduce((sum, g) => sum + g.total, 0),
  };
}

// ── Suggestions for an EMPTY entity (C-design §3 "EMPTY (INVITE)") ──────────

/** A kind's entity_id property def (`valueType=entity_id` + `targetProfileId`). */
export interface KindReferenceProperty {
  slug: string;
  /** Profile slug the property points at (resolved from `targetProfileId`). */
  targetKind?: string | null;
  /** The relation def the property auto-creates (`relationDefId` → slug). */
  relationType?: string | null;
  /** Profile slug that owns the property; when set and ≠ kind, it is skipped. */
  ownerKind?: string | null;
}

export interface ConnectionSuggestionCatalog {
  referenceProperties?: readonly KindReferenceProperty[];
}

/** How peers of this kind are connected (aggregated by the caller). */
export interface PeerConnectionUsage {
  edgeType: string;
  targetKind: string;
  count: number;
}

export interface ConnectionSuggestion {
  /** "Company" — the target noun; the renderer adds the `+` mark. */
  label: string;
  targetKind: string;
  relationType: string | null;
  propertySlug: string | null;
  source: "property" | "peers";
}

export const MAX_CONNECTION_SUGGESTIONS = 3;

/**
 * 1–3 suggested link targets for an entity with no connections: the kind's own
 * reference properties first (the schema says so), then relation types its
 * peers actually use (by count). One suggestion per target kind. No input ⇒ [].
 */
export function suggestConnections(
  kind: string,
  catalog: ConnectionSuggestionCatalog,
  peerUsage: readonly PeerConnectionUsage[] = []
): ConnectionSuggestion[] {
  const out: ConnectionSuggestion[] = [];
  const seen = new Set<string>();
  const self = normalizeObjectKind(kind);

  for (const p of catalog.referenceProperties ?? []) {
    if (out.length >= MAX_CONNECTION_SUGGESTIONS) break;
    if (p.ownerKind && normalizeObjectKind(p.ownerKind) !== self) continue;
    const target = p.targetKind?.trim();
    if (!target) continue;
    const key = normalizeObjectKind(target);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      label: resolveObjectNoun(target),
      targetKind: target,
      relationType: p.relationType ?? null,
      propertySlug: p.slug,
      source: "property",
    });
  }

  const peers = [...peerUsage]
    .filter((u) => u.count > 0 && u.targetKind?.trim())
    .sort(
      (a, b) =>
        b.count - a.count ||
        a.targetKind.localeCompare(b.targetKind) ||
        a.edgeType.localeCompare(b.edgeType)
    );
  for (const u of peers) {
    if (out.length >= MAX_CONNECTION_SUGGESTIONS) break;
    const key = normalizeObjectKind(u.targetKind);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      label: resolveObjectNoun(u.targetKind),
      targetKind: u.targetKind,
      relationType: u.edgeType || null,
      propertySlug: null,
      source: "peers",
    });
  }
  return out;
}
