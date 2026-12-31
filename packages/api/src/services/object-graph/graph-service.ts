/**
 * Object-Graph Service — "graph by default" for ANY object kind.
 *
 * The read-side dual of Synap's homoiconic substrate: if everything is ONE
 * typed-JSON graph (entities + config/runtime nodes joined by `relations` and
 * `links`), then every READ should return the object PLUS its local neighbourhood
 * — what it is connected to, typed. One uniform envelope for entity / view /
 * channel / session / playbook / tool / skill / automation / project / document,
 * so a new object kind is a graph citizen for free (no new endpoint).
 *
 * This service owns the CONFIG/RUNTIME half (the `links` graph) + the per-kind
 * NAME/SUBTYPE hydrator — the piece that was missing (`getLinksFor` returned raw
 * edges, `getConnections` hydrated only entities). The ENTITY-DATA half
 * (relations + property + channel) stays in `relations.getConnections` and is
 * merged in at the route layer (which holds the tRPC ctx). Dependency-light like
 * `links-service`: userId-scoped, no governance/event side effects.
 *
 * See team/platform/playbooks-capability-substrate.mdx (the `links` mirror of
 * `relations`) + the homoiconic substrate white-paper.
 */

import {
  getDb,
  inArray,
  and,
  or,
  eq,
  isNull,
  ilike,
  entities,
  projects,
  views,
  channels,
  channelMembers,
  ChannelMemberKind,
  focusSessions,
  playbooks,
  tools,
  skills,
  capabilities,
  automations,
  documents,
  intelligenceCommands,
  agents,
  vaultGrants,
  proposals,
  desc,
  isNotNull,
  GRANTABLE_TYPES,
  type GrantableType,
  loadFacetSlugsBatch,
  type FacetVisibilityScope,
  workspaces,
  ProfileRepository,
  projectTracks,
  automationRuns,
  drizzleSql,
  personalRequestVisibleWhere,
} from "@synap/database";
import { readEvents } from "@synap/database/read-events";
import { DAY_MS } from "@synap-core/types/time";
import { ownAdjunctFilter, authoredByUser } from "../agent-identity-service.js";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { LinkEndpointType } from "@synap/playbooks";
import { getLinksFor } from "../links/links-service.js";
import { sessionKindWhere } from "../focus-sessions/session-kind.js";
import {
  userVisibleWhere,
  workspaceLensWhere,
  ownerPrivateVisibleWhere,
} from "../../utils/user-visible-where.js";
import { accessScopeWhere } from "../../utils/project-scope.js";
import {
  sessionDocumentReadableWhere,
  sessionReadableWhere,
} from "../../access/session-visibility.js";
import { grantReadPredicate } from "../../access/grant-read.js";
import { ownPersonalRequestsWhere } from "../../routers/proposals/scope-conditions.js";
import { channelVisibilityWhere } from "../../utils/channel-visibility.js";
import { resolveFacetVisibilityScope } from "../../utils/workspace-membership.js";
import type { EntityConnection } from "./entity-connections.js";
import {
  buildRequestFromProposal,
  isLikelyUUID,
  type Proposal,
} from "@synap-core/types/proposals";
import {
  proposalDisplaySummary,
  proposalPayloadTargetName,
  proposalTitleReview,
} from "../../routers/proposals/display.js";
import { redactUnreadableSessionTargets } from "../proposals/session-content-redaction.js";
import { resolveSessionTitle } from "@synap-core/types/focus-sessions";
import {
  isMachineToken,
  resolveObjectNoun,
  resolvePrivateObjectLabel,
} from "@synap-core/types/vocabulary";

/**
 * Kinds the graph envelope can focus on. Superset of `LinkEndpointType` so
 * entity-data kinds (view, document) are addressable too — they hydrate via the
 * KIND_TABLE registry. ONE source of truth, shared by the REST route, the tRPC
 * procedure, and the MCP tool so the addressable surface can't drift.
 */
export const GRAPH_KINDS = [
  "entity",
  "project",
  "view",
  "channel",
  "session",
  "playbook",
  "tool",
  "skill",
  "capability",
  "agent",
  "automation",
  "document",
  "command",
  "source",
  "participant",
  "workspace",
  // A METHOD running inside a project (`project_tracks`, 0272) — also a links
  // endpoint. Neighbours: its project, its sessions (`focus_sessions.track_id`),
  // its playbook (`playbook_id`) — read-time FK folds, `via: "structure"`.
  "track",
  // A governed change (`proposals`). Focusable since the node page: what it
  // governed (`via: "governed"`, outgoing) and the session it was filed in.
  "proposal",
  // An AUTOMATION run (`automation_runs`) — the one run ledger that is not
  // already another graph kind (a playbook run IS a session, a capture run IS a
  // capture). `subtype` is its flow type, the second half of a run's address.
  "run",
] as const;

export type GraphKind = (typeof GRAPH_KINDS)[number];

/**
 * Entity-backed kinds carry the relations/property/channel DATA graph on top of
 * their links graph — the caller folds in `getConnections` for these (it needs
 * the tRPC ctx, so it can't be fetched inside the dependency-light service).
 */
export const ENTITY_BACKED: ReadonlySet<string> = new Set([
  "entity",
  "project",
]);

/** A node in the pod graph — uniform across every object kind. */
export interface GraphNode {
  /** The object's table/kind (the link-endpoint type). */
  kind: string;
  /** The object's id (uuid or kind short-id). */
  id: string;
  /** Human-facing name — the handle you navigate by (id stays canonical). */
  name: string;
  /** In-kind discriminator: entity→profileSlug, view→viewType, tool/skill→kind… */
  subtype: string | null;
  /**
   * Same discriminator, pluralized: entity→[kind slug, ...facet slugs] (Kind+
   * Facets — an entity can carry multiple role-profiles), other kinds→[subtype]
   * or []. `subtype` is kept for compat; new consumers should prefer this.
   */
  subtypes: string[];
  workspaceId: string | null;
  /**
   * The object's RAW lifecycle status, as its own table stores it — session /
   * track / project / proposal / run `status`, an entity's `status` PROPERTY.
   * `null` = this kind (or this row) has no status; absent = not hydrated by
   * this read. Never mapped here: every surface maps it through the ONE state
   * derivation (`neighbourUnitState` → `resolveUnitState`).
   */
  status?: string | null;
  /** Last change to the row, ISO-8601 (a run: completed, else started). */
  updatedAt?: string | null;
}

/** A neighbour = a node + the edge that connects it to the focused object. */
export interface GraphNeighbor extends GraphNode {
  /** linkType (config edge) or relationType (data edge). */
  edgeType: string;
  /** The far end is on the edge but not visible to the reader (no name, no state). */
  hidden?: true;
  direction: "outgoing" | "incoming" | "structural";
  /** Which substrate the edge came from — glass-box provenance. */
  via:
    | "links"
    | "relations"
    | "property"
    | "channel"
    | "session"
    // vault_grants (capability grants) — NOT mirrored into `links`, folded in
    // read-time for capability/tool/skill/command↔agent bindings.
    | "grant"
    // automations.agent_user_id — an agent → the automations it authored.
    | "automation"
    // ── The TEMPORAL half (why-spine) ────────────────────────────────────────
    // Neither of these is a stored EDGE: both are derived at read time from the
    // append-only `events` spine, which is the only substrate that knows WHEN.
    // The file's own header used to admit this gap ("the runs/governs dimension
    // has no stored link").
    //
    // `governed`   — the PROPOSAL that authorized a change to this object,
    //                reached via `events.proposal_id` on an event whose subject
    //                IS this object.
    // `produced-in`— the SESSION the change happened in, reached via
    //                `events.session_id` (0241) or the proposal's own
    //                `session_id`. A session is the only handle on the spine
    //                carrying an INTENT (`focus_sessions.goal` is NOT NULL), so
    //                this is the edge that answers "why does this look like this".
    | "governed"
    | "produced-in"
    // `entities.documentId` — an entity's body document. A plain FK column,
    // never mirrored into `links` or `relations`, so a `document` focus had no
    // way to see the entity(ies) that use it as their body (get_graph on a
    // document returned empty neighbours even when entities pointed at it).
    // Folded in read-time by `getDocumentBodyNeighbors`, direction "incoming"
    // (the document is the target of the FK).
    | "body"
    // Plain FK columns read as edges by `getStructureNeighbors`, never mirrored
    // into `links`: `focus_sessions.track_id`, `project_tracks.project_id` /
    // `playbook_id`, `automation_runs.automation_id` / `subject_entity_id`.
    // Their `edgeType` reuses the `links` vocabulary (`member_of`,
    // `instantiated_from`, `about`) so the node-neighbourhood role table
    // classifies them like the stored edge they stand in for.
    | "structure";
  /**
   * Set only on an entity's materialization RECEIPT — the proposal named by
   * `entities.sourceProposalId`: where the write came from.
   */
  receipt?: {
    sessionId: string | null;
    sourceMessageId: string | null;
    agentUserId: string | null;
  };
}

/** "Fetch X, get X + everything it's linked to, typed." */
export interface GraphEnvelope {
  object: GraphNode;
  neighbors: GraphNeighbor[];
  counts: {
    total: number;
    byKind: Record<string, number>;
    byVia: Record<string, number>;
  };
  /**
   * Whether the focal object was actually resolved. `false` = the id hydrated to
   * NOTHING and has no visible neighbours (a genuinely-unknown / invisible id) —
   * `object` is then a not-found placeholder, NOT a real node. `true` = either
   * hydrated, or a stub node corroborated by ≥1 visible edge. Callers surface a
   * "not found" instead of rendering the placeholder as a real entity.
   */
  found: boolean;
}

// ── Per-kind hydrator registry ───────────────────────────────────────────────
// The extensible heart: (kind, ids[]) → batch fetch name+subtype. One entry per
// table-backed kind; a new kind = one row here, and it's a graph citizen
// everywhere. The fall-through (raw-id node) is reserved for endpoint kinds that
// are NOT a single table: `participant` (a user/agent identity — its fromId is a
// userId/agentUserId, pod-global, scoped differently) and `source` (reserved in
// LinkEndpointType, no table/writer yet). Those still SHOW the edge, never drop
// it. Everything table-backed — including `command` (intelligence_commands) — is
// fully hydrated below.

