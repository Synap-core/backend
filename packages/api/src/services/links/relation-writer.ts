/**
 * THE relation writer: the one function in @synap/api that writes a row in
 * `relations` (POD-GRAPH-CONSOLIDATION wave 1, B1 option A).
 *
 * Every caller names WHO asks for the edge (`via`), and that decides which of
 * the door's steps apply. The steps live here, side by side, so a later wave
 * that changes one (placement, kind check, governance) changes it for every
 * caller at once and can see which callers still skip it:
 *
 * | step                 | "relations.create" (a person, an agent, an app)  | "property" (an entity_id property value)            |
 * |----------------------|--------------------------------------------------|-----------------------------------------------------|
 * | exposure edge        | refused (FORBIDDEN)                              | refused (`readSyncedRelationDefs` already drops it) |
 * | blocks / depends_on  | handed to the dependency door (`links`)          | not rerouted (as before)                            |
 * | type check           | builtin or a relation_def in the lens            | none: the type IS the property def's relation_def   |
 * | placement            | D4: the endpoints' lens                          | the entity write's governance workspace (as before) |
 * | declared-kind check  | warns in the reply                               | none (no reply to carry it)                         |
 * | governance           | `checkPermissionOrPropose` (an agent proposes)   | none: the entity write it projects was governed     |
 * | duplicate            | the 0239 unique key → the existing edge          | same (source, target, type) anywhere → skipped      |
 * | row write            | `RelationRepository.create` (event + provenance) | a silent insert, no event (as before)               |
 * | undo receipt         | stamped on the auto-approve receipt              | none                                                |
 * | relation → property  | reverse sync, fire-and-forget                    | none (it IS the property → relation direction)      |
 * | fact                 | owed in the row's transaction, one per edge      | none                                                |
 *
 * Wave 1 moves code, it changes no result: the "property" column is exactly
 * what `syncPropertyToRelations` did with its own insert. Its differences from
 * the door column are the debt the next waves pay (one placement rule, one
 * event, the property write and its edge in one transaction).
 *
 * The row and its fact share ONE transaction; the other steps do not, on
 * purpose. Governance files its proposal on its own connection, the reverse
 * sync runs after the write without being awaited, and the undo-receipt stamp
 * swallows its failure: wrapping the row and the stamp in one transaction would
 * turn that swallowed failure into a refused edge, a change a caller sees. The property
 * projection still runs after its entity's commit, not inside it.
 *
 * A door that decides who may write on its own (a share, a bulk create, a
 * capture's edge, a cell's link) takes the row and its fact alone:
 * {@link createRelationOwing} and {@link deleteRelationOwing}, at the end.
 *
 * Guard: `__tripwires__/relations-insert-writers.test.ts` lists every source
 * file that still inserts into `relations` beside this one.
 */

import { randomUUID } from "crypto";
import { TRPCError } from "@trpc/server";
import {
  and,
  eq,
  getDb,
  inArray,
  isNull,
  isUniqueViolation,
  or,
  ProposalStatus,
  RelationDefRepository,
  RelationRepository,
  resolveWorkspacePlacement,
  type db,
  type EventRepository,
  liveRelationWhere,
} from "@synap/database";
import { entities, proposals, relations } from "@synap/database/schema";
import { normaliseDependencyRelation } from "@synap-core/types/connections";
import type { Context } from "../../types/context.js";
import { dispatchOwed, oweEvent, type OwedEvent } from "@synap/events";
import { resolveFanOutOrigin } from "../../utils/fan-out-origin.js";
import {
  commitEntityWrite,
  echoAs,
  echoAsRow,
  entityFactReceipt,
  type EchoRow,
} from "../entities/entity-fact.js";
import { checkPermissionOrPropose } from "../../utils/permission-check.js";
import { syncRelationToPropertyOnCreate } from "../../utils/property-relation-sync.js";
import {
  accessScopeWhere,
  BELONGS_TO_PROJECT,
  EXPOSURE_RELATION_TYPES,
  VISIBLE_TO,
  type ExposureRelationType,
} from "../../utils/project-scope.js";
import {
  isBuiltinRelationType,
  listEffectiveRelationTypes,
  unknownRelationTypeMessage,
} from "../../utils/relation-types.js";
import { inheritRelationWorkspaceId } from "../../lib/relation-workspace-inherit.js";
import { resolveViewTrust, type ViewIdentity } from "../view-trust-service.js";
import { stampAutoApprovedCreate } from "../proposals/stamp-materialized.js";
import {
  governedDependencyLink,
  trpcCodeForDependencyRefusal,
  type GovernedLinkResult,
} from "./dependency-links.js";
import {
  undeclaredLinkWarning,
  UNDECLARED_LINK_UNCHECKED_WARNING,
} from "./required-links.js";