interface KindSpec {
  table: any;
  name: string; // column name for the display name
  subtype?: string; // column name for the in-kind discriminator
  /** A constant discriminator instead of a column (a run's flow type). */
  subtypeValue?: string;
  deletedAt?: string;
  /**
   * The display name is NOT a column: `proposal` is named by its display
   * sentence (`proposalNeighborNames`, which redacts session targets), `run` by
   * its automation. `resolveByName` skips these kinds — there is no name column
   * to match.
   */
  namedBy?: "proposal" | "run";
  /**
   * The display name is DERIVED from the row the floor already admitted, not
   * one column. `session`: its short `title`, else the goal's first line
   * (`resolveSessionTitle`, the one session-title door) — never the whole goal
   * paragraph. `name` stays the column name-addressing matches on.
   */
  nameOf?: (row: Record<string, unknown>) => string;
  /**
   * Where the row's lifecycle status lives: a column name, or `"property"` =
   * the entity's `status` property (`properties.status`, a string only).
   * Absent = the kind has no status (a capture, a document, a playbook…).
   */
  status?: string;
  /** Column(s) for `updatedAt`, first non-null wins. */
  updatedAt?: readonly string[];
}

/**
 * `project` is a `projects` table row — a first-class table, NOT an entity.
 */
const KIND_TABLE: Record<string, KindSpec> = {
  entity: {
    table: entities,
    name: "title",
    subtype: "type",
    deletedAt: "deletedAt",
    status: "property",
    updatedAt: ["updatedAt"],
  },
  project: {
    table: projects,
    name: "name",
    subtype: "status",
    status: "status",
    updatedAt: ["updatedAt"],
  },
  view: { table: views, name: "name", subtype: "type" },
  channel: { table: channels, name: "title", subtype: "channelType" },
  session: {
    table: focusSessions,
    name: "goal",
    nameOf: (row) =>
      resolveSessionTitle({
        title: row.title as string | null,
        goal: row.goal as string | null,
      }),
    status: "status",
    updatedAt: ["updatedAt"],
  },
  playbook: { table: playbooks, name: "name" },
  tool: { table: tools, name: "name", subtype: "kind" },
  skill: { table: skills, name: "name", subtype: "kind" },
  capability: { table: capabilities, name: "name" },
  // The `agents` REGISTRY row (id = agents.id). Pod-global reference data — no
  // `workspaceId` column, so hydrateNodes scopes it via the agent floor below
  // (system-owned OR owned by the caller), NOT workspaceLensWhere.
  agent: { table: agents, name: "name" },
  command: { table: intelligenceCommands, name: "title" },
  automation: { table: automations, name: "name", subtype: "triggerType" },
  document: {
    table: documents,
    name: "title",
    subtype: "type",
    deletedAt: "deletedAt",
    updatedAt: ["updatedAt"],
  },
  workspace: { table: workspaces, name: "name" },
  track: {
    table: projectTracks,
    name: "name",
    subtype: "status",
    status: "status",
    updatedAt: ["updatedAt"],
  },
  proposal: {
    table: proposals,
    name: "proposalType",
    subtype: "status",
    namedBy: "proposal",
    status: "status",
    updatedAt: ["updatedAt"],
  },
  run: {
    table: automationRuns,
    name: "status",
    subtypeValue: "automation",
    namedBy: "run",
    status: "status",
    updatedAt: ["completedAt", "startedAt"],
  },
};

/**
 * The per-kind READ FLOOR for node hydration — the ONE place that decides which
 * rows of a `KIND_TABLE` table this caller may see the NAME of.
 *
 * Extracted from `hydrateNodes` because the default is UNSAFE for a whole class
 * of tables and the exceptions must be readable rather than buried in a nested
 * ternary. The trap it exists to close:
 *
 *   `workspaceLensWhere` floors on `userVisibleWhere`, whose `isNull(workspaceId)`
 *   branch is OWNER-BLIND (no `user_id` term). On an `ownerPrivate` table — one
 *   where a NULL workspace means "personal to the owner" — that admits EVERY
 *   user's private rows to EVERY pod user. `user-visible-where.ts` warns about
 *   exactly this, and names focus_sessions / entities / documents.
 *
 * So the rule is: **check `nullWorkspaceMeans` in `access/registry.ts` before
 * adding a kind here.** `podGlobalConfig` may use the plain lens; `ownerPrivate`
 * MUST NOT. Note that some ownerPrivate tables (`projects`, `views`,
 * `focus_sessions`) have NO registered rule at all — unclassified is not the same
 * as safe; their own routers hand-inline the owner-gate, which is the tell.
 * Enforced by `__tripwires__/hydration-floor-owner-private.test.ts`.
 *
 * Every branch must ALSO honour the workspace lens. The owner-aware helpers
 * (`ownerPrivateVisibleWhere`, `channelVisibilityWhere`) carry no workspace
 * dimension, so the lens is re-ANDed via `lensNarrowing` — an AND can only
 * narrow, so it cannot reopen the owner hole.
 */

/**
 * The workspace-lens narrowing as a standalone conjunct, matching
 * `workspaceLensWhere`'s three lens states: `undefined` → no narrowing,
 * `null` → globals only, `"<id>"` → that workspace only. Returned as
 * `undefined` for the no-narrowing case so Drizzle's `and()` drops it.
 */
function lensNarrowing(column: AnyPgColumn, lens: string | null | undefined) {
  if (lens === undefined) return undefined;
  if (lens === null) return isNull(column);
  return eq(column, lens);
}

export function hydrationScopeWhere(
  kind: string,
  t: any,
  userId: string,
  workspaceId?: string | null
) {
  switch (kind) {
    // `workspace` has no `workspaceId` column — the row IS the workspace, so its
    // own `id` is the scope dimension (userVisibleWhere accepts any column).
    case "workspace":
      return and(
        isNull((t as typeof workspaces).archivedAt),
        workspaceLensWhere(t.id, userId, workspaceId)
      );
    // Agents have no `workspaceId` — a pod-global registry. SYSTEM-owned (shared
    // built-ins) OR owned by this caller (private local adjuncts stay owner-only).
    case "agent":
      return or(
        eq((t as typeof agents).ownerType, "system"),
        ownAdjunctFilter(userId)
      );
    // ownerPrivate + part of the entity-facet substrate → the canonical entity
    // READ scope (owner-gated NULL + membership + exposure + role-lens).
    case "entity":
      return accessScopeWhere({
        workspaceIdColumn: entities.workspaceId,
        entityIdColumn: entities.id,
        ownerColumn: entities.userId,
        userId,
        workspaceLens: workspaceId,
        facetLens: true,
      });
    // ownerPrivate, NOT facet-substrate → the minimal owner-gate.
    // `documents` is the sharp one: its create door DELIBERATELY lands pod-wide
    // when no workspace signal is present (routers/documents.ts:124-127), so a
    // NULL workspace is the DEFAULT here, not a rare edge case.
    // A deleted document is no node: as every read of it.
    case "document":
      return and(
        isNull((t as typeof documents).deletedAt),
        ownerPrivateVisibleWhere(
          (t as typeof documents).workspaceId,
          (t as typeof documents).userId,
          userId
        ),
        // A session's document is titled with the session (D1): owner-only,
        // for the same reason as the `session` case below.
        sessionDocumentReadableWhere((t as typeof documents).id, { userId }),
        lensNarrowing((t as typeof documents).workspaceId, workspaceId)
      );
    // A session's goal is its node label, and a session is CONTENT (decision
    // D1): the ONE session read rule. Owner-only here — the graph is reached by
    // agent doors (MCP `get_graph`) and hydration carries no door, so no roster
    // branch: a roster member's graph under-reads a shared session, never leaks.
    case "session":
      return and(
        sessionReadableWhere({ userId }),
        lensNarrowing((t as typeof focusSessions).workspaceId, workspaceId)
      );
    // `projects` and `views` were ownerPrivate BY BEHAVIOUR long before they were
    // declared: their own routers hand-inlined the owner-gate, which is what
    // proved the semantics. Both now carry a `VisibilityRule` in
    // `access/registry.ts`. Both have a nullable `workspace_id` and a NOT NULL
    // `user_id`, so the plain lens would expose every user's personal
    // projects/views by name.
    case "project":
      return and(
        ownerPrivateVisibleWhere(
          (t as typeof projects).workspaceId,
          (t as typeof projects).userId,
          userId
        ),
        lensNarrowing((t as typeof projects).workspaceId, workspaceId)
      );
    case "view":
      return and(
        ownerPrivateVisibleWhere(
          (t as typeof views).workspaceId,
          (t as typeof views).userId,
          userId
        ),
        lensNarrowing((t as typeof views).workspaceId, workspaceId)
      );
    // Channels are ownerPrivate but NOT uniformly owner-gated: a NULL-workspace
    // PERSONAL channel is owner-private, while a shared-TYPE NULL channel is
    // legitimately pod-wide. `ownerPrivateVisibleWhere` would over-restrict and
    // hide shared channels. Use the canonical predicate the channels router and
    // the registry's own VisibilityRule both use.
    case "channel":
      return and(
        channelVisibilityWhere(userId),
        lensNarrowing((t as typeof channels).workspaceId, workspaceId)
      );
    // A TRACK is exactly as visible as its PARENT PROJECT (the registry rule for
    // `projectTracks`): it has no workspace of its own. So the floor is the
    // `project` case above, applied through the FK — a track hydrates iff its
    // project would. Owner-aware for the same reason (a personal project's
    // tracks are personal). AND the calling key's grant on goals: the graph's
    // door asks for other subjects, never for this one.
    case "track":
      return and(
        drizzleSql`${projectTracks.projectId} IN (SELECT ${projects.id} FROM ${projects} WHERE ${and(
          ownerPrivateVisibleWhere(
            projects.workspaceId,
            projects.userId,
            userId
          ),
          lensNarrowing(projects.workspaceId, workspaceId)
        )})`,
        grantReadPredicate(projectTracks)
      );
    // The temporal fold's proposal floor (lens OR authored by this user) — a
    // proposal registered `podGlobalConfig` (no human-owner column yet).
    case "proposal":
      return and(
        or(
          userVisibleWhere((t as typeof proposals).workspaceId, userId),
          authoredByUser(userId)
        ),
        ownPersonalRequestsWhere(userId),
        lensNarrowing((t as typeof proposals).workspaceId, workspaceId)
      );
    // `automation_runs` is podGlobalConfig — the default lens IS the runs
    // feed's own floor (`services/runs` `userVisibleWhere`).
    default:
      return workspaceLensWhere(t.workspaceId, userId, workspaceId);
  }
}