// ─── Shared refusals and reads (also used by the router's other doors) ─────

/**
 * EVERY member of `EXPOSURE_RELATION_TYPES` is rejected by the generic relation
 * doors — not just `visible_to`. Both members widen the access floor IDENTICALLY
 * through `exposureMemberWhere`, so minting either edge GRANTS access, and
 * `relation.create` is in `DEFAULT_AUTO_APPROVE` — an agent's exposure edge would
 * auto-execute. `belongs_to_project` was rejected by neither guard; it did not
 * leak only because `resolveVisibleRelationEndpoints` resolves both endpoints
 * against `entities` and post-0151 projects are TABLE ROWS, so a project id
 * fails endpoint resolution. That is an ID-SPACE ACCIDENT, not a guard: mirror
 * projects back into `entities` (or pass a project that also has an entity row)
 * and it evaporates with no test failing.
 *
 * The set is IMPORTED, never re-listed here, and the door map is keyed by
 * `ExposureRelationType` so adding a third exposure type fails TYPECHECK until
 * its sanctioned writer is named.
 *
 * Throw the FORBIDDEN rejection when `type` is an exposure edge. `refusedDoor`
 * names the generic door being refused, so each call site keeps its own message.
 */
export function rejectExposureEdge(type: string, refusedDoor: string): void {
  if (!(EXPOSURE_RELATION_TYPES as readonly string[]).includes(type)) return;
  // The door map is built HERE, on the rejection path — NOT at module scope. A
  // module-level computed-key record reads VISIBLE_TO / BELONGS_TO_PROJECT at
  // IMPORT time, which crashes every suite that totally mocks
  // `utils/project-scope.js` (relations.get-connections.test.ts does exactly
  // that). It is still typed `Record<ExposureRelationType, string>`, so a third
  // exposure type FAILS TYPECHECK until its sanctioned writer is named here.
  const doors: Record<ExposureRelationType, string> = {
    [VISIBLE_TO]: "relations.exposeToAnchor (anchor-admin gated)",
    // Name a door the CALLER can reach: an agent sees this message, and an
    // internal function name sent it searching (ticket 2ef2fbeb).
    [BELONGS_TO_PROJECT]:
      "synap_file_into_project (tRPC projects.fileEntities) — the project-membership door, which verifies the project exists and is visible",
  };
  throw new TRPCError({
    code: "FORBIDDEN",
    message: `${type} is an exposure edge — use ${doors[type as ExposureRelationType]}, not ${refusedDoor}.`,
  });
}

/**
 * `blocks` / `depends_on` are not relations any more: they are THE dependency
 * edge (`links` `blocked_by`, direction-normalised — A blocks B ⇔ B blocked_by
 * A; A depends_on B ⇔ A blocked_by B). The relation doors keep accepting the
 * two slugs so every caller (MCP `link_entities`, Hub REST, capture, composite
 * approval) keeps working, and hand them to the dependency door. The result
 * says `storedAs: "link"` so a materializer records the LINK id for undo,
 * never a relation id that names no row.
 */
export function dependencyResultForRelationDoor(result: GovernedLinkResult) {
  switch (result.status) {
    case "created":
    case "exists":
      return {
        id: result.linkId ?? "",
        status: result.status,
        storedAs: "link" as const,
      };
    case "proposed":
      return { status: "proposed" as const, proposalId: result.proposalId };
    case "denied":
      throw new TRPCError({ code: "FORBIDDEN", message: result.reason });
    case "refused":
      throw new TRPCError({
        code: trpcCodeForDependencyRefusal(result.httpStatus),
        message: result.error,
      });
    default:
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Unexpected dependency result",
      });
  }
}

/**
 * An unresolved endpoint id may not name a nonexistent/inaccessible entity at
 * all — it may name a PENDING PROPOSAL: `entities.create`'s governed path
 * mints `proposedEntityId` up front (stored as `data.id`, and as the
 * proposal's own `targetId`) but the id has no `entities` row until approval.
 * That is the single most common way an agent lands here, straight out of
 * `synap_create_entity`.
 *
 * Scoped to the CALLER's own proposals only (`createdBy` / `proposedByUserId`
 * = userId) — the caller already produced/holds this id, so confirming it is
 * their own pending proposal reveals nothing new about anyone else's data and
 * does not widen the existence-oracle surface below.
 */