/**
 * PROVENANCE IS NOT A PLACE (finding 80cc8e12; founder, 23 Nov 2026). The
 * session an object was MADE in (a stored `produced` link from it, or the
 * `produced_in` row the temporal, receipt and structure folds derive) is a fact
 * about the object, not a row of the space being looked through. A workspace
 * lens is a filter, not an access rule, so it must not turn the reader's own
 * session into a hidden neighbour: a pod-wide entity made in a session of space
 * A, read under the lens of space B, names that session.
 *
 * Only the LENS is dropped. The session read floor (`sessionReadableWhere`,
 * decision D1, in `hydrationScopeWhere`) still applies, so a session the reader
 * cannot read stays hidden and unnamed. Every other neighbour, a session reached
 * by any other edge included, keeps the lens.
 */
const PROVENANCE_EDGE_TYPES: ReadonlySet<string> = new Set([
  "produced",
  "produced_in",
]);

export interface NeighbourRef {
  kind: string;
  id: string;
  edgeType: string;
  direction: "outgoing" | "incoming";
}

export function isProvenanceSessionRef(ref: Omit<NeighbourRef, "id">): boolean {
  return (
    ref.kind === "session" &&
    ref.direction === "incoming" &&
    PROVENANCE_EDGE_TYPES.has(ref.edgeType)
  );
}

/**
 * Hydrate neighbour refs, each under ITS lens: a provenance session under none
 * (its read floor still applies), everything else under the caller's. Two maps,
 * never merged, so a session that is ALSO a neighbour by another edge does not
 * carry the unlensed read into that other row.
 */
async function hydrateNeighbourRefs(
  userId: string,
  refs: readonly NeighbourRef[],
  facetVisibilityScope: FacetVisibilityScope,
  workspaceId?: string | null
): Promise<(ref: NeighbourRef) => GraphNode | undefined> {
  const provenance = refs.filter(isProvenanceSessionRef);
  const lensed = refs.filter((r) => !isProvenanceSessionRef(r));
  const [lensedNodes, provenanceNodes] = await Promise.all([
    hydrateNodes(userId, lensed, facetVisibilityScope, workspaceId),
    hydrateNodes(userId, provenance, facetVisibilityScope, undefined),
  ]);
  return (ref) =>
    (isProvenanceSessionRef(ref) ? provenanceNodes : lensedNodes).get(
      `${ref.kind}:${ref.id}`
    );
}

/**
 * The display name of a node with nothing to read a name from (a stub kind with
 * no table): a readable handle stays, a machine id becomes the kind's noun. The
 * same words the shared connections model uses (`isMachineToken` →
 * `resolveObjectNoun`), so no reader is ever shown a raw id as a name.
 */
function stubNodeName(kind: string, handle: string): string {
  return isMachineToken(handle) ? resolveObjectNoun(kind) : handle;
}

/**
 * Batch-hydrate a set of (kind, id) refs into named nodes — ONE query per kind,
 * never N+1. Unknown/stub kinds resolve to a node named by `stubNodeName` so
 * the neighbour is still listed.
 */
/**
 * The graph kind a hydrated row is emitted as. A `documents` row that is a
 * staged intake source (`metadata.intakeSource`) is a CAPTURE, addressed by the
 * same documentId, so every surface routes it to its capture page rather than
 * the prose-document one. Every other document stays `document`. The one place
 * the graph decides this.
 */
export function graphKindOfRow(
  kind: string,
  row: Record<string, unknown>
): string {
  if (kind !== "document") return kind;
  const intakeSource = (row.metadata as { intakeSource?: unknown } | null)
    ?.intakeSource;
  return intakeSource != null && typeof intakeSource === "object"
    ? "capture"
    : "document";
}

export async function hydrateNodes(
  userId: string,
  refs: { kind: string; id: string }[],
  facetVisibilityScope: FacetVisibilityScope,
  workspaceId?: string | null
): Promise<Map<string, GraphNode>> {
  const out = new Map<string, GraphNode>();
  if (refs.length === 0) return out;

  // Group ids by kind for one batched query per table.
  const idsByKind = new Map<string, Set<string>>();
  for (const r of refs) {
    let set = idsByKind.get(r.kind);
    if (!set) idsByKind.set(r.kind, (set = new Set()));
    set.add(r.id);
  }

  const db = await getDb();
  await Promise.all(
    [...idsByKind].map(async ([kind, idSet]) => {
      const ids = [...idSet];
      const spec = KIND_TABLE[kind];
      if (!spec) {
        // Stub kind — no table. Show the edge with a raw-id handle.
        for (const id of ids) {
          out.set(`${kind}:${id}`, {
            kind,
            id,
            name: stubNodeName(kind, id),
            subtype: null,
            subtypes: [],
            workspaceId: null,
            status: null,
            updatedAt: null,
          });
        }
        return;
      }
      const t = spec.table;
      // SCOPE the hydration — an edge can be visible while its far endpoint lives
      // in a workspace the user can't see; without this AND, the neighbour's NAME
      // would leak. Per-kind floors live in `hydrationScopeWhere` above; read its
      // header before adding a kind (the default is unsafe for ownerPrivate).
      const rows = await db
        .select()
        .from(t)
        .where(
          and(
            inArray(t.id, ids),
            spec.deletedAt ? isNull(t[spec.deletedAt]) : undefined,
            hydrationScopeWhere(kind, t, userId, workspaceId)
          )
        );

      // Entity kind carries facets on top of its base subtype (kind slug) —
      // batch-load live facet slugs for every entity in this group.
      const facetSlugsByEntity =
        kind === "entity"
          ? await loadFacetSlugs(db, ids, facetVisibilityScope)
          : null;

      const names = await namesFor(
        spec,
        rows as Record<string, unknown>[],
        userId
      );
      for (const row of rows as Record<string, unknown>[]) {
        const id = row.id as string;
        const subtype =
          spec.subtypeValue ??
          (spec.subtype
            ? ((row[spec.subtype] as string | null) ?? null)
            : null);
        const subtypes = subtype ? [subtype] : [];
        if (facetSlugsByEntity)
          subtypes.push(...(facetSlugsByEntity.get(id) ?? []));
        out.set(`${kind}:${id}`, {
          kind: graphKindOfRow(kind, row),
          id,
          name:
            names?.get(id) ??
            spec.nameOf?.(row) ??
            (row[spec.name] as string | null) ??
            "(untitled)",
          subtype,
          subtypes,
          workspaceId: (row.workspaceId as string | null) ?? null,
          ...nodeStateOfRow(spec, row),
        });
      }
    })
  );
  return out;
}

/**
 * The row's raw lifecycle status + last change, per {@link KindSpec}. Read off
 * the row the floor already admitted — never a second, unfloored read.
 */
export function nodeStateOfRow(
  spec: Pick<KindSpec, "status" | "updatedAt">,
  row: Record<string, unknown>
): { status: string | null; updatedAt: string | null } {
  let status: string | null = null;
  if (spec.status === "property") {
    const raw = (row.properties as Record<string, unknown> | null | undefined)
      ?.status;
    status = typeof raw === "string" && raw.trim() ? raw.trim() : null;
  } else if (spec.status) {
    const raw = row[spec.status];
    status = typeof raw === "string" && raw ? raw : null;
  }
  let updatedAt: string | null = null;
  for (const col of spec.updatedAt ?? []) {
    const v = row[col];
    if (v instanceof Date && !Number.isNaN(v.getTime())) {
      updatedAt = v.toISOString();
      break;
    }
    if (typeof v === "string" && v) {
      updatedAt = v;
      break;
    }
  }
  return { status, updatedAt };
}

/**
 * Display names for kinds whose name is not a column (`KindSpec.namedBy`).
 * `null` = the kind is named by its column.
 */
async function namesFor(
  spec: KindSpec,
  rows: Record<string, unknown>[],
  userId: string
): Promise<Map<string, string> | null> {
  if (!spec.namedBy || rows.length === 0) return null;
  if (spec.namedBy === "proposal") {
    // The proposal's own row sentence, through the redacting name door.
    return proposalNeighborNames(
      rows as unknown as NameableProposalRow[],
      userId
    );
  }
  // run → its automation's name. The run already passed its floor; the
  // automation is podGlobalConfig and the runs feed names it the same way.
  const automationIds = [
    ...new Set(rows.map((r) => r.automationId as string).filter(Boolean)),
  ];
  const db = await getDb();
  const autos = automationIds.length
    ? await db
        .select({ id: automations.id, name: automations.name })
        .from(automations)
        .where(inArray(automations.id, automationIds))
    : [];
  const byId = new Map(autos.map((a) => [a.id, a.name]));
  const out = new Map<string, string>();
  for (const r of rows) {
    const name = byId.get(r.automationId as string);
    if (name) out.set(r.id as string, name);
  }
  return out;
}

/**
 * Batch-load live facet (role-profile) slugs for a set of entity ids —
 * delegates to the canonical loadFacetSlugsBatch join in @synap/database.
 */
async function loadFacetSlugs(
  db: Awaited<ReturnType<typeof getDb>>,
  entityIds: string[],
  facetVisibilityScope: FacetVisibilityScope
): Promise<Map<string, string[]>> {
  return loadFacetSlugsBatch(db, entityIds, facetVisibilityScope);
}