async function findOwnPendingEntityProposals(
  database: typeof db,
  userId: string,
  entityIds: readonly string[]
): Promise<Map<string, string>> {
  if (entityIds.length === 0) return new Map();
  const rows = await database.query.proposals.findMany({
    where: and(
      eq(proposals.targetType, "entity"),
      inArray(proposals.targetId, [...entityIds]),
      eq(proposals.status, ProposalStatus.PENDING),
      or(
        eq(proposals.createdBy, userId),
        eq(proposals.proposedByUserId, userId)
      )
    ),
    columns: { id: true, targetId: true },
  });
  return new Map(rows.map((row) => [row.targetId, row.id]));
}

/**
 * Resolve relation endpoints through the canonical entity access floor before
 * an edge is placed or written. A relation can inherit a shared workspace from
 * one endpoint, so accepting a private pod-wide endpoint here would otherwise
 * expose its identifier and relation metadata to every workspace member.
 *
 * A missing id and an id that exists but is private to someone else
 * intentionally produce the SAME wording for each other — naming which case
 * applies would make this writer an existence oracle for private data. What
 * this DOES say, safely: which side (source/target) failed — the caller
 * already supplied both ids, so that's not new information — and, when the
 * id matches one of the CALLER'S OWN pending proposals, that concrete fact
 * (see {@link findOwnPendingEntityProposals}).
 */
export async function resolveVisibleRelationEndpoints(
  database: typeof db,
  userId: string,
  endpointIds: readonly string[]
): Promise<Array<{ id: string; workspaceId: string | null }>> {
  const uniqueIds = [...new Set(endpointIds)];
  const endpointRows = await database.query.entities.findMany({
    where: and(
      inArray(entities.id, uniqueIds),
      isNull(entities.deletedAt),
      accessScopeWhere({
        workspaceIdColumn: entities.workspaceId,
        entityIdColumn: entities.id,
        ownerColumn: entities.userId,
        userId,
      })
    ),
    columns: { id: true, workspaceId: true },
  });

  const foundIds = new Set(endpointRows.map((endpoint) => endpoint.id));
  const missingIds = uniqueIds.filter((id) => !foundIds.has(id));
  if (missingIds.length > 0) {
    // Positional labels — the callers always pass
    // [sourceEntityId, targetEntityId] in that order.
    const labelFor = (id: string): string =>
      endpointIds
        .map((endpointId, index) =>
          endpointId === id ? (index === 0 ? "source" : "target") : undefined
        )
        .filter((label): label is "source" | "target" => label !== undefined)
        .join("/") || "endpoint";

    const ownProposals = await findOwnPendingEntityProposals(
      database,
      userId,
      missingIds
    );

    const details = missingIds.map((id) => {
      const proposalId = ownProposals.get(id);
      if (proposalId) {
        return `${labelFor(id)} entity ${id} is not live yet — it is your pending proposal ${proposalId}; approve it first, or create both the entity and this edge in one reviewable call via synap_capture (entities + relations)`;
      }
      return `${labelFor(id)} entity ${id} is unavailable (it may not exist, or may not be visible to you)`;
    });

    throw new TRPCError({
      code: "NOT_FOUND",
      message: `One or more relation endpoints are unavailable: ${details.join("; ")}`,
    });
  }

  return endpointRows;
}

// ─── The writer ─────────────────────────────────────────────────────────────

/** What `relations.create` was asked (its tRPC input, already parsed). */
export interface RelationDoorInput {
  sourceEntityId: string;
  targetEntityId: string;
  /** A built-in relation type or a relation_def slug of the lens. */
  type: string;
  metadata?: Record<string, unknown>;
  workspaceId?: string;
  /**
   * Host-stamped framed-view identity (NOT a trust assertion), as on
   * `entities.create` / `update`: trust is re-resolved server-side via
   * `resolveViewTrust()`, and an untrusted view's edge proposes
   * (clients audit F2). Absent → legacy behavior.
   */
  viewContext?: ViewIdentity;
}

/** The request facts the door reads off the tRPC context. */
export type RelationDoorCaller = Pick<
  Context,
  | "workspaceId"
  | "agentUserId"
  | "governanceProposalId"
  | "sessionId"
  | "origin"
> & { userId: string };