/**
 * The CONFIG/RUNTIME neighbours of any object — `getLinksFor` edges hydrated to
 * typed nodes. The other endpoint of each edge (the side that isn't the focused
 * object) becomes a neighbour, tagged with its linkType + direction.
 */
export async function getLinkNeighbors(
  userId: string,
  kind: LinkEndpointType,
  id: string,
  facetVisibilityScope: FacetVisibilityScope,
  workspaceId?: string | null
): Promise<GraphNeighbor[]> {
  const edges = await getLinksFor(userId, kind, id, workspaceId);
  if (edges.length === 0) return [];

  // The "other" endpoint of each edge + the direction relative to the focus.
  const refs = edges.map((e) => {
    const outgoing = e.fromType === kind && e.fromId === id;
    return {
      kind: outgoing ? e.toType : e.fromType,
      id: outgoing ? e.toId : e.fromId,
      edgeType: e.linkType,
      direction: outgoing ? ("outgoing" as const) : ("incoming" as const),
    };
  });

  const otherRefs = refs.filter((r) => r.kind !== "document");
  const documentRefs = refs.filter((r) => r.kind === "document");
  const [nodeOf, documentNodes] = await Promise.all([
    // A provenance session (`produced`) hydrates without the lens, see
    // `isProvenanceSessionRef`; every other far end keeps it.
    hydrateNeighbourRefs(userId, otherRefs, facetVisibilityScope, workspaceId),
    // A raw capture usually lives pod-personal (NULL workspace), so the lens
    // would hide it from the entity it made. The edge was already lens-filtered
    // by `getLinksFor`; the document keeps its OWNER floor.
    hydrateNodes(
      userId,
      documentRefs.map((r) => ({ kind: r.kind, id: r.id })),
      facetVisibilityScope,
      undefined
    ),
  ]);
  return refs.flatMap((r) => {
    const node =
      r.kind === "document"
        ? documentNodes.get(`${r.kind}:${r.id}`)
        : nodeOf(r);
    // A document is owner-private: one the caller cannot see is another
    // person's raw capture — dropped, never surfaced as a bare id.
    if (!node && r.kind === "document") return [];
    // A table-backed far end that did not hydrate is on the edge but not
    // visible to this reader (a blocker in another space): flag it so the
    // shared model names it "Hidden blocker" and withholds its state.
    const hidden = !node && KIND_TABLE[tableKindOf(r.kind)] !== undefined;
    return {
      ...(hidden ? { hidden: true as const } : {}),
      // The hydrated kind: an intake-source document is emitted as `capture`.
      kind: node?.kind ?? r.kind,
      id: r.id,
      // A hidden far end is named by the private placeholder, never by its
      // id: every reader (browser, relay, an agent's get_graph) shows `name`.
      name:
        node?.name ??
        (hidden
          ? resolvePrivateObjectLabel(r.kind)
          : resolveObjectNoun(r.kind)),
      subtype: node?.subtype ?? null,
      subtypes: node?.subtypes ?? [],
      workspaceId: node?.workspaceId ?? null,
      ...(node ? { status: node.status, updatedAt: node.updatedAt } : {}),
      edgeType: r.edgeType,
      direction: r.direction,
      via: "links" as const,
    };
  });
}

/**
 * Map the ENTITY-DATA graph (`relations.getConnections` Connection rows) into the
 * uniform neighbour shape, so the route layer can fold it into the envelope. Pure
 * — the caller already fetched the connections (it holds the tRPC ctx). The
 * `source` discriminator becomes our `via`:
 *   graph            → relations
 *   property         → property
 *   thread           → channel  (channel_context_items: messages that touched entity)
 *   context_channel  → channel  (channels.contextObjectId: channel opened ON entity)
 *   focus_session    → session  (focus_sessions.subjectEntityId: session about entity)
 */
export function connectionsToNeighbors(
  connections: EntityConnection[]
): GraphNeighbor[] {
  // A dependency read as a relation (`storedAs: "link"`) is the same `links`
  // `blocked_by` row the envelope's links half already carries — folding it
  // in again would draw one dependency twice under two edge types.
  return connections
    .filter((c) => c.storedAs !== "link")
    .map((c) => {
      const isEntity = c.source === "graph" || c.source === "property";
      const isSession = c.source === "focus_session";
      const id = isSession
        ? (c.focusSessionId ?? c.entityId)
        : isEntity
          ? c.entityId
          : (c.channelId ?? c.entityId);

      return {
        kind: isEntity ? "entity" : isSession ? "session" : "channel",
        id,
        // Never the id: with no title the kind's noun names it (the entity's
        // own kind when known), as the shared connections model does.
        name: isEntity
          ? (c.entity?.title ??
            c.label ??
            resolveObjectNoun(c.entity?.type ?? "entity"))
          : isSession
            ? (c.focusSessionGoal ?? c.label ?? resolveObjectNoun("session"))
            : (c.channelTitle ?? c.label ?? resolveObjectNoun("channel")),
        subtype: isEntity ? (c.entity?.type ?? null) : null,
        subtypes: isEntity
          ? [
              ...(c.entity?.type ? [c.entity.type] : []),
              ...(c.entity?.facetSlugs ?? []),
            ]
          : [],
        workspaceId: isEntity
          ? (c.entity?.workspaceId ?? null)
          : isSession
            ? (c.focusSessionWorkspaceId ?? null)
            : (c.channelWorkspaceId ?? null),
        edgeType:
          c.relationType ??
          c.propertySlug ??
          c.channelRelationshipType ??
          c.label,
        direction: c.direction,
        via: isEntity
          ? c.source === "graph"
            ? "relations"
            : "property"
          : isSession
            ? "session"
            : "channel",
      };
    });
}

/** Focus kinds whose grants live in `vault_grants` (the grantables + the
 * capability container that groups them). Matched by `grantableId = focusId`. */
const GRANTABLE_FOCUS_KINDS: ReadonlySet<string> = new Set([
  "capability",
  "tool",
  "skill",
  "command",
]);

/** The agent floor used to gate registry rows we surface as neighbours: SYSTEM
 * agents (shared built-ins) OR the caller's own agents — never another user's
 * private adjunct. Mirrors the `agent` branch in hydrateNodes. */
function agentFloor(userId: string) {
  return or(eq(agents.ownerType, "system"), ownAdjunctFilter(userId))!;
}

/**
 * The GOVERNANCE / OWNERSHIP neighbours of an infra object — bindings that live
 * in `vault_grants` (capability grants) and in the agent's channel/automation
 * ownership, NEITHER of which is mirrored into the `links` table. A read-time
 * fold (analogous to the entity-data fold), gated by focus kind:
 *
 *  - focus grantable (capability|tool|skill|command) → the AGENTS (or a
 *    workspace) GRANTED it. `vault_grants WHERE grantable_id = focus`
 *    (+ grantable_type when the focus is itself a grantable type). Each grant's
 *    `granted_to` is an agent-USER id; we map it → its `agents` REGISTRY row
 *    (agents.userId = granted_to) for display, dropping agents the caller can't
 *    see (agentFloor). Workspace-scoped grants (granted_to NULL) surface the
 *    workspace instead.
 *  - focus agent → the tools/skills/commands/secrets granted TO it
 *    (`vault_grants WHERE granted_to = <agent's agent-user id>`), PLUS the
 *    channels it is assigned to / an ai_agent member of, and the automations it
 *    authored (`automations.agent_user_id = <agent-user id>`).
 *
 * Every far endpoint is hydrated through `hydrateNodes`, so it inherits the SAME
 * visibility floor as every other neighbour — an endpoint in a workspace the
 * caller can't see never hydrates and is dropped (no cross-workspace leak). The
 * driver queries (vault_grants / channels / automations rows) key off ids that
 * are not themselves user data; visibility is enforced at the hydration of the
 * endpoint we actually surface, exactly like getLinkNeighbors does for `links`.
 */
export async function getGovernanceNeighbors(
  userId: string,
  kind: string,
  id: string,
  facetVisibilityScope: FacetVisibilityScope,
  workspaceId?: string | null
): Promise<GraphNeighbor[]> {
  const isGrantableFocus = GRANTABLE_FOCUS_KINDS.has(kind);
  const isAgentFocus = kind === "agent";
  if (!isGrantableFocus && !isAgentFocus) return [];

  const db = await getDb();
  const out: GraphNeighbor[] = [];

  // ── A. Focus is a grantable → the agents/workspace granted it ───────────────
  if (isGrantableFocus) {
    const conds = [
      eq(vaultGrants.grantableId, id),
      isNull(vaultGrants.revokedAt),
    ];
    // Narrow by grantable_type when the focus kind IS a grantable type
    // (tool/skill/command) — guards against a cross-type id collision. A
    // `capability` focus has no grantable_type row (capabilities are containers,
    // not directly granted), so it matches nothing here — its member tools/skills
    // still surface via the existing `member_of` links.
    if ((GRANTABLE_TYPES as readonly string[]).includes(kind)) {
      conds.push(eq(vaultGrants.grantableType, kind as GrantableType));
    }
    const grants = await db
      .select()
      .from(vaultGrants)
      .where(and(...conds));

    const agentUserIds = [
      ...new Set(grants.map((g) => g.grantedTo).filter(Boolean) as string[]),
    ];
    // Resolve agent-USER id → agents REGISTRY row (scoped by agentFloor). An
    // agent-user with no visible registry row is dropped (we can't display it
    // and won't leak another user's agent id).
    const agentByUser = new Map<string, typeof agents.$inferSelect>();
    if (agentUserIds.length > 0) {
      const rows = await db
        .select()
        .from(agents)
        .where(and(inArray(agents.userId, agentUserIds), agentFloor(userId)));
      for (const a of rows) if (a.userId) agentByUser.set(a.userId, a);
    }

    // Workspace-scoped grants (granted_to NULL, workspace set) → workspace node.
    const wsIds = [
      ...new Set(
        grants
          .filter((g) => !g.grantedTo && g.workspaceId)
          .map((g) => g.workspaceId as string)
      ),
    ];
    const wsNodes = wsIds.length
      ? await hydrateNodes(
          userId,
          wsIds.map((w) => ({ kind: "workspace", id: w })),
          facetVisibilityScope,
          workspaceId
        )
      : new Map<string, GraphNode>();

    for (const g of grants) {
      if (g.grantedTo) {
        const a = agentByUser.get(g.grantedTo);
        if (!a) continue;
        // The node's id is the agent USER id (the holder key a "What it can do"
        // page and a proposal carry), never the `agents` catalog id — a catalog
        // id under `agent` opens a page that cannot find it.
        out.push({
          kind: "agent",
          id: g.grantedTo,
          name: a.name,
          subtype: null,
          subtypes: [],
          workspaceId: null,
          edgeType: "granted_to",
          direction: "incoming",
          via: "grant",
        });
      } else if (g.workspaceId) {
        const node = wsNodes.get(`workspace:${g.workspaceId}`);
        if (!node) continue;
        out.push({
          ...node,
          edgeType: "granted_to",
          direction: "structural",
          via: "grant",
        });
      }
    }
  }

  // ── B. Focus is an agent → what it uses / is assigned to / created ──────────
  if (isAgentFocus) {
    // Resolve the focus agent (scoped) → its agent-USER id. If the caller can't
    // see the agent, run no folds.
    const [agentRow] = await db
      .select()
      .from(agents)
      .where(
        and(or(eq(agents.id, id), eq(agents.userId, id)), agentFloor(userId))
      )
      .limit(1);
    if (!agentRow) return out;
    const agentUserId = agentRow.userId;

    // B1. Grants TO this agent (keyed on the agent-user id) → the grantables.
    if (agentUserId) {
      const grants = await db
        .select()
        .from(vaultGrants)
        .where(
          and(
            eq(vaultGrants.grantedTo, agentUserId),
            isNull(vaultGrants.revokedAt)
          )
        );
      const refs = grants.map((g) => ({
        kind: g.grantableType,
        id: g.grantableId,
      }));
      const nodes = await hydrateNodes(
        userId,
        refs,
        facetVisibilityScope,
        workspaceId
      );
      for (const g of grants) {
        const node = nodes.get(`${g.grantableType}:${g.grantableId}`);
        if (!node) continue;
        out.push({
          ...node,
          edgeType: "granted",
          direction: "outgoing",
          via: "grant",
        });
      }
    }

    // B2. Channels the agent is assigned to (channels.assignedAgentId = agent.id)
    // OR an ai_agent member of (channel_members, keyed on the agent-user id).
    const assignedRows = await db
      .select({ id: channels.id })
      .from(channels)
      .where(eq(channels.assignedAgentId, agentRow.id));
    const assignedIds = new Set(assignedRows.map((r) => r.id));
    let memberChannelIds: string[] = [];
    if (agentUserId) {
      const mems = await db
        .select({ channelId: channelMembers.channelId })
        .from(channelMembers)
        .where(
          and(
            eq(channelMembers.memberId, agentUserId),
            eq(channelMembers.memberKind, ChannelMemberKind.AI_AGENT)
          )
        );
      memberChannelIds = mems.map((m) => m.channelId);
    }
    const channelIds = [...new Set([...assignedIds, ...memberChannelIds])];
    if (channelIds.length > 0) {
      const chNodes = await hydrateNodes(
        userId,
        channelIds.map((cid) => ({ kind: "channel", id: cid })),
        facetVisibilityScope,
        workspaceId
      );
      for (const cid of channelIds) {
        const node = chNodes.get(`channel:${cid}`);
        if (!node) continue;
        out.push({
          ...node,
          edgeType: assignedIds.has(cid) ? "assigned_agent" : "channel_member",
          direction: "outgoing",
          via: "channel",
        });
      }
    }

    // B3. Automations the agent AUTHORED (their actor, automations.agent_user_id;
    // the owner is the person). The "runs/governs" dimension has no stored
    // link (see report).
    if (agentUserId) {
      const autoRows = await db
        .select({ id: automations.id })
        .from(automations)
        .where(eq(automations.agentUserId, agentUserId));
      const autoIds = autoRows.map((r) => r.id);
      if (autoIds.length > 0) {
        const autoNodes = await hydrateNodes(
          userId,
          autoIds.map((aid) => ({ kind: "automation", id: aid })),
          facetVisibilityScope,
          workspaceId
        );
        for (const aid of autoIds) {
          const node = autoNodes.get(`automation:${aid}`);
          if (!node) continue;
          out.push({
            ...node,
            edgeType: "created",
            direction: "outgoing",
            via: "automation",
          });
        }
      }
    }
  }

  return out;
}

/**
 * How many events back the temporal fold reads for one object. The spine is
 * append-only and an active entity accrues events indefinitely, so the fold is
 * bounded by RECENCY, not by "everything" — the pane it feeds shows 5–7 rows and
 * a "show all". Distinct proposals/sessions are then capped independently below.
 */
const TEMPORAL_EVENT_SCAN_LIMIT = 200;
/**
 * How far back the temporal fold looks (founder decision 3ecea0df): an object
 * whose last governed change is older than this shows no temporal neighbours.
 * `events` is a hypertable: an unbounded read plans every chunk.
 */
export const TEMPORAL_NEIGHBOR_WINDOW_MS = 90 * DAY_MS;
/** Max distinct proposal / session neighbours returned per focused object. */
const TEMPORAL_NEIGHBOR_CAP = 25;

/**
 * The TEMPORAL neighbours of any object — the "why" half of the graph.
 *
 * Every other neighbour source here answers WHAT an object is connected to.
 * None of them answers WHEN, or WHO AUTHORIZED IT, or WHAT THE PERSON WAS
 * TRYING TO DO — because none of that is a stored `links`/`relations` edge. It
 * is on the `events` spine, which has carried `subject_type`/`subject_id` (with
 * `idx_events_subject`), `proposal_id` (0231) and now `session_id` (0241).
 *
 * So this is a read-time fold, exactly like the entity-data and governance folds:
 *
 *   events WHERE (subject_type, subject_id) = focus      ← one indexed scan
 *     → proposals via events.proposal_id                  ← via: "governed"
 *     → sessions  via events.session_id                   ← via: "produced-in"
 *                  and via proposals.session_id           ← (pre-0241 rows)
 *
 * Both neighbour classes are BACKWARD-looking (`direction: "incoming"`): they
 * are things that acted ON the focused object.
 *
 * ── VISIBILITY ──────────────────────────────────────────────────────────────
 * The driver scan floors on `events.user_id` — the events spine is per-user, and
 * an event row is the only thing naming the proposal/session ids at all, so an
 * owner floor here means a caller can never enumerate another user's ids. On top
 * of that:
 *   - proposals are re-floored with `userVisibleWhere` (their registered rule),
 *   - sessions hydrate through `hydrateNodes`, whose `session` branch is the
 *     session read rule (`sessionReadableWhere`). They are PROVENANCE, so the
 *     workspace lens is not applied to them (`isProvenanceSessionRef`).
 * A row that fails either floor is DROPPED, never surfaced as a bare id.
 *
 * FORWARD effects of a session (produced / targets / used) are NOT re-fetched
 * here: `getLinksFor` already returns edges in both directions, so a session
 * focus already lists them via `via: "links"`. Duplicating them would double-count.
 */
export async function getTemporalNeighbors(
  userId: string,
  kind: string,
  id: string,
  facetVisibilityScope: FacetVisibilityScope,
  workspaceId?: string | null
): Promise<GraphNeighbor[]> {
  const db = await getDb();

  // ONE indexed scan (idx_events_subject), newest first, owner-floored, inside
  // the recency window.
  const rows = await readEvents(
    { since: new Date(Date.now() - TEMPORAL_NEIGHBOR_WINDOW_MS) },
    (ev) =>
      db
        .select({
          proposalId: ev.c.proposalId,
          sessionId: ev.c.sessionId,
          timestamp: ev.c.timestamp,
        })
        .from(ev.from)
        .where(
          and(
            ev.where,
            eq(ev.c.subjectType, kind),
            eq(ev.c.subjectId, id),
            eq(ev.c.userId, userId),
            or(isNotNull(ev.c.proposalId), isNotNull(ev.c.sessionId))
          )
        )
        .orderBy(desc(ev.c.timestamp))
        .limit(TEMPORAL_EVENT_SCAN_LIMIT)
  );
  if (rows.length === 0) return [];

  const proposalIds = [
    ...new Set(rows.map((r) => r.proposalId).filter(Boolean) as string[]),
  ].slice(0, TEMPORAL_NEIGHBOR_CAP);
  const sessionIds = new Set(
    rows.map((r) => r.sessionId).filter(Boolean) as string[]
  );

  const out: GraphNeighbor[] = [];

  // ── Proposals: the governance decisions that touched this object ───────────
  if (proposalIds.length > 0) {
    const proposalRows = await db
      .select({
        id: proposals.id,
        proposalType: proposals.proposalType,
        targetType: proposals.targetType,
        targetId: proposals.targetId,
        data: proposals.data,
        status: proposals.status,
        workspaceId: proposals.workspaceId,
        subjectUserId: proposals.subjectUserId,
        createdBy: proposals.createdBy,
        sessionId: proposals.sessionId,
      })
      .from(proposals)
      .where(
        and(
          inArray(proposals.id, proposalIds),
          // The `proposalIds` fed in already came from `events` filtered on
          // `events.userId = userId`, so these are the caller's own decisions —
          // LENS **or** OWNERSHIP, else the object's own history had holes.
          or(
            userVisibleWhere(proposals.workspaceId, userId),
            authoredByUser(userId)
          ),
          ownPersonalRequestsWhere(userId)
        )
      );
    const names = await proposalNeighborNames(proposalRows, userId);
    for (const p of proposalRows) {
      // Pre-0241 rows carry no `events.session_id`; the proposal itself often
      // does, so it is the second (older) route to the same session.
      if (p.sessionId) sessionIds.add(p.sessionId);
      out.push({
        kind: "proposal",
        id: p.id,
        // The proposal's OWN display name (the one its row leads with) — never
        // a bare verb ("Graph", "Created") that names no object.
        name: names.get(p.id)!,
        subtype: p.status,
        subtypes: [p.status],
        workspaceId: p.workspaceId,
        edgeType: p.proposalType,
        direction: "incoming",
        via: "governed",
      });
    }
  }

  // ── Sessions: the goal-bound work the change happened inside ──────────────
  const sessionIdList = [...sessionIds].slice(0, TEMPORAL_NEIGHBOR_CAP);
  if (sessionIdList.length > 0) {
    const sessionRefs = sessionIdList.map((sid) => ({
      kind: "session",
      id: sid,
      edgeType: "produced_in",
      direction: "incoming" as const,
    }));
    const nodeOf = await hydrateNeighbourRefs(
      userId,
      sessionRefs,
      facetVisibilityScope,
      workspaceId
    );
    for (const ref of sessionRefs) {
      const sid = ref.id;
      // The focused object IS this session — a session is not its own neighbour.
      if (kind === "session" && sid === id) continue;
      const node = nodeOf(ref);
      // Not readable by this caller (another user's session) → dropped.
      // Never surface a bare id.
      if (!node) continue;
      out.push({
        ...node,
        edgeType: "produced_in",
        direction: "incoming",
        via: "produced-in",
      });
    }
  }

  return out;
}