/** A link asked for through the relation door (tRPC, MCP, Hub, composite approval). */
export interface RelationDoorWrite {
  via: "relations.create";
  input: RelationDoorInput;
  caller: RelationDoorCaller;
}

/**
 * The edge an entity_id property value stands for (the forward property sync).
 * The entity write that carries the value was already governed by its own
 * door, so this write is not gated again.
 */
export interface PropertyRelationWrite {
  via: "property";
  sourceEntityId: string;
  targetEntityId: string;
  /** The relation_def slug the property def points at. */
  type: string;
  /** The property's slug, kept on the edge's metadata as its provenance. */
  propertySlug: string;
  /** The entity write's governance workspace (today's placement rule). */
  workspaceId: string | null;
  userId: string;
}

/**
 * The outcome of a property projection. A failed INSERT is returned, not
 * thrown, so the sync logs it and goes on with the next property, as it did;
 * a failed existence read still throws, as it did.
 */
export type PropertyRelationResult =
  | { status: "created" }
  | { status: "exists" }
  | { status: "failed"; error: unknown };

export function writeRelation(
  request: RelationDoorWrite
): ReturnType<typeof writeRelationThroughDoor>;
export function writeRelation(
  request: PropertyRelationWrite
): Promise<PropertyRelationResult>;
export function writeRelation(
  request: RelationDoorWrite | PropertyRelationWrite
) {
  return request.via === "property"
    ? writePropertyProjection(request)
    : writeRelationThroughDoor(request.input, request.caller);
}

/**
 * The relation door's steps (the body `relations.create` had inline).
 * Exported only so `writeRelation`'s signature can name its result type
 * (declaration emit); call `writeRelation`.
 */