/**
 * The display name of each proposal neighbour — the SAME sentence the
 * proposal's own row leads with (`proposalDisplaySummary`, the name door the
 * proposal read doors use), so a "came from" row says what the decision did to
 * what, instead of a bare verb.
 *
 * Naming reads the proposal's CONTENT, so this is a proposal read door and runs
 * the rows through `redactUnreadableSessionTargets` first (owner-only reader):
 * a proposal about a session the viewer cannot read is named by the vocabulary
 * placeholder, never by the goal copied into its payload.
 */
export async function proposalNeighborNames(
  rows: ReadonlyArray<NameableProposalRow>,
  userId: string,
  /** `roster`: honour the session roster branch — a HUMAN door passes
   *  `rosterReadFor(ctx)`; default owner-only (decision D1). */
  opts: { roster?: boolean } = {}
): Promise<Map<string, string>> {
  const readable = await redactUnreadableSessionTargets([...rows], {
    userId,
    roster: opts.roster ?? false,
  });
  // A personal request is named for its person by what it holds, for anyone
  // else by its type.
  const db = await getDb();
  const mine = rows.length
    ? await db
        .select({ id: proposals.id })
        .from(proposals)
        .where(
          and(
            inArray(
              proposals.id,
              rows.map((r) => r.id)
            ),
            personalRequestVisibleWhere(userId)
          )
        )
    : [];
  const may = new Set(mine.map((r) => r.id));
  return nameRedactedProposals(
    readable.map((r) => (may.has(r.id) ? r : { ...r, data: {} }))
  );
}

interface NameableProposalRow {
  id: string;
  proposalType: string;
  targetType: string;
  targetId: string | null;
  data: unknown;
  workspaceId: string | null;
  /** Whose it is (the redaction withholds one person's from anyone else). */
  subjectUserId: string | null;
  createdBy: string | null;
}

/**
 * The naming half of `proposalNeighborNames`, for a caller that has ALREADY
 * run `redactUnreadableSessionTargets` and must use the same redacted rows for
 * more than the name — `activity.list`, whose object door reads the payload
 * too. Never hand it unredacted rows.
 */
export function nameRedactedProposals(
  readable: ReadonlyArray<NameableProposalRow>
): Map<string, string> {
  const names = new Map<string, string>();
  for (const row of readable) {
    const request = buildRequestFromProposal(row as unknown as Proposal);
    const payload =
      request.data && typeof request.data === "object"
        ? (request.data as Record<string, unknown>)
        : undefined;
    const slug = payload?.profileSlug ?? payload?.type;
    names.set(
      row.id,
      proposalDisplaySummary({
        proposalType: row.proposalType,
        request,
        targetName: proposalPayloadTargetName(request),
        profileSlug: typeof slug === "string" && slug ? slug : undefined,
        // A capture reads as what it saves here too ("Save 3 decisions").
        reading: {
          targetId: row.targetId,
          data: row.data,
          review: proposalTitleReview(row),
        },
      })
    );
  }
  return names;
}

/**
 * The RECEIPT of an entity — the proposal its `source_proposal_id` names, plus
 * the session that proposal ran in. Every materialize door stamps that column
 * (`entities.create` reads `ctx.governanceProposalId`), so this is the stored
 * answer to "which write made this", where the temporal fold only finds it if
 * an event row happens to carry the proposal id.
 *
 * Emitted with the SAME `(kind, id, edgeType, via)` as the temporal fold's
 * proposal row, and merged BEFORE it, so the one row that lands is this one —
 * the one carrying `receipt` (session, source message, agent).
 *
 * Floors: the entity through the canonical entity read scope; the proposal
 * through the temporal fold's floor (lens OR authored); the session through
 * `hydrateNodes`. A row failing a floor is dropped, never a bare id.
 */
export async function getReceiptNeighbors(
  userId: string,
  kind: string,
  id: string,
  facetVisibilityScope: FacetVisibilityScope,
  workspaceId?: string | null
): Promise<GraphNeighbor[]> {
  if (kind !== "entity") return [];

  const db = await getDb();
  const [entity] = await db
    .select({ sourceProposalId: entities.sourceProposalId })
    .from(entities)
    .where(
      and(
        eq(entities.id, id),
        isNull(entities.deletedAt),
        accessScopeWhere({
          workspaceIdColumn: entities.workspaceId,
          entityIdColumn: entities.id,
          ownerColumn: entities.userId,
          userId,
          workspaceLens: workspaceId,
          facetLens: true,
        })
      )
    )
    .limit(1);
  const proposalId = entity?.sourceProposalId;
  if (!proposalId) return [];

  const [receipt] = await db
    .select({
      id: proposals.id,
      proposalType: proposals.proposalType,
      targetType: proposals.targetType,
      targetId: proposals.targetId,
      data: proposals.data,
      status: proposals.status,
      workspaceId: proposals.workspaceId,
      subjectUserId: proposals.subjectUserId,
      createdBy: proposals.createdBy,
      sessionId: proposals.sessionId,
      sourceMessageId: proposals.sourceMessageId,
      agentUserId: proposals.agentUserId,
    })
    .from(proposals)
    .where(
      and(
        eq(proposals.id, proposalId),
        or(
          userVisibleWhere(proposals.workspaceId, userId),
          authoredByUser(userId)
        ),
        ownPersonalRequestsWhere(userId)
      )
    )
    .limit(1);
  if (!receipt) return [];

  const out: GraphNeighbor[] = [
    {
      kind: "proposal",
      id: receipt.id,
      name: (await proposalNeighborNames([receipt], userId)).get(receipt.id)!,
      subtype: receipt.status,
      subtypes: [receipt.status],
      workspaceId: receipt.workspaceId,
      edgeType: receipt.proposalType,
      direction: "incoming",
      via: "governed",
      receipt: {
        sessionId: receipt.sessionId,
        sourceMessageId: receipt.sourceMessageId,
        agentUserId: receipt.agentUserId,
      },
    },
  ];

  if (receipt.sessionId) {
    const ref = {
      kind: "session",
      id: receipt.sessionId,
      edgeType: "produced_in",
      direction: "incoming" as const,
    };
    const session = (
      await hydrateNeighbourRefs(
        userId,
        [ref],
        facetVisibilityScope,
        workspaceId
      )
    )(ref);
    if (session) {
      out.push({
        ...session,
        edgeType: "produced_in",
        direction: "incoming",
        via: "produced-in",
      });
    }
  }
  return out;
}

/** Max entities returned as the "body of" neighbours of one document. */
const DOCUMENT_BODY_NEIGHBOR_CAP = 25;

/**
 * The ENTITIES that use this document as their body — the reverse of
 * `entities.documentId`, a plain FK column that is NEVER mirrored into
 * `links` or `relations`. Every other fold in this file answers "what edge
 * connects to X"; none of them see this one, because it isn't a `links` row —
 * so a `document` focus resolved to zero neighbours even when live entities
 * pointed at it (the forward direction — entity → its body document — is
 * already visible on the entity's own detail payload as `documentId`; this
 * closes only the missing reverse).
 *
 * Gated on `kind === "document"` — every other focus kind pays nothing.
 * Floored through the SAME canonical entity read-scope (`accessScopeWhere`,
 * `facetLens: true`) that `hydrationScopeWhere`'s `"entity"` branch uses for
 * every other entity neighbour in this graph, so an entity in a workspace (or
 * behind a facet lens) this caller can't see is dropped, never leaked by name.
 */
export async function getDocumentBodyNeighbors(
  userId: string,
  kind: string,
  id: string,
  facetVisibilityScope: FacetVisibilityScope,
  workspaceId?: string | null
): Promise<GraphNeighbor[]> {
  if (kind !== "document") return [];

  const db = await getDb();
  const rows = await db
    .select({
      id: entities.id,
      title: entities.title,
      type: entities.type,
      workspaceId: entities.workspaceId,
    })
    .from(entities)
    .where(
      and(
        eq(entities.documentId, id),
        isNull(entities.deletedAt),
        accessScopeWhere({
          workspaceIdColumn: entities.workspaceId,
          entityIdColumn: entities.id,
          ownerColumn: entities.userId,
          userId,
          workspaceLens: workspaceId,
          facetLens: true,
        })
      )
    )
    .limit(DOCUMENT_BODY_NEIGHBOR_CAP);
  if (rows.length === 0) return [];

  // Facet slugs on top of the base type, exactly like `hydrateNodes`' entity
  // branch — an entity's `subtypes` always means "[kind slug, ...facet slugs]",
  // never just the kind slug, so this fold must not shortcut that.
  const facetSlugsByEntity = await loadFacetSlugs(
    db,
    rows.map((r) => r.id),
    facetVisibilityScope
  );

  return rows.map((r) => ({
    kind: "entity",
    id: r.id,
    name: r.title ?? "(untitled)",
    subtype: r.type ?? null,
    subtypes: [
      ...(r.type ? [r.type] : []),
      ...(facetSlugsByEntity.get(r.id) ?? []),
    ],
    workspaceId: r.workspaceId,
    edgeType: "documentId",
    direction: "incoming",
    via: "body",
  }));
}