export async function writeRelationThroughDoor(
  input: RelationDoorInput,
  caller: RelationDoorCaller
) {
  // Framed-view trust, resolved SERVER-SIDE (never from the request body),
  // before either branch below so neither can skip it.
  const issuer = input.viewContext
    ? await resolveViewTrust(
        input.viewContext,
        caller.userId,
        input.workspaceId || caller.workspaceId || null
      )
    : undefined;
  // Exposure edges are NOT freely creatable — an exposure edge grants
  // cross-anchor visibility and MUST go through its sanctioned writer. The
  // rejected set is the WHOLE `EXPOSURE_RELATION_TYPES` whitelist, imported,
  // not `visible_to` alone (see `rejectExposureEdge` above).
  rejectExposureEdge(input.type, "relations.create");

  // `blocks` / `depends_on` ⇒ THE dependency edge (see
  // `dependencyResultForRelationDoor`). Same governance contract as below:
  // an agent write proposes; the APPROVAL path (`governanceProposalId`)
  // is already decided and is not re-gated.
  const dependency = normaliseDependencyRelation(
    input.type,
    input.sourceEntityId,
    input.targetEntityId
  );
  if (dependency) {
    return dependencyResultForRelationDoor(
      await governedDependencyLink({
        edge: {
          fromType: "entity",
          fromId: dependency.fromId,
          toType: "entity",
          toId: dependency.toId,
          linkType: dependency.linkType,
        },
        userId: caller.userId,
        agentUserId: caller.agentUserId ?? undefined,
        approvedProposalId: caller.governanceProposalId ?? undefined,
        requestWorkspaceId: input.workspaceId || caller.workspaceId || null,
        sessionId: caller.sessionId ?? undefined,
        // Provenance: which relation slug the caller asked for.
        metadata: { ...(input.metadata ?? {}), relationType: input.type },
        door: "relations.create (dependency)",
        ...(issuer ? { issuer } : {}),
      })
    );
  }
  const id = randomUUID();
  // Resolve the GOVERNANCE workspace: prefer explicit input, then the context
  // header. When neither is supplied, DERIVE it from the two endpoints via the
  // one door (rung 4 — relational gravity) instead of demanding a workspace.
  // A pod-wide result (null) is valid: both endpoints are pod-wide, so the
  // edge is a pod-personal write (checkPermissionOrPropose auto-grants it) and
  // the D4 placement below inherits the same pod-wide lens. The resolver floors
  // every candidate on the caller's membership, so a derived workspace is one
  // the caller belongs to.
  let effectiveWorkspaceId: string | null =
    input.workspaceId || caller.workspaceId || null;
  if (!effectiveWorkspaceId) {
    const deriveDb = await getDb();
    const placement = await resolveWorkspacePlacement(deriveDb, {
      userId: caller.userId,
      relatedEntityIds: [input.sourceEntityId, input.targetEntityId],
      ambientWorkspaceId: null,
    });
    effectiveWorkspaceId = placement.workspaceId;
  }

  // Validate type: must be a system/impact built-in OR a workspace-defined
  // relation def. Impact built-ins (e.g. same_subject) need no workspace def
  // so auto-connect can run on any workspace.
  if (!isBuiltinRelationType(input.type)) {
    const database = await getDb();
    const relDefRepo = new RelationDefRepository(database);
    const def = await relDefRepo.getBySlug(input.type, effectiveWorkspaceId);
    if (!def) {
      // Name the slug AND the valid ones for this lens, so the caller (and
      // every `relationsFailed[]` entry that carries this message) can fix
      // the edge without a second discovery round-trip.
      const valid = await listEffectiveRelationTypes(
        database,
        effectiveWorkspaceId
      );
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: unknownRelationTypeMessage(
          input.type,
          valid.map((t) => t.slug)
        ),
      });
    }
  }

  // D4: the edge INHERITS its endpoints' lens — this is data PLACEMENT, kept
  // orthogonal to governance (`effectiveWorkspaceId` still gates the write +
  // stamps the audit/side-effects). Resolved ONCE, here, so the proposal
  // persists it (I3) and the materializer reads `data.workspaceId` back
  // verbatim — the auto-approved and proposal-gated paths place identically.
  const placementDb = await getDb();
  const endpointRows = await resolveVisibleRelationEndpoints(
    placementDb,
    caller.userId,
    [input.sourceEntityId, input.targetEntityId]
  );
  const relationWorkspaceId = inheritRelationWorkspaceId(
    endpointRows.map((e) => e.workspaceId),
    effectiveWorkspaceId
  );

  // D3.3: an edge whose kind pair no template declares WARNS, never
  // refuses (`undeclaredLinkWarning`). Read only once both endpoints have
  // passed the caller's floor above. Built-ins carry no declaration. A
  // failed read is said, never folded into "declared".
  const warnings: string[] = [];
  if (!isBuiltinRelationType(input.type)) {
    try {
      const warning = await undeclaredLinkWarning({
        type: input.type,
        sourceEntityId: input.sourceEntityId,
        targetEntityId: input.targetEntityId,
        database: placementDb,
      });
      if (warning) warnings.push(warning);
    } catch (err) {
      console.warn("[relations.create] declared-link check failed:", err);
      warnings.push(UNDECLARED_LINK_UNCHECKED_WARNING);
    }
  }
  const warningsReply = warnings.length ? { warnings } : {};

  // 1. Permission check
  const perm = await checkPermissionOrPropose({
    userId: caller.userId,
    workspaceId: effectiveWorkspaceId,
    // The key's grant is checked where the edge LANDS (its endpoints'
    // lens; pod-wide = null), not the workspace the caller named (S7).
    grantWorkspaceId: relationWorkspaceId,
    subjectType: "relation",
    action: "create",
    // An untrusted framed view's edge proposes (clients audit F2).
    ...(issuer ? { issuer } : {}),
    // Attribute to the acting agent so the write routes through the
    // governance membrane (propose) instead of auto-applying as the
    // operator. Without this the caller context carries agentUserId but the
    // gate never sees it — which silently made agent-created relations
    // (e.g. the same_subject auto-connect on capture) operator-owned.
    //
    // ⚠️ EXCEPT on the APPROVAL path. `applyProposalApproval` builds a
    // composite caller that now carries `agentUserId` (the agent that
    // authored the proposal) so the row and event can be stamped with the
    // real actor. Feeding that same id to THIS gate would re-gate a write
    // the human already approved: `relation.create` is not in
    // DEFAULT_AUTO_APPROVE, so the ladder falls to `propose` and the door
    // returns `{ status: "proposed" }` instead of creating the edge —
    // silently, because `createRelationsFromRefs` does not throw on it.
    // `governanceProposalId` is the internal channel only that caller sets
    // (declared on `Context`, never wire-supplied — see its docblock).
    // `entities/create.ts` and `facets.ts` reach the same outcome by
    // keeping their gate on `input.agentUserId`, which the composite caller
    // never sets; this door has no such input, so it reads the channel.
    agentUserId: caller.governanceProposalId
      ? undefined
      : (caller.agentUserId ?? undefined),
    // Group a link/relation proposal under the agent's active run session.
    sessionId: caller.sessionId ?? undefined,
    data: {
      id,
      // No `title`: an edge has no name of its own. The read names it by
      // its endpoints (`sourceLabel`/`targetLabel`, `objectRefs`); the old
      // "<id8> --type--> <id8>" string reached the card as raw ids.
      sourceEntityId: input.sourceEntityId,
      targetEntityId: input.targetEntityId,
      type: input.type,
      // Carry the edge metadata through the governance membrane — the
      // materializer reads `data.metadata` back verbatim, so omitting it
      // made an approved proposal materialize an edge with `{}`.
      metadata: input.metadata,
      // I3: persist the resolved D4 placement (may be an explicit null for a
      // pod-wide edge) so materializeRelation reads it back verbatim via
      // resolveMaterializedRelationWorkspaceId — auto-approved + proposal-
      // gated relations place identically.
      resolvedWorkspaceId: relationWorkspaceId,
    },
  });

  if ("denied" in perm && perm.denied) {
    throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
  }
  if ("proposalId" in perm) {
    return {
      status: "proposed" as const,
      proposalId: perm.proposalId,
      ...warningsReply,
    };
  }

  // 2. Direct DB operation
  const database = await getDb();
  // The proposal that authorized this edge (composite approval) makes an
  // approved connection-sync import's fact origin "sync".
  const factOrigin = await resolveFanOutOrigin({
    origin: caller.origin,
    proposalId: caller.governanceProposalId,
    subjectType: "relation",
  });

  let relation: { id: string };
  let owed: OwedEvent;
  try {
    // The repository's echo IS the fact's one `events` row: it takes the owed
    // id and time, what a log row would say of the write (its governance lens,
    // session, agent, proposal) and the fact's filter keys.
    let echo: EchoRow | null = null;
    const committed = await commitEntityWrite(database, async (tx, events) => {
      const relationRepo = new RelationRepository(
        tx,
        echoAsRow(events, "relation.create.completed", () => echo)
      );
      const row = await relationRepo.create(
        {
          id,
          sourceEntityId: input.sourceEntityId,
          targetEntityId: input.targetEntityId,
          type: input.type,
          workspaceId: relationWorkspaceId,
          userId: caller.userId,
          metadata: input.metadata,
          // Provenance (Wave B3) — the ACTOR survives into the edge, exactly
          // as it does for the entity rows this edge connects. The repository
          // has stamped all five columns since B3
          // (repositories/relation-repository.ts:81-87) and this door
          // has held `agentUserId` since the governance-gate fix above, but
          // never forwarded it: EVERY agent-authored relation was written
          // `created_by_kind = 'human'`, `agent_user_id = NULL`. An approved
          // capture graph therefore landed with the approver's name on the
          // edges even once the nodes named the agent.
          // `governanceProposalId` is the internal composite-caller channel
          // `applyProposalApproval` sets (same narrow typed read as
          // entities/create.ts) — it recovers the approver via
          // `proposals.reviewedBy`.
          agentUserId: caller.agentUserId ?? undefined,
          sourceProposalId: caller.governanceProposalId,
        },
        caller.userId
      );
      const owedFact = await oweEvent(tx, {
        subjectType: "relation",
        action: "create",
        subjectId: row.id,
        userId: caller.userId,
        agentUserId: caller.agentUserId ?? null,
        workspaceId: effectiveWorkspaceId,
        sessionId: caller.sessionId ?? null,
        ...(factOrigin ? { origin: factOrigin } : {}),
        data: {
          relationType: input.type,
          fromEntityId: input.sourceEntityId,
          toEntityId: input.targetEntityId,
        },
        delivery: "full",
      });
      echo = {
        ...entityFactReceipt({
          workspaceId: effectiveWorkspaceId,
          sessionId: caller.sessionId,
          agentUserId: caller.agentUserId,
          proposalId: caller.governanceProposalId,
          data: {
            relationType: input.type,
            fromEntityId: input.sourceEntityId,
            toEntityId: input.targetEntityId,
          },
        }),
        id: owedFact.id,
        at: owedFact.at,
      };
      return { row, owedFact };
    });
    relation = committed.result.row;
    owed = committed.result.owedFact;
    await committed.afterCommit();
  } catch (err) {
    // Idempotency: uniquely-indexed edges (e.g. belongs_to_project) must not
    // 500 on a re-link. On a unique violation, return the existing edge
    // instead of throwing — re-filing an entity into a project is a no-op.
    if (isUniqueViolation(err)) {
      // Match the SAME key the index conflicted on (migration 0239), not just
      // the (source,target,type) triple — otherwise we hand the caller back a
      // row they may not even be allowed to see.
      //
      // Two regimes, mirroring access/registry.ts (`nullWorkspaceMeans:
      // "ownerPrivate"`):
      //   · workspace-scoped → the edge is one shared workspace fact; key on
      //     the workspace.
      //   · pod-wide         → the edge is OWNER-PRIVATE; key on the owner.
      //     Without the userId predicate this would return another user's
      //     relation id — an existence oracle across the owner floor.
      const existing = await database.query.relations.findFirst({
        where: and(
          eq(relations.sourceEntityId, input.sourceEntityId),
          eq(relations.targetEntityId, input.targetEntityId),
          eq(relations.type, input.type),
          liveRelationWhere(),
          relationWorkspaceId
            ? eq(relations.workspaceId, relationWorkspaceId)
            : and(
                isNull(relations.workspaceId),
                eq(relations.userId, caller.userId)
              )
        ),
      });
      if (existing) {
        // The gate already minted this call's receipt: it created nothing.
        await stampAutoApprovedCreate({
          receiptId:
            "granted" in perm ? perm.autoApprovedProposalId : undefined,
          record: {},
          door: "relations.create (existing edge)",
          database,
        });
        return { id: existing.id, status: "exists" as const };
      }
    }
    throw err;
  }

  // Undo record for an AUTO-APPROVED create — the edge actually written,
  // read off the row (see `stampAutoApprovedCreate`).
  await stampAutoApprovedCreate({
    receiptId: "granted" in perm ? perm.autoApprovedProposalId : undefined,
    record: { relationIds: [relation.id] },
    door: "relations.create",
    database,
  });

  // 2b. Reverse-sync: if this relation type maps to an entity_id property, auto-set it
  syncRelationToPropertyOnCreate(
    input.sourceEntityId,
    input.targetEntityId,
    input.type,
    effectiveWorkspaceId
  ).catch((err) => {
    console.warn(
      "[relations.create] Relation→property reverse sync failed:",
      err
    );
  });

  // 3. Deliver the fact: it adopts the echo, so nothing is logged twice.
  await dispatchOwed(owed);

  return {
    id: relation.id,
    status: "created" as const,
    ...warningsReply,
  };
}