/** Max sessions listed as one track's neighbours (newest first). */
const STRUCTURE_NEIGHBOR_CAP = 50;

interface StructureRef {
  kind: string;
  id: string;
  edgeType: string;
  direction: "outgoing" | "incoming";
  via: "structure" | "governed" | "produced-in";
}

/**
 * The FK-shaped neighbours of the kinds the node page made focusable — plain
 * columns that were never mirrored into `links`, read as edges:
 *
 *   track    → its project   (`project_id`,  outgoing `member_of`)
 *            → its playbook  (`playbook_id`, outgoing `instantiated_from`)
 *            → its sessions  (`focus_sessions.track_id`, incoming `member_of`)
 *   session  → its track     (outgoing `member_of`)
 *            → its project   (`project_id`,  outgoing `member_of`)
 *            → its playbook  (`playbook_id`, outgoing `instantiated_from`)
 *            (its parent session is a stored `spawned_from` link, not a column)
 *   project  → its tracks    (incoming `member_of`)
 *   proposal → what it governed (`target_*` + entities it materialized via
 *              `entities.source_proposal_id`; outgoing, `via: "governed"`)
 *            → the session it was filed in (incoming `produced_in`)
 *   run      → its automation (outgoing `instantiated_from`)
 *            → its subject entity (outgoing `about`)
 *
 * The FOCUS row is read through the same floor as its own hydration (so an
 * invisible focus contributes no edges), and every far end is hydrated through
 * `hydrateNodes` — a far end the caller cannot see is DROPPED, never a bare id.
 * Every other focus kind pays nothing.
 */
export async function getStructureNeighbors(
  userId: string,
  kind: string,
  id: string,
  facetVisibilityScope: FacetVisibilityScope,
  workspaceId?: string | null
): Promise<GraphNeighbor[]> {
  if (!["track", "session", "project", "proposal", "run"].includes(kind)) {
    return [];
  }
  if (!isLikelyUUID(id)) return [];
  const db = await getDb();
  const refs: StructureRef[] = [];

  if (kind === "track") {
    const [track] = await db
      .select({
        projectId: projectTracks.projectId,
        playbookId: projectTracks.playbookId,
      })
      .from(projectTracks)
      .where(
        and(
          eq(projectTracks.id, id),
          hydrationScopeWhere("track", projectTracks, userId, workspaceId)
        )
      )
      .limit(1);
    if (!track) return [];
    refs.push({
      kind: "project",
      id: track.projectId,
      edgeType: "member_of",
      direction: "outgoing",
      via: "structure",
    });
    if (track.playbookId) {
      refs.push({
        kind: "playbook",
        id: track.playbookId,
        edgeType: "instantiated_from",
        direction: "outgoing",
        via: "structure",
      });
    }
    // Kind-aware: a receipt (the container an agent's writes are filed
    // under) is not a step of the track — the ONE kind predicate, as a WHERE.
    // SESSION-KIND-LENS-EXEMPT: id-only structure refs, not a page of session rows — each id hydrates through hydrateNodes; receipts are excluded here by sessionKindWhere.
    const sessions = await db
      .select({ id: focusSessions.id })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.trackId, id),
          or(sessionKindWhere("work"), sessionKindWhere("run"))
        )
      )
      .orderBy(desc(focusSessions.createdAt))
      .limit(STRUCTURE_NEIGHBOR_CAP);
    for (const row of sessions) {
      refs.push({
        kind: "session",
        id: row.id,
        edgeType: "member_of",
        direction: "incoming",
        via: "structure",
      });
    }
  } else if (kind === "session") {
    // Read through the ONE session read rule: an unreadable session must not
    // reveal which track it belongs to.
    const [session] = await db
      .select({
        trackId: focusSessions.trackId,
        projectId: focusSessions.projectId,
        playbookId: focusSessions.playbookId,
      })
      .from(focusSessions)
      .where(and(eq(focusSessions.id, id), sessionReadableWhere({ userId })))
      .limit(1);
    if (session?.trackId) {
      refs.push({
        kind: "track",
        id: session.trackId,
        edgeType: "member_of",
        direction: "outgoing",
        via: "structure",
      });
    }
    // The context the session works inside: the project it serves and the
    // method it was started from. (`template_id` is the loose text stub
    // `playbook_id` superseded — not a joinable id, so not read here.)
    if (session?.projectId) {
      refs.push({
        kind: "project",
        id: session.projectId,
        edgeType: "member_of",
        direction: "outgoing",
        via: "structure",
      });
    }
    if (session?.playbookId) {
      refs.push({
        kind: "playbook",
        id: session.playbookId,
        edgeType: "instantiated_from",
        direction: "outgoing",
        via: "structure",
      });
    }
  } else if (kind === "project") {
    // The tracks hydrate through the track floor = this project's visibility.
    const tracks = await db
      .select({ id: projectTracks.id })
      .from(projectTracks)
      .where(eq(projectTracks.projectId, id))
      .limit(STRUCTURE_NEIGHBOR_CAP);
    for (const row of tracks) {
      refs.push({
        kind: "track",
        id: row.id,
        edgeType: "member_of",
        direction: "incoming",
        via: "structure",
      });
    }
  } else if (kind === "proposal") {
    const [proposal] = await db
      .select({
        proposalType: proposals.proposalType,
        targetType: proposals.targetType,
        targetId: proposals.targetId,
        sessionId: proposals.sessionId,
      })
      .from(proposals)
      .where(
        and(
          eq(proposals.id, id),
          hydrationScopeWhere("proposal", proposals, userId, workspaceId)
        )
      )
      .limit(1);
    if (!proposal) return [];
    if (
      KIND_TABLE[proposal.targetType] &&
      isLikelyUUID(proposal.targetId) &&
      proposal.targetId !== id
    ) {
      refs.push({
        kind: proposal.targetType,
        id: proposal.targetId,
        edgeType: proposal.proposalType,
        direction: "outgoing",
        via: "governed",
      });
    }
    // A create's target id is often a placeholder; the entity it MATERIALIZED
    // names this proposal as its receipt.
    const made = await db
      .select({ id: entities.id })
      .from(entities)
      .where(and(eq(entities.sourceProposalId, id), isNull(entities.deletedAt)))
      .limit(STRUCTURE_NEIGHBOR_CAP);
    for (const row of made) {
      refs.push({
        kind: "entity",
        id: row.id,
        edgeType: proposal.proposalType,
        direction: "outgoing",
        via: "governed",
      });
    }
    if (proposal.sessionId) {
      refs.push({
        kind: "session",
        id: proposal.sessionId,
        edgeType: "produced_in",
        direction: "incoming",
        via: "produced-in",
      });
    }
  } else {
    const [run] = await db
      .select({
        automationId: automationRuns.automationId,
        subjectEntityId: automationRuns.subjectEntityId,
      })
      .from(automationRuns)
      .where(
        and(
          eq(automationRuns.id, id),
          hydrationScopeWhere("run", automationRuns, userId, workspaceId)
        )
      )
      .limit(1);
    if (!run) return [];
    refs.push({
      kind: "automation",
      id: run.automationId,
      edgeType: "instantiated_from",
      direction: "outgoing",
      via: "structure",
    });
    if (run.subjectEntityId) {
      refs.push({
        kind: "entity",
        id: run.subjectEntityId,
        edgeType: "about",
        direction: "outgoing",
        via: "structure",
      });
    }
  }

  const nodeOf = await hydrateNeighbourRefs(
    userId,
    refs,
    facetVisibilityScope,
    workspaceId
  );
  return refs.flatMap((r) => {
    const node = nodeOf(r);
    if (!node) return [];
    return [
      {
        ...node,
        edgeType: r.edgeType,
        direction: r.direction,
        via: r.via,
      },
    ];
  });
}

/**
 * Merge every neighbour source into ONE list, de-duplicated.
 *
 * Three de-dup rules; the second and third are ones live dogfood found:
 *
 *  1. **Same edge, twice** — de-dup on `(kind, id, edgeType, via)`, so an object
 *     linked twice the same way isn't double-counted.
 *
 *  2. **One fact, two rows** — a session that PRODUCED the focused object is
 *     already a stored `links` edge (`edgeType: "produced"`, `via: "links"`).
 *     The temporal fold independently derives the same session from the events
 *     spine and emits it as `produced_in` / `via: "produced-in"`. Both rows name
 *     the same session and the same fact, so the DERIVED one is dropped: the
 *     stored edge is primary. The temporal row SURVIVES when no `produced` link
 *     exists for that session — e.g. an update made inside a session, which
 *     creates no `produced` link and whose only trace is the events spine.
 *
 *  3. **Column and link, one fact** — a `structure` row (an FK column read as
 *     an edge) is dropped when a stored `links` edge already joins the focus
 *     to the SAME object in the SAME direction: a playbook-started session
 *     carries both `playbook_id` and an `instantiated_from` link, and its
 *     `project_id` beside a `targets` link. The stored edge is primary.
 *
 * Order matters: `linkNeighbors` must come before `temporalNeighbors` so the
 * stored edge is the one that lands.
 */
export function mergeNeighbors(
  sources: readonly GraphNeighbor[][]
): GraphNeighbor[] {
  const all = sources.flat();

  // Sessions already asserted as producers by a STORED link edge.
  const producedByLink = new Set(
    all
      .filter(
        (n) =>
          n.kind === "session" && n.edgeType === "produced" && n.via === "links"
      )
      .map((n) => n.id)
  );

  // Far ends already joined by a STORED link, per direction.
  const linkedEnds = new Set(
    all
      .filter((n) => n.via === "links")
      .map((n) => `${n.kind}:${n.id}:${n.direction}`)
  );

  const seen = new Set<string>();
  const neighbors: GraphNeighbor[] = [];
  for (const n of all) {
    if (
      n.via === "structure" &&
      linkedEnds.has(`${n.kind}:${n.id}:${n.direction}`)
    ) {
      continue;
    }
    if (
      n.via === "produced-in" &&
      n.kind === "session" &&
      producedByLink.has(n.id)
    ) {
      continue;
    }
    const key = `${n.kind}:${n.id}:${n.edgeType}:${n.via}`;
    if (seen.has(key)) continue;
    seen.add(key);
    neighbors.push(n);
  }
  return neighbors;
}