/**
 * The property → relation projection, as `syncPropertyToRelations` wrote it
 * before wave 1, step for step: skip when the same (source, target, type)
 * edge exists in any workspace (there was no unique constraint when this was
 * written; 0239 now keys it per workspace), else a silent insert stamped with
 * the entity write's workspace and the property as provenance. No event, no
 * domain mutation, no governance (see the table at the top).
 */
async function writePropertyProjection(
  request: PropertyRelationWrite
): Promise<PropertyRelationResult> {
  // A property never mints an exposure edge. `readSyncedRelationDefs` already
  // drops those defs before any value reaches here; this is the writer's own
  // floor, so a future caller that skips that filter is still refused.
  if ((EXPOSURE_RELATION_TYPES as readonly string[]).includes(request.type)) {
    return {
      status: "failed",
      error: new Error(
        `${request.type} is an exposure edge — a property value never writes it.`
      ),
    };
  }

  const database = await getDb();
  const existing = await database.query.relations.findFirst({
    where: and(
      eq(relations.sourceEntityId, request.sourceEntityId),
      eq(relations.targetEntityId, request.targetEntityId),
      eq(relations.type, request.type),
      liveRelationWhere()
    ),
  });
  if (existing) return { status: "exists" };

  try {
    await database.insert(relations).values({
      userId: request.userId,
      workspaceId: request.workspaceId,
      sourceEntityId: request.sourceEntityId,
      targetEntityId: request.targetEntityId,
      type: request.type,
      metadata: { source: "property_sync", propertySlug: request.propertySlug },
    });
    return { status: "created" };
  } catch (error) {
    return { status: "failed", error };
  }
}