/** The `KIND_TABLE` key a graph kind hydrates from (a capture IS a document row). */
function tableKindOf(graphKind: string): string {
  return graphKind === "capture" ? "document" : graphKind;
}

/**
 * Fill `status` / `updatedAt` on every neighbour a fold built WITHOUT going
 * through `hydrateNodes` (the entity-data half, governance / receipt proposals,
 * body entities). One batched `hydrateNodes` per kind — the SAME per-kind read
 * floor, so a state is only ever read for a row the caller may see; a row the
 * floor refuses keeps `null` (no mark), never a guess. Lens as
 * `getLinkNeighbors`: documents keep only their owner floor.
 */
export async function withNodeState(
  userId: string,
  neighbors: GraphNeighbor[],
  facetVisibilityScope: FacetVisibilityScope,
  workspaceId?: string | null
): Promise<GraphNeighbor[]> {
  const stateful = (n: GraphNeighbor) => {
    const spec = KIND_TABLE[tableKindOf(n.kind)];
    return (
      n.status === undefined &&
      spec !== undefined &&
      (spec.status !== undefined || spec.updatedAt !== undefined)
    );
  };
  const missing = neighbors.filter(stateful);
  if (missing.length === 0) return neighbors;
  const refs = missing.map((n) => ({ kind: tableKindOf(n.kind), id: n.id }));
  const docRefs = refs.filter((r) => r.kind === "document");
  const otherRefs = refs.filter((r) => r.kind !== "document");
  const [nodes, docNodes] = await Promise.all([
    hydrateNodes(userId, otherRefs, facetVisibilityScope, workspaceId),
    hydrateNodes(userId, docRefs, facetVisibilityScope, undefined),
  ]);
  for (const [key, node] of docNodes) nodes.set(key, node);
  return neighbors.map((n) => {
    if (!stateful(n)) return n;
    const node = nodes.get(`${tableKindOf(n.kind)}:${n.id}`);
    return {
      ...n,
      status: node?.status ?? null,
      updatedAt: node?.updatedAt ?? null,
    };
  });
}

/**
 * Assemble the uniform envelope: the focused object (hydrated) + its neighbours.
 * `extraNeighbors` lets the route layer fold in the ENTITY-DATA graph
 * (relations + property + channel from `getConnections`) for entity kinds —
 * that half needs the tRPC ctx, so it's injected, not fetched here.
 */
export async function getObjectGraph(
  userId: string,
  kind: GraphKind | LinkEndpointType,
  id: string,
  extraNeighbors: GraphNeighbor[] = [],
  workspaceId?: string | null
): Promise<GraphEnvelope> {
  const facetVisibilityScope = await resolveFacetVisibilityScope(
    userId,
    workspaceId
  );
  const [
    selfMap,
    linkNeighbors,
    receiptNeighbors,
    governanceNeighbors,
    temporalNeighbors,
    documentBodyNeighbors,
    structureNeighbors,
  ] = await Promise.all([
    hydrateNodes(userId, [{ kind, id }], facetVisibilityScope, workspaceId),
    // `proposal` / `run` are not links endpoints: the read finds no edge.
    getLinkNeighbors(
      userId,
      kind as LinkEndpointType,
      id,
      facetVisibilityScope,
      workspaceId
    ),
    getReceiptNeighbors(userId, kind, id, facetVisibilityScope, workspaceId),
    getGovernanceNeighbors(userId, kind, id, facetVisibilityScope, workspaceId),
    getTemporalNeighbors(userId, kind, id, facetVisibilityScope, workspaceId),
    getDocumentBodyNeighbors(
      userId,
      kind,
      id,
      facetVisibilityScope,
      workspaceId
    ),
    getStructureNeighbors(userId, kind, id, facetVisibilityScope, workspaceId),
  ]);

  // Merge config + data graphs through the ONE de-dup door (see `mergeNeighbors`:
  // same-edge-twice, plus the produced / produced-in one-fact-two-rows fold).
  // `receiptNeighbors` before `temporalNeighbors`: same key, and the receipt
  // row is the one carrying session / source message / agent.
  const neighbors = await withNodeState(
    userId,
    mergeNeighbors([
      linkNeighbors,
      receiptNeighbors,
      governanceNeighbors,
      temporalNeighbors,
      documentBodyNeighbors,
      structureNeighbors,
      extraNeighbors,
    ]),
    facetVisibilityScope,
    workspaceId
  );

  // Resolve the focal node. `hydrateNodes` already gives stub kinds
  // (`participant`/`source` — no KIND_TABLE) a raw-id node, so a MISS here means
  // a TABLE-BACKED id that hydrated to nothing: it genuinely doesn't exist, or
  // isn't visible to this caller. Only fabricate a placeholder when ≥1 visible
  // edge corroborates the node (a real graph citizen the user can partially see);
  // otherwise signal not-found so callers don't render a phantom entity named by
  // its own UUID.
  const hydrated = selfMap.get(`${kind}:${id}`);
  const found = hydrated !== undefined || neighbors.length > 0;
  const object: GraphNode = hydrated ?? {
    kind,
    id,
    // A table-backed id that did not hydrate is one this reader may not see:
    // named by the private placeholder, never by its own id.
    name: found ? resolvePrivateObjectLabel(kind) : "(not found)",
    subtype: null,
    subtypes: [],
    workspaceId: null,
  };

  const byKind: Record<string, number> = {};
  const byVia: Record<string, number> = {};
  for (const n of neighbors) {
    byKind[n.kind] = (byKind[n.kind] ?? 0) + 1;
    byVia[n.via] = (byVia[n.via] ?? 0) + 1;
  }

  return {
    object,
    neighbors,
    counts: { total: neighbors.length, byKind, byVia },
    found,
  };
}

/**
 * Name-addressing — resolve an object by its NAME (a handle), not its uuid.
 * Names aren't unique pod-wide, so this returns ALL matches (the caller / agent
 * disambiguates by subtype or count). Reuses the same KIND_TABLE registry as
 * hydration — one source of truth for "what column is this kind's name" — and
 * the same per-kind READ FLOOR (`hydrationScopeWhere`), so you can only resolve
 * names you may already see.
 *
 * `subtype` narrows further (entity profileSlug, view type, tool/skill kind).
 * Case-insensitive exact match on the name column. Stub kinds (no table) → [].
 */
export async function resolveByName(
  userId: string,
  kind: string,
  name: string,
  subtype?: string,
  limit = 10
): Promise<GraphNode[]> {
  const spec = KIND_TABLE[kind];
  if (!spec || spec.namedBy) return [];
  const t = spec.table;
  const db = await getDb();

  const conds = [
    // ONE per-kind read floor, shared with `hydrateNodes` — name-addressing must
    // never be a wider door than hydration. The previous ternary floored only
    // `entity` and sent every OTHER kind to a bare `userVisibleWhere`, whose
    // `isNull(workspaceId)` branch is owner-BLIND: `KIND_TABLE` also carries
    // project / view / session / document / channel — all ownerPrivate — so a
    // pod-personal project or session leaked its NAME to every pod user on a
    // name guess. `hydrationScopeWhere` owner-gates each of those and keeps the
    // podGlobalConfig kinds (tools/playbooks/…) pod-wide, as they must be.
    hydrationScopeWhere(kind, t, userId),
    ilike(t[spec.name], name),
  ];
  if (subtype && spec.subtype) conds.push(eq(t[spec.subtype], subtype));

  const rows = await db
    .select()
    .from(t)
    .where(and(...conds))
    .limit(limit);

  return (rows as Record<string, unknown>[]).map((row) => {
    const rowSubtype = spec.subtype
      ? ((row[spec.subtype] as string | null) ?? null)
      : null;
    return {
      kind,
      id: row.id as string,
      name:
        spec.nameOf?.(row) ?? (row[spec.name] as string | null) ?? "(untitled)",
      subtype: rowSubtype,
      subtypes: rowSubtype ? [rowSubtype] : [],
      workspaceId: (row.workspaceId as string | null) ?? null,
    };
  });
}

/**
 * Resolve a NAME to profile/role *types* (not entities). The meta-model dual of
 * `resolveByName`: KIND_TABLE only knows entity/object kinds (entity, view,
 * channel, ...), so a caller who types a profile slug (e.g. `client`, `person`)
 * into a graph lookup dead-ends. This probes the `profiles` table so the caller
 * can be routed to the right tool (list_profiles / attach_facet / define_role)
 * instead of getting a bare "not found".
 *
 * Case-insensitive match on slug OR displayName (same intent as `resolveByName`'s
 * `ilike`), scoped through the canonical `getAccessibleProfiles` visibility floor
 * (SYSTEM + USER + the caller's member-workspace profiles) so a caller only
 * resolves profile types it may see.
 */
export async function resolveProfileByName(
  userId: string,
  name: string,
  limit = 5
): Promise<
  Array<{
    slug: string;
    displayName: string;
    profileKind: "kind" | "role";
    applicableKinds: string[] | null;
  }>
> {
  const db = await getDb();
  const repo = new ProfileRepository(db);
  // Workspace-less floor: SYSTEM + USER + member-workspace profiles — reuse the
  // profile router's canonical predicate rather than re-deriving scope here.
  const accessible = await repo.getAccessibleProfiles(userId, "");
  const needle = name.toLowerCase();
  return accessible
    .filter(
      (p) =>
        p.slug.toLowerCase() === needle ||
        p.displayName.toLowerCase() === needle
    )
    .slice(0, limit)
    .map((p) => ({
      slug: p.slug,
      displayName: p.displayName,
      profileKind: (p.profileKind ?? "kind") as "kind" | "role",
      applicableKinds: p.applicableKinds ?? null,
    }));
}