// ─── The row and its fact alone, for a door with its own governance ─────────
//
// ONE transaction: the row, `oweEvent` (`delivery: "full"`), the echo held to
// the commit and appended under the fact's id and time (so the delivery adopts
// it: ONE `events` row), then `dispatchOwed`. A rollback owes and echoes
// nothing. The fact carries the filter keys the door above gives it (a cell's
// edge names `fromCellId`), and `origin` keeps a sync's or an approved
// import's edge under the reactors' skip rules.

type CreateRelationData = Parameters<RelationRepository["create"]>[0];
type CreateRelationOpts = Parameters<RelationRepository["create"]>[2];

/** Who and what a relation fact names beside the edge itself. */
export interface RelationFactActor {
  /** The person acting (the fact's user). */
  actingUserId: string;
  agentUserId?: string | null;
  sessionId?: string | null;
  /** The fan-out's origin: a sync's or an import's edge. */
  origin?: "sync" | "merge";
  /** The proposal that authorized the edge: an approved sync import is `origin: "sync"`. */
  proposalId?: string | null;
}

async function originOf(actor: RelationFactActor) {
  return resolveFanOutOrigin({
    origin: actor.origin,
    proposalId: actor.proposalId,
    subjectType: "relation",
  });
}

/** The echo, appended under the fact's id and time, carrying the fact's filter keys. */
function relationEcho(
  events: EventRepository,
  type: "relation.create.completed" | "relation.delete.completed",
  fact: { id: string; at: Date },
  keys: Record<string, unknown>
): EventRepository {
  const shared = echoAs(events, type, fact);
  return {
    append: (event: Parameters<EventRepository["append"]>[0]) =>
      shared.append(
        event.type === type
          ? {
              ...event,
              data: {
                ...(event.data as Record<string, unknown> | undefined),
                ...keys,
              },
            }
          : event
      ),
  } as unknown as EventRepository;
}

function edgeKeys(edge: {
  type: string;
  sourceEntityId?: string | null;
  targetEntityId?: string | null;
  sourceCellId?: string | null;
}): Record<string, unknown> {
  return {
    relationType: edge.type,
    ...(edge.sourceEntityId ? { fromEntityId: edge.sourceEntityId } : {}),
    ...(edge.sourceCellId ? { fromCellId: edge.sourceCellId } : {}),
    ...(edge.targetEntityId ? { toEntityId: edge.targetEntityId } : {}),
  };
}

/** Write a relation and owe its `relation.create` fact, then deliver it. */
export async function createRelationOwing(
  data: CreateRelationData,
  actor: RelationFactActor,
  opts?: CreateRelationOpts
): Promise<Awaited<ReturnType<RelationRepository["create"]>>> {
  const database = await getDb();
  const fact = { id: randomUUID(), at: new Date() };
  const keys = edgeKeys(data);
  const factOrigin = await originOf(actor);
  const committed = await commitEntityWrite(database, async (tx, events) => {
    const row = await new RelationRepository(
      tx,
      relationEcho(events, "relation.create.completed", fact, keys)
    ).create(data, actor.actingUserId, opts);
    const owed = await oweEvent(tx, {
      id: fact.id,
      at: fact.at,
      subjectType: "relation",
      action: "create",
      subjectId: row.id,
      userId: actor.actingUserId,
      agentUserId: actor.agentUserId ?? null,
      workspaceId: data.workspaceId ?? null,
      sessionId: actor.sessionId ?? null,
      ...(factOrigin ? { origin: factOrigin } : {}),
      data: keys,
      delivery: "full",
    });
    return { row, owed };
  });
  await committed.afterCommit();
  await dispatchOwed(committed.result.owed);
  return committed.result.row;
}

/**
 * Delete a relation and owe its `relation.delete` fact, then deliver it.
 * `ownerUserId` is the edge's owner (the repository deletes by id and owner).
 */
export async function deleteRelationOwing(
  edge: {
    id: string;
    ownerUserId: string;
    type: string;
    sourceEntityId?: string | null;
    targetEntityId?: string | null;
    workspaceId?: string | null;
  },
  actor: RelationFactActor
): Promise<void> {
  const database = await getDb();
  const fact = { id: randomUUID(), at: new Date() };
  const keys = edgeKeys(edge);
  const factOrigin = await originOf(actor);
  const committed = await commitEntityWrite(database, async (tx, events) => {
    await new RelationRepository(
      tx,
      relationEcho(events, "relation.delete.completed", fact, keys)
    ).delete(edge.id, edge.ownerUserId);
    return oweEvent(tx, {
      id: fact.id,
      at: fact.at,
      subjectType: "relation",
      action: "delete",
      subjectId: edge.id,
      userId: actor.actingUserId,
      agentUserId: actor.agentUserId ?? null,
      workspaceId: edge.workspaceId ?? null,
      sessionId: actor.sessionId ?? null,
      ...(factOrigin ? { origin: factOrigin } : {}),
      data: keys,
      delivery: "full",
    });
  });
  await committed.afterCommit();
  await dispatchOwed(committed.result);
}
