/**
 * Materializer Worker
 *
 * Handles proposal-approved materializations where the router is not in
 * the call path. When a proposal is approved, the approval flow emits a
 * ".validated" event → the materialization hook enqueues a pg-boss job →
 * this worker does the actual DB write and owes its ".completed" fact in the
 * same transaction (`materialize-commit.ts`); the delivery fans it out.
 *
 * Inline auto-approved mutations are handled directly by the router and
 * do NOT go through this worker.
 *
 * Supported subject types:
 * - entity: create, update, delete
 * - entity_facet: attach, update, detach
 * - profile: create, update, delete
 * - relation_def: create
 * - view: create, update, delete
 */

import type PgBoss from "pg-boss";
import {
  applyApprovedStatusMove,
  lifecycleSlugOf,
} from "../utils/lifecycle-move.js";
import { execFileSync } from "child_process";
import { realpathSync, existsSync } from "fs";
import { resolve as resolvePath } from "path";
import {
  getDb,
  EntityRepository,
  EntityBodyService,
  ViewRepository,
  ProfileRepository,
  isProfileKindTwinError,
  isUnfiledAskDefinitionError,
  unfiledAskAfterApprovalSentence,
  RelationDefRepository,
  FacetRepository,
  type ProfileScope,
  db as sharedDb,
  eventRepository,
  createHtmlPage,
  drizzleSql,
  and,
  eq,
  storedVersionValues,
  uploadDocumentVersionSnapshot,
  links,
  type LinkEndpointType,
  type LinkType,
  linkEntityToProject,
  resolveProjectPlacement,
  stampProvenance,
  storedSessionSource,
  proposalProjectExplicitOnly,
  EXPOSURE_GRANT_RELATION_TYPE,
} from "@synap/database";
import {
  entities,
  profiles,
  views,
  documents,
  documentVersions,
  cellInstances,
  proposals,
  ProposalStatus,
  relations,
  projectMembers,
} from "@synap/database/schema";
import { config, createLogger } from "@synap-core/core";
import { redactSecrets } from "@synap/shared-utils";
import {
  commandPolicyRefusal,
  isPodShellAllowed,
} from "@synap/governance-policy";
import { isRelationDependencyType } from "@synap-core/types/connections";
import { boardWithoutRecordCopies } from "@synap-core/types/whiteboard";
import { isProposalUndecided } from "@synap-core/types/proposals/attention";
import { commitApprovedOf, type CommitApproved } from "./materialize-commit.js";
import {
  resolveMaterializedEntityWorkspaceId,
  resolveMaterializedEntityHomeWorkspaceId,
  resolveMaterializedFacetWorkspaceId,
  resolveMaterializedRelationWorkspaceId,
} from "./materialize-placement.js";
import {
  APPROVED_REQUEST_INCOMPLETE_SENTENCE,
  APPROVED_REQUEST_UNKNOWN_SENTENCE,
  APPROVED_WRITE_FAILED_SENTENCE,
  NothingWrittenError,
  recordAppliedApprovalFailure,
} from "../utils/applied-approval-failure.js";

const logger = createLogger({ module: "materializer" });

export interface MaterializePayload {
  /** The event ID that triggered this materialization */
  eventId: string;
  /** Event type e.g. "entity.create.validated" */
  eventType: string;
  /** Subject type */
  subjectType: string;
  /** Action */
  action: string;
  /** Subject ID (entity ID, profile ID, etc.) */
  subjectId: string;
  /** User who triggered the action */
  userId: string;
  /** Workspace ID */
  workspaceId?: string;
  /** Correlation ID for event chain tracing */
  correlationId?: string;
  /** Full event data payload */
  data: Record<string, unknown>;
}

/** The job, with its try when the worker reads it (`includeMetadata`). */
type MaterializeJob = PgBoss.Job<MaterializePayload> &
  Partial<Pick<PgBoss.JobWithMetadata, "retryCount" | "retryLimit">>;

/** This worker has no write for that action. */
const unknownAction = (subject: string, action: string) =>
  new NothingWrittenError(
    `No write for '${subject}/${action}'`,
    APPROVED_REQUEST_UNKNOWN_SENTENCE,
    "unknown"
  );

/** The request lacks what its write needs. */
const incomplete = (what: string) =>
  new NothingWrittenError(
    `The request is missing ${what}`,
    APPROVED_REQUEST_INCOMPLETE_SENTENCE,
    "validation"
  );

/**
 * Handle materialization of a proposal-approved validated event.
 *
 * Every way it can end without the write is told on the request
 * (`recordAppliedApprovalFailure`), once: a skip at once, a failed write after
 * its last try.
 */
export async function handleMaterialize(job: MaterializeJob): Promise<void> {
  const {
    eventType,
    subjectType,
    action,
    subjectId,
    userId,
    correlationId,
    data,
  } = job.data;

  // ── SECURITY GATE ────────────────────────────────────────────────────────
  // This worker executes privileged writes (entity/profile/view/workspace
  // membership) and, via the `command` branch, `/bin/sh -c` on the pod host.
  // Its authority comes ENTIRELY from an approved proposal — the file header
  // has always claimed that, but nothing enforced it: the job payload was
  // trusted as-is, so anyone able to append a `*.validated` event could
  // materialize arbitrary writes with a workspaceId of their choosing.
  //
  // The proposal is now the single source of authority. We re-read it here
  // rather than trusting the payload's copies, because the payload travelled
  // through an append-only event whose type was never authenticated.
  // pg-boss tries again while `retryCount < retryLimit`.
  const lastTry =
    job.retryCount === undefined ||
    job.retryLimit === undefined ||
    job.retryCount >= job.retryLimit;
  const sourceProposalId = data.sourceProposalId;
  if (typeof sourceProposalId !== "string" || !sourceProposalId) {
    logger.error(
      { eventType, subjectType, action, subjectId, correlationId },
      "REFUSED materialization: no sourceProposalId. A materialize job may " +
        "only originate from an approved proposal."
    );
    return;
  }

  const proposal = await sharedDb.query.proposals.findFirst({
    where: eq(proposals.id, sourceProposalId),
    columns: {
      id: true,
      status: true,
      workspaceId: true,
      agentUserId: true,
      sessionId: true,
      data: true,
    },
  });

  if (!proposal) {
    logger.error(
      { sourceProposalId, eventType, subjectId },
      "REFUSED materialization: sourceProposalId does not resolve to a proposal."
    );
    return;
  }

  // Both APPROVED (human-reviewed) and AUTO_APPROVED (policy-approved) are
  // legitimate. Anything else — pending, rejected, superseded — is not.
  if (
    proposal.status !== ProposalStatus.APPROVED &&
    proposal.status !== ProposalStatus.AUTO_APPROVED
  ) {
    // The job is queued just before the yes is noted, so an early worker can
    // still read the request undecided: it looks again, and never writes.
    if (!lastTry && isProposalUndecided(proposal.status)) {
      throw new Error("The request is not approved yet");
    }
    logger.error(
      { sourceProposalId, status: proposal.status, eventType, subjectId },
      "REFUSED materialization: proposal is not approved."
    );
    return;
  }

  // The yes names the event it handed over (the catch-all executor). A job of
  // another event belongs to an earlier try of the same yes, and may hold an
  // older text: the later job makes the change, once.
  const handedOver = (proposal.data as { validatedEventId?: unknown } | null)
    ?.validatedEventId;
  if (typeof handedOver === "string" && handedOver !== job.data.eventId) {
    logger.info(
      { sourceProposalId, eventId: job.data.eventId, handedOver },
      "Materialize job of an earlier approval: left to the later one"
    );
    return;
  }

  // Derive the workspace from the PROPOSAL, never from the job payload. This
  // is the same rule the access layer applies to every other write: gate on
  // the loaded row's workspaceId, never a request-supplied one.
  const workspaceId = proposal.workspaceId ?? undefined;

  logger.info(
    {
      eventType,
      subjectType,
      action,
      subjectId,
      correlationId,
      sourceProposalId,
    },
    "Materializing proposal-approved event"
  );

  const commit = commitApprovedOf({
    eventId: job.data.eventId,
    subjectType,
    action,
    subjectId,
    userId,
    workspaceId: workspaceId ?? null,
    // A playbook's automations hear of the record its session produced.
    sessionId: subjectType === "entity" ? (proposal.sessionId ?? null) : null,
    correlationId,
    data,
  });

  try {
    switch (subjectType) {
      case "entity":
        await materializeEntity(
          commit,
          action,
          subjectId,
          userId,
          workspaceId,
          data,
          proposal.agentUserId ?? null
        );
        break;
      // "facet" = the governance targetType (what the */* catch-all executor
      // emits as `facet.<action>.validated`); "entity_facet" = the audit/event
      // subjectType. Both spellings land here so neither path can silently
      // no-op into the default branch.
      case "facet":
      case "entity_facet":
        await materializeEntityFacet(
          commit,
          action,
          subjectId,
          userId,
          workspaceId,
          data,
          proposal.agentUserId ?? null
        );
        break;
      case "profile":
        await materializeProfile(
          commit,
          action,
          subjectId,
          userId,
          workspaceId,
          data,
          proposal.agentUserId ?? null
        );
        break;
      case "relation_def":
        await materializeRelationDef(
          commit,
          action,
          subjectId,
          userId,
          workspaceId,
          data
        );
        break;
      case "view":
        await materializeView(
          commit,
          action,
          subjectId,
          userId,
          workspaceId,
          data
        );
        break;
      case "command":
        await materializeCommand(
          commit,
          action,
          subjectId,
          userId,
          data,
          correlationId
        );
        break;
      case "cell":
        await materializeCell(
          commit,
          action,
          subjectId,
          userId,
          workspaceId,
          data
        );
        break;
      case "link":
        await materializeLink(commit, action, workspaceId, data);
        break;
      case "relation":
        await materializeRelation(commit, action, userId, workspaceId, data);
        break;
      case "projectMember":
        await materializeProjectMember(commit, action, data);
        break;
      case "whiteboard":
        // A whiteboard write is applied by its approve executor
        // (api routers/proposals/executors/whiteboard.ts, through the place
        // door's realtime write), never here: this worker cannot reach the
        // board. Nothing emits `whiteboard.*.validated` any more (the catch-all
        // executor no longer hands whiteboards to this worker), so a stray job
        // is refused loudly and ONCE: a throw would retry a write that can never
        // succeed here and dead-letter it.
        logger.error(
          { subjectType, action, subjectId, correlationId },
          "REFUSED materialization: a whiteboard write is applied by its approve executor (api routers/proposals/executors/whiteboard.ts), not this worker."
        );
        return;
      default:
        // A yes that is only noted (`ACKNOWLEDGED_NOOP_KEYS`, the api's catch-all
        // executor) comes by here too: nothing to write, so nothing failed.
        logger.warn(
          { subjectType },
          "Unknown subject type for materialization"
        );
        return;
    }
  } catch (error) {
    // An agent's body holding an unfiled question definition is refused by
    // the body door (`ask-definition-guard.ts`): it can never succeed on a
    // retry, so it is refused loudly and ONCE (a throw would retry it into
    // the dead-letter queue), and nothing is announced as completed.
    if (isUnfiledAskDefinitionError(error)) {
      logger.error(
        { err: error, eventType, subjectId, correlationId },
        "REFUSED materialization: the body holds a question definition that was never filed; nothing was written."
      );
      // The person sees it: the approved request is recorded FAILED through
      // the shared recorder (the fault, `approval_failed` with the person's
      // sentence, the hand-back to whoever fixes it, the owner told: nobody
      // saw this fail). The words can never be written as they are: a
      // `validation` failure, which no retry changes. Never throws.
      await recordAppliedApprovalFailure({
        proposalId: proposal.id,
        err: error,
        sentence: unfiledAskAfterApprovalSentence(),
        errorClass: "validation",
      });
      return;
    }
    if (error instanceof NothingWrittenError) {
      logger.error(
        { err: error, eventType, subjectId, correlationId },
        "REFUSED materialization: nothing was written"
      );
      await recordAppliedApprovalFailure({
        proposalId: proposal.id,
        err: error,
        sentence: error.sentence,
        errorClass: error.errorClass,
      });
      return;
    }
    logger.error(
      { err: error, eventType, subjectId, lastTry },
      "Materialization failed"
    );
    if (lastTry) {
      await recordAppliedApprovalFailure({
        proposalId: proposal.id,
        err: error,
        sentence: APPROVED_WRITE_FAILED_SENTENCE,
      });
    }
    throw error; // Let pg-boss retry the WRITE (idempotency-guarded above)
  }

  logger.info(
    { eventType, subjectId, correlationId },
    "Materialization completed"
  );
}

/**
 * Materialize an entity operation from a proposal-approved event.
 */
async function materializeEntity(
  commit: CommitApproved,
  action: string,
  subjectId: string,
  userId: string,
  workspaceId: string | undefined,
  data: Record<string, unknown>,
  /** The APPROVED proposal row's `agent_user_id` — the authoritative author.
   * The `.validated` event carries the agent on its column, not in `data`. */
  proposalAgentUserId: string | null
): Promise<void> {
  const database = await getDb();
  const entityBodyService = new EntityBodyService(database, eventRepository);

  if (action === "create") {
    // Idempotency: check if entity already exists
    const existing = await sharedDb.query.entities.findFirst({
      where: eq(entities.id, subjectId),
      columns: { id: true },
    });
    if (existing) {
      logger.warn(
        { subjectId },
        "Entity already exists, skipping materialization"
      );
      return;
    }

    // I3 (resolve-early-and-persist): land where the create door already
    // resolved (`data.resolvedWorkspaceId`), never re-derived from the ambient
    // workspace. See resolveMaterializedEntityWorkspaceId for the compat rules.
    const entityWorkspaceId = resolveMaterializedEntityWorkspaceId(
      data,
      workspaceId
    );
    // …and the space a pod-wide row was filed for (0355), persisted beside it.
    const entityHomeWorkspaceId = resolveMaterializedEntityHomeWorkspaceId(
      data,
      entityWorkspaceId
    );
    const profileSlug = data.profileSlug as string;
    const rawContent = (data.content as string | undefined) || undefined;
    const baseProperties =
      (data.properties as Record<string, unknown>) || undefined;

    // Content routing via the canonical body door (EntityBodyService) — the same
    // heuristic every other writer uses: long-form → a versioned document
    // (storage row + v1 snapshot, linked via documentId); short → inline
    // properties.content. The service lives in @synap/database precisely so this
    // worker (which cannot import @synap/api) shares the ONE implementation. The
    // document is scoped to the entity's workspace so a workspace purge reclaims
    // both. NOTE: like the old inline block, this path does NOT emit the document
    // Typesense side-effect (unchanged). A storage or row failure folds back to
    // inline inside the service (previously it threw the job) — content is never
    // lost and the proposal no longer gets stuck; a minor, strictly-safer nuance.
    // One refusal is NOT folded back: an agent's body holding an unfiled
    // question definition throws `UnfiledAskDefinitionError`, refused once by
    // the catch around the switch above (never retried).
    let documentId: string | undefined =
      (data.documentId as string) || undefined;
    let properties = baseProperties;

    if (rawContent) {
      const body = await entityBodyService.setBody({
        entityId: subjectId,
        userId,
        workspaceId: entityWorkspaceId ?? null,
        title: (data.title as string) || undefined,
        // Provenance (Wave B3): proposal-materialized document — pass the worker's
        // stampProvenance verbatim (the ProvenanceStamp shape is a BodyProvenance).
        provenance: stampProvenance({
          userId,
          agentUserId: proposalAgentUserId ?? undefined,
          sourceProposalId: (data.sourceProposalId as string) || undefined,
          correlationId: (data.correlationId as string) || undefined,
        }),
        text: rawContent,
      });
      if (body.documentId) {
        documentId = body.documentId;
      } else if (body.inlineContent !== undefined) {
        // Short content stays inline on the entity.
        properties = { ...(baseProperties ?? {}), content: body.inlineContent };
      }
    }

    // The entity→document link is one-directional (entity.documentId →
    // documents.id); documents has no entityId column.
    await commit(async (tx, echo) => {
      await new EntityRepository(tx, eventRepository).create(
        {
          // Pin the row id to the event subject so (a) revert can delete it by
          // proposal.targetId and (b) the idempotency guard above (findFirst by
          // subjectId) matches on a pg-boss retry. Without this the DB mints a
          // fresh uuid and both break — orphan-on-revert + duplicate-on-retry.
          id: subjectId,
          workspaceId: entityWorkspaceId ?? undefined,
          homeWorkspaceId: entityHomeWorkspaceId,
          userId,
          title: (data.title as string) || undefined,
          preview:
            (data.description as string) ||
            (data.preview as string) ||
            undefined,
          documentId,
          properties,
          profileSlug,
          // Provenance (Wave B3): proposal-materialized write — stamp who/what
          // authored it from the proposal envelope (carried on the .validated event:
          // agentUserId/correlationId/sourceProposalId). sourceProposalId is set
          // here (materialized-from-proposal path) per the C2 decision.
          ...stampProvenance({
            userId,
            agentUserId: proposalAgentUserId ?? undefined,
            sourceProposalId: (data.sourceProposalId as string) || undefined,
            correlationId: (data.correlationId as string) || undefined,
          }),
        },
        userId,
        echo
      );
    });

    // Provenance: if this entity was produced inside a focus session, record
    // `session --produced--> entity`. The proposal carries `session_id` (set by
    // the channel when an active focus session owns the message); we resolve it
    // here — the single chokepoint every approve path flows through — so the
    // session room's Deliverable surface populates BY CONSTRUCTION, not only
    // when a BYOA agent explicitly calls POST /runs/:runId/capture.
    await linkSessionProduced(
      database,
      data.sourceProposalId as string | undefined,
      subjectId,
      entityWorkspaceId,
      userId
    );
  } else if (action === "update") {
    const entityId = (data.id as string) || subjectId;
    // An approved update carrying the kind's lifecycle key MOVES it (the one
    // status write + event); the rest is a plain update.
    let properties: Record<string, unknown> | undefined =
      (data.properties as Record<string, unknown>) || undefined;
    const lifecycleSlug = properties
      ? await lifecycleSlugOf(entityId, workspaceId ?? null)
      : null;
    if (properties && lifecycleSlug && lifecycleSlug in properties) {
      const { [lifecycleSlug]: to, ...rest } = properties;
      properties = Object.keys(rest).length > 0 ? rest : undefined;
      if (typeof to === "string" && to !== "") {
        await applyApprovedStatusMove({
          entityId,
          to,
          userId,
          workspaceId: workspaceId ?? null,
          proposalId: (data.sourceProposalId as string) || null,
        });
      }
    }
    // The fact also says the kind, which the request need not name: a rule about
    // one kind of thing filters on it.
    const factData = { ...data };
    await commit(async (tx, echo) => {
      const written = await new EntityRepository(tx, eventRepository).update(
        entityId,
        {
          title: (data.title as string) || undefined,
          preview:
            (data.description as string) ||
            (data.preview as string) ||
            undefined,
          documentId: data.documentId as string | undefined,
          properties,
          // Thread the materializing workspace's lens for validation/indexing.
          // Materialization runs from the workspace that emitted the event.
          workspaceId: workspaceId ?? null,
        },
        userId,
        echo
      );
      if (written?.type) factData.profileSlug = written.type;
    }, factData);
  } else if (action === "delete") {
    const entityId = (data.id as string) || subjectId;
    // This is a HARD delete (EntityRepository.delete removes the row). Reclaim
    // the entity's body document + its storage objects FIRST — otherwise the
    // documents row + MinIO/version blobs orphan permanently (bug B1). Resolves
    // documentId from the still-present entity; best-effort so a cleanup miss
    // never blocks the delete. (Soft/reversible deletes go through the tRPC
    // door and deliberately KEEP the document for restore.)
    await entityBodyService.deleteBody({ entityId }).catch(() => {});
    const factData = { ...data };
    await commit(async (tx, echo) => {
      // The repository deletes the person's own record and says nothing when
      // there is none.
      const own = await tx.query.entities.findFirst({
        where: and(eq(entities.id, entityId), eq(entities.userId, userId)),
        columns: { id: true, type: true },
      });
      if (!own) return false;
      // As for an update: the request need not name the kind.
      if (own.type) factData.profileSlug = own.type;
      await new EntityRepository(tx, eventRepository).delete(
        entityId,
        userId,
        {},
        echo
      );
      return undefined;
    }, factData);
  }
}

/**
 * Materialize an entity_facet operation (Kind + Facets, Wave 1B) from a
 * proposal-approved event.
 *
 * Unlike `materializeEntity`, no manual idempotency findFirst-then-skip guard
 * is needed for `attach`: `FacetRepository.attach()` is already idempotent —
 * it catches the unique-constraint violation (same entity/profile/
 * contextEntityId/workspaceId) and returns the existing live row instead of
 * throwing, so a pg-boss retry of the same job is a safe no-op by construction.
 * `update`/`detach` target an EXISTING facet by id (the facet was already
 * created at attach time, so `subjectId`/`data.id` is that real facet id —
 * unlike entity.create, there is no id-pinning concern here).
 */
async function materializeEntityFacet(
  commit: CommitApproved,
  action: string,
  subjectId: string,
  userId: string,
  workspaceId: string | undefined,
  data: Record<string, unknown>,
  /** The APPROVED proposal row's `agent_user_id` (see materializeEntity). */
  proposalAgentUserId: string | null
): Promise<void> {
  const facetRepo = new FacetRepository(await getDb(), eventRepository);

  if (action === "attach") {
    // The repository owes `entity_facet.attach` with each new role, for every
    // door, so this job owes nothing more.
    await facetRepo.attach(
      {
        entityId: data.entityId as string,
        profileId: (data.profileId as string) || undefined,
        profileSlug: (data.profileSlug as string) || undefined,
        userId,
        // I3: land where the attachFacet door resolved the facet lens (follows
        // the parent entity — may be an explicit null for a pod-wide parent),
        // never re-pinned to the ambient governance workspace. See
        // resolveMaterializedFacetWorkspaceId for the compat rules.
        workspaceId: resolveMaterializedFacetWorkspaceId(data, workspaceId),
        contextEntityId: (data.contextEntityId as string) || null,
        status: (data.status as string) || undefined,
        properties: (data.properties as Record<string, unknown>) || undefined,
        // Provenance (mirrors materializeEntity): stamp who/what authored the
        // write from the proposal envelope carried on the .validated event.
        ...stampProvenance({
          userId,
          agentUserId: proposalAgentUserId ?? undefined,
          sourceProposalId: (data.sourceProposalId as string) || undefined,
          correlationId: (data.correlationId as string) || undefined,
        }),
      },
      userId
    );
  } else if (action === "update") {
    const facetId = (data.id as string) || subjectId;
    // An approved facet update carrying a status MOVES the role's status
    // through the one write when the role declares a lifecycle.
    let facetStatus = (data.status as string) || undefined;
    if (facetStatus) {
      const facetRow = await facetRepo.getById(facetId);
      const moved = facetRow
        ? await applyApprovedStatusMove({
            entityId: facetRow.entityId,
            facetId,
            to: facetStatus,
            userId,
            workspaceId: facetRow.workspaceId ?? null,
            proposalId: (data.sourceProposalId as string) || null,
          })
        : null;
      if (moved) facetStatus = undefined;
    }
    await commit(async (tx, echo) => {
      await new FacetRepository(tx, eventRepository).update(
        facetId,
        {
          status: facetStatus,
          properties: (data.properties as Record<string, unknown>) || undefined,
          // A facet UPDATE only re-homes when the caller passed an explicit
          // workspaceId (the inline door does `input.workspaceId ?? undefined`);
          // absent/null means "leave the lens as-is". Mirror that here — do NOT
          // fall back to the ambient `workspaceId`, which would silently re-pin the
          // facet on the proposal-gated path (the four-door bug, update flavour).
          workspaceId: (data.workspaceId as string) || undefined,
        },
        userId,
        userId,
        echo
      );
    });
  } else if (action === "detach") {
    const facetId = (data.id as string) || subjectId;
    await commit(async (tx) => {
      const repo = new FacetRepository(tx, eventRepository);
      const facet = await repo.getById(facetId);
      if (facet?.userId !== userId) return false;
      await repo.detach(facetId, userId);
      return undefined;
    });
  } else {
    throw unknownAction("facet", action);
  }
}

/**
 * Materialize a profile operation from a proposal-approved event.
 */
async function materializeProfile(
  commit: CommitApproved,
  action: string,
  subjectId: string,
  userId: string,
  workspaceId: string | undefined,
  data: Record<string, unknown>,
  /** The APPROVED proposal row's `agent_user_id` — the authoritative author.
   * The `.validated` event carries the agent on its column, not in `data`. */
  proposalAgentUserId: string | null
): Promise<void> {
  if (action === "create") {
    // Idempotency: check if profile already exists
    const existing = await sharedDb.query.profiles.findFirst({
      where: eq(profiles.id, subjectId),
      columns: { id: true },
    });
    if (existing) {
      logger.warn(
        { subjectId },
        "Profile already exists, skipping materialization"
      );
      return;
    }

    const scope = (data.scope as string) || "workspace";
    let profileUserId: string | undefined;
    let profileWorkspaceId: string | undefined;

    if (scope === "system") {
      profileUserId = undefined;
      profileWorkspaceId = undefined;
    } else if (scope === "workspace") {
      profileWorkspaceId = workspaceId;
    } else if (scope === "shared") {
      profileWorkspaceId = workspaceId;
    } else if (scope === "user") {
      profileUserId = userId;
    }

    await commit(async (tx) => {
      await new ProfileRepository(tx)
        .create({
          id: subjectId,
          slug: data.slug as string,
          // Provenance (0263): a proposal-approved event. Agent-authored iff the
          // approved PROPOSAL row names an agent — never the event `data`, which
          // the catch-all emitter does not populate with the agent (R4).
          origin: proposalAgentUserId ? "agent" : "authored",
          displayName: (data.displayName as string) || (data.slug as string),
          parentProfileId: (data.parentProfileId as string) || undefined,
          uiHints: (data.uiHints as Record<string, unknown>) || undefined,
          defaultValues:
            (data.defaultValues as Record<string, unknown>) || undefined,
          scope: scope as ProfileScope,
          // Pass through `undefined` when unspecified — do NOT default to
          // "workspace" here. `ProfileRepository.resolveEntityScope()` is the one
          // door that resolves the doctrine default from `profileKind` (kind ⇒ pod,
          // role ⇒ workspace). Forcing "workspace" at this call site silently
          // bypassed it and made every materialized kind workspace-scoped.
          entityScope: (data.entityScope as "pod" | "workspace") || undefined,
          profileKind: (data.profileKind as "kind" | "role") || "kind",
          applicableKinds: Array.isArray(data.applicableKinds)
            ? data.applicableKinds.filter(
                (value): value is string => typeof value === "string"
              )
            : undefined,
          userId: profileUserId,
          workspaceId: profileWorkspaceId,
        })
        .catch((err: unknown) => {
          // The kind-twin floor refused it: the pod already holds this slug as a
          // pod-wide kind. It can never become valid by retrying.
          if (!isProfileKindTwinError(err)) throw err;
          throw new NothingWrittenError(
            `The kind '${err.slug}' exists already (${err.holder.id})`,
            "This was approved, but no kind was made: this pod already has a kind with this name.",
            "conflict"
          );
        });
    });
  } else if (action === "update") {
    await commit(async (tx) => {
      await new ProfileRepository(tx).update(subjectId, {
        displayName: (data.displayName as string) || undefined,
        parentProfileId: data.parentProfileId as string | undefined,
        uiHints: (data.uiHints as Record<string, unknown>) || undefined,
      });
    });
  } else if (action === "delete") {
    await commit(async (tx) => {
      await new ProfileRepository(tx).delete(subjectId);
    });
  }
}

async function materializeRelationDef(
  commit: CommitApproved,
  action: string,
  subjectId: string,
  userId: string,
  workspaceId: string | undefined,
  data: Record<string, unknown>
): Promise<void> {
  if (action !== "create") throw unknownAction("relation_def", action);
  if (!workspaceId) throw incomplete("its space");
  await commit(async (tx) => {
    const def = await new RelationDefRepository(tx).create({
      id: subjectId,
      slug: data.slug as string,
      displayName: (data.displayName as string) || (data.slug as string),
      description: data.description as string | undefined,
      workspaceId,
      userId,
      uiHints: (data.uiHints as Record<string, unknown>) || undefined,
      isDirectional:
        typeof data.isDirectional === "boolean"
          ? data.isDirectional
          : undefined,
    });
    // A slug the space already defines is updated in place, under its own id.
    return def.id;
  });
}

/**
 * Materialize a view operation from a proposal-approved event.
 */
async function materializeView(
  commit: CommitApproved,
  action: string,
  subjectId: string,
  userId: string,
  workspaceId: string | undefined,
  data: Record<string, unknown>
): Promise<void> {
  if (action === "create") {
    // Idempotency: check if view already exists
    const existing = await sharedDb.query.views.findFirst({
      where: eq(views.id, subjectId),
      columns: { id: true },
    });
    if (existing) {
      logger.warn(
        { subjectId },
        "View already exists, skipping materialization"
      );
      return;
    }

    const viewType = (data.type as string) || "list";

    // Create document + storage if content is provided
    let documentId = data.documentId as string | undefined;
    if (!documentId && data.initialContent) {
      const { storage } = await import("@synap/storage");
      const { createHash } = await import("crypto");
      // IDEMPOTENCY: derive DETERMINISTIC doc + version ids from the view id so a
      // retry (e.g. crash after the doc insert but before the view insert) reuses
      // the same ids — onConflictDoNothing then no-ops instead of orphaning a
      // second document + storage object. (documents.id is a uuid column; Postgres
      // accepts any 32-hex value, so a hash-derived id is valid even if not RFC v4.)
      const deterministicId = (seed: string) => {
        const h = createHash("sha256").update(seed).digest("hex");
        return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
      };

      const docId = deterministicId(`view-doc:${subjectId}`);
      const contentStr = JSON.stringify(
        boardWithoutRecordCopies(data.initialContent)
      );
      const contentBuffer = Buffer.from(contentStr, "utf-8");
      const ext = viewType === "whiteboard" ? "json" : "json";
      const storageKey = storage.buildPath(userId, viewType, docId, ext);
      // Re-uploading the same deterministic key on retry overwrites in place.
      const uploadResult = await storage.upload(storageKey, contentBuffer, {
        contentType: "application/json",
      });

      const versionId = deterministicId(`view-docver:${subjectId}`);
      const snapshot = await uploadDocumentVersionSnapshot({
        userId,
        documentId: docId,
        versionId,
        documentType: viewType,
        mimeType: "application/json",
        content: contentStr,
      });

      await sharedDb
        .insert(documents)
        .values({
          id: docId,
          userId,
          workspaceId: workspaceId ?? "",
          type: viewType,
          title: (data.name as string) || "Untitled",
          storageUrl: uploadResult.url,
          storageKey: uploadResult.path,
          size: uploadResult.size,
          mimeType: "application/json",
          currentVersion: 1,
          lastSavedVersion: 1,
        })
        .onConflictDoNothing();

      await sharedDb
        .insert(documentVersions)
        .values({
          id: versionId,
          documentId: docId,
          version: 1,
          ...storedVersionValues(snapshot),
          author: "user",
          authorId: userId,
          message: "Initial version",
        })
        .onConflictDoNothing();

      documentId = docId;
    }

    await commit(async (tx, echo) => {
      await new ViewRepository(tx, eventRepository).create(
        {
          id: subjectId,
          type: viewType,
          name: (data.name as string) || "Untitled",
          description: (data.description as string) || undefined,
          documentId,
          workspaceId: workspaceId || "",
          userId,
          scopeProfileIds: (data.scopeProfileIds as string[]) || undefined,
          scopeMode: (data.scopeMode as "explicit" | "observed") || "explicit",
          query: (data.query as Record<string, unknown>) || {},
          config: (data.config as Record<string, unknown>) || {},
          embeddedViewIds: (data.embeddedViewIds as string[]) || [],
          metadata: {
            entityCount: 0,
            createdBy: userId,
            ...((data.metadata as Record<string, unknown>) || {}),
          },
        },
        userId,
        echo
      );
    });
  } else if (action === "update") {
    await commit(async (tx, echo) => {
      await new ViewRepository(tx, eventRepository).update(
        subjectId,
        {
          name: (data.name as string) || undefined,
          description: (data.description as string) || undefined,
          config: (data.config as Record<string, unknown>) || undefined,
          query: (data.query as Record<string, unknown>) || undefined,
        },
        userId,
        echo
      );
    });
  } else if (action === "delete") {
    // Idempotency, as `create` above: a row already gone is done, not a
    // failure. A retry after the delete committed, or a view deleted through
    // its own door since the approval (a project's board, deleted by its
    // project's admin whoever owns the row: `views.delete`), would otherwise
    // throw ViewNotFoundError and be retried into the dead-letter queue.
    const existing = await sharedDb.query.views.findFirst({
      where: eq(views.id, subjectId),
      columns: { id: true },
    });
    if (!existing) {
      logger.warn({ subjectId }, "View already deleted, nothing to delete");
      return;
    }
    await commit((tx, echo) =>
      new ViewRepository(tx, eventRepository).delete(
        subjectId,
        userId,
        userId,
        echo
      )
    );
  }
}

/**
 * Materialize a cell operation from a proposal-approved event.
 *
 * The proposal data payload carries everything written by the REST route into
 * checkPermissionOrPropose({ data: { cellType, name, html?, userId, workspaceId, ... } }).
 * An `html` payload is a `cell/create` proposal filed before the ONE HTML
 * write door (27 Nov 2026; the cell routes now file the page as a
 * `document/create` proposal that places its cell on approval): its page is
 * written by the HTML page door (`createHtmlPage`: checked, `type: "html"`)
 * and the cell is a placement pointing at it. For generic cells only a
 * cell_instances row is inserted.
 */
async function materializeCell(
  commit: CommitApproved,
  action: string,
  subjectId: string,
  userId: string,
  workspaceId: string | undefined,
  data: Record<string, unknown>
): Promise<void> {
  if (action !== "create") {
    throw unknownAction("cell", action);
  }

  // Idempotency: skip if the cell already exists (pg-boss may retry the job)
  const existing = await sharedDb.query.cellInstances.findFirst({
    where: eq(cellInstances.id, subjectId),
    columns: { id: true },
  });
  if (existing) {
    logger.warn(
      { subjectId },
      "Cell instance already exists, skipping materialization"
    );
    return;
  }

  const cellType = (data.cellType as string) || "html-embed";
  const name = data.name as string | undefined;
  const effectiveUserId = (data.userId as string) || userId;
  const effectiveWorkspaceId =
    (data.workspaceId as string) || workspaceId || "";
  const agentUserId = data.agentUserId as string | undefined;
  const html = data.html as string | undefined;

  // A legacy html-embed proposal: the page through the HTML page door, then
  // the cell points at it (in its props too: a placement holds no content).
  let sourceDocumentId: string | undefined =
    (data.sourceDocumentId as string) || undefined;
  let config = (data.config as Record<string, unknown>) ?? {};

  if (cellType === "html-embed" && html && !sourceDocumentId) {
    const { id: documentId } = await createHtmlPage(sharedDb, eventRepository, {
      ownerUserId: effectiveUserId,
      workspaceId: effectiveWorkspaceId || null,
      title: name ?? "HTML Cell",
      content: html,
      provenance: agentUserId
        ? { createdByKind: "ai_agent", agentUserId }
        : { createdByKind: "human" },
    });

    sourceDocumentId = documentId;
    config = { ...config, sourceDocumentId: documentId };
  }

  await commit(async (tx) => {
    const [made] = await tx
      .insert(cellInstances)
      .values({
        id: subjectId,
        workspaceId: effectiveWorkspaceId,
        userId: effectiveUserId,
        cellType,
        config,
        name,
        isTemplate: (data.isTemplate as boolean) ?? false,
        sourceDocumentId,
        createdByKind: agentUserId ? "agent" : "user",
        trustLevel: agentUserId ? "generated" : "trusted",
      })
      .onConflictDoNothing()
      .returning({ id: cellInstances.id });
    return made ? undefined : false;
  });

  logger.info(
    { subjectId, cellType, sourceDocumentId },
    "Cell instance materialized"
  );
}

/**
 * Materialize an approved `link.create` proposal — insert the edge into the
 * `links` config/runtime graph. Closes the loop for the bridge write path
 * (`POST /api/hub/links`): in agent workspaces `link.create` routes to a
 * proposal, and without this case the approval would flip APPROVED while the
 * edge was silently never written. Idempotent (the unique-edge index +
 * onConflictDoNothing) so a retried job can't error or duplicate.
 */
/**
 * Stamp the two scope facts a materialized entity inherits from its proposal:
 *
 *  1. PROVENANCE — `session --produced--> entity` (links table) when the proposal
 *     belongs to a focus session. Powers the session room's Deliverable surface.
 *  2. MEMBERSHIP — `entity --belongs_to_project--> project` (relations table) so
 *     the project lens (`projectLensWhere`) is not hollow. The project is resolved
 *     with the same priority the lens-context is written: the proposal's explicit
 *     `project_id` (active lens / surface override) first, then the producing
 *     session's `projectId` (provenance fallback).
 *
 * This is the WRITE seam that mirrors how `workspace_id` is stamped on the entity
 * row — membership is a graph edge, so it is stamped here instead of as a column.
 * No-op when neither a session nor a project is present (the common case).
 * Idempotent (links unique-edge index + relations_belongs_to_project_unique +
 * onConflictDoNothing), so a pg-boss retry can neither error nor duplicate.
 */
async function linkSessionProduced(
  db: Awaited<ReturnType<typeof getDb>>,
  sourceProposalId: string | undefined,
  entityId: string,
  workspaceId: string | null | undefined,
  userId: string
): Promise<void> {
  if (!sourceProposalId) return;
  const proposal = await sharedDb.query.proposals.findFirst({
    where: eq(proposals.id, sourceProposalId),
    columns: { sessionId: true, projectId: true, data: true },
  });
  if (!proposal) return;

  // 1. Provenance link (session → produced → entity).
  if (proposal.sessionId) {
    await db
      .insert(links)
      .values({
        workspaceId: workspaceId ?? null,
        fromType: "session" as LinkEndpointType,
        fromId: proposal.sessionId,
        toType: "entity" as LinkEndpointType,
        toId: entityId,
        linkType: "produced" as LinkType,
        metadata: {},
      })
      .onConflictDoNothing();
    logger.info(
      { sessionId: proposal.sessionId, entityId },
      "Linked session --produced--> entity"
    );
  }

  // 2. Project membership (entity → belongs_to_project → project) — resolved
  //    through the ONE deterministic door (explicit proposal.projectId → the
  //    producing session's project). Only DETERMINISTIC context stamps
  //    membership; an AI-guessed project never reaches here.
  const placement = await resolveProjectPlacement(sharedDb, {
    userId,
    explicitProjectId: proposal.projectId,
    sessionId: proposal.sessionId,
    sessionSource: storedSessionSource(proposal.data),
    explicitOnly: proposalProjectExplicitOnly(proposal.data),
  });
  if (placement.projectId) {
    // Report what the DOOR returned, not that we called it. `linkEntityToProject`
    // can REFUSE when the project is gone or invisible; logging success
    // unconditionally makes this operator-facing lane assert a link that never
    // landed — the same false-success the caller-facing receipts had.
    const link = await linkEntityToProject(db, {
      entityId,
      projectId: placement.projectId,
      userId,
      workspaceId: workspaceId ?? null,
    });
    if (link.linked) {
      logger.info(
        { projectId: placement.projectId, entityId, rung: placement.rung },
        "Linked entity --belongs_to_project--> project"
      );
    } else {
      logger.warn(
        {
          projectId: placement.projectId,
          entityId,
          rung: placement.rung,
          reason: link.reason,
        },
        "Project link REFUSED — entity materialized without project membership"
      );
    }
  }
}

async function materializeLink(
  commit: CommitApproved,
  action: string,
  workspaceId: string | undefined,
  data: Record<string, unknown>
): Promise<void> {
  if (action !== "create") {
    throw unknownAction("link", action);
  }
  const fromType = data.fromType as LinkEndpointType | undefined;
  const fromId = data.fromId as string | undefined;
  const toType = data.toType as LinkEndpointType | undefined;
  const toId = data.toId as string | undefined;
  const linkType = data.linkType as LinkType | undefined;
  if (!fromType || !fromId || !toType || !toId || !linkType) {
    throw incomplete("an end of the link, or its type");
  }
  await commit(async (tx) => {
    const [made] = await tx
      .insert(links)
      .values({
        workspaceId: workspaceId ?? null,
        fromType,
        fromId,
        toType,
        toId,
        linkType,
        metadata: (data.metadata as Record<string, unknown>) ?? {},
      })
      .onConflictDoNothing()
      .returning({ id: links.id });
    // The edge is there already: nothing was linked.
    return made ? made.id : false;
  });
  logger.info(
    { fromType, fromId, toType, toId, linkType },
    "Link materialized"
  );
}

/**
 * Materialize an approved `relation/create` proposal (chantier α — the governed
 * path for `exposeToAnchor`'s `visible_to` edge, and any other relation proposal).
 * The authz already happened at proposal-creation (the gated mutation) + human
 * approval; this just writes the approved edge. Idempotent via onConflictDoNothing.
 */
async function materializeRelation(
  commit: CommitApproved,
  action: string,
  userId: string | undefined,
  workspaceId: string | undefined,
  data: Record<string, unknown>
): Promise<void> {
  if (action !== "create") {
    throw unknownAction("relation", action);
  }
  const id = data.id as string | undefined;
  const sourceEntityId = data.sourceEntityId as string | undefined;
  const targetEntityId = data.targetEntityId as string | undefined;
  const type = data.type as string | undefined;
  // `relations.user_id` is NOT NULL — fall back to the job's author when the
  // proposal `data` omits it (the generic relations.create path doesn't stamp a
  // userId). A malformed proposal is refused once.
  const author = (data.userId as string | undefined) ?? userId;
  if (!sourceEntityId || !targetEntityId || !type || !author) {
    throw incomplete("an end of the relation, its type or its author");
  }
  // A generic relation proposal never mints the exposure edge (only the share
  // door does).
  if (type === EXPOSURE_GRANT_RELATION_TYPE) {
    throw new NothingWrittenError(
      "A share is made by the share door, never by a relation request",
      "This was approved, but nothing was changed: a record is shared from the record itself, not with a relation.",
      "validation"
    );
  }
  // `blocks` / `depends_on` are THE dependency edge (`links` `blocked_by`)
  // since migration 0301; the api applies an approved one through the
  // dependency door (proposals catch-all executor). A raw relation row here
  // would undo 0301.
  if (isRelationDependencyType(type)) {
    throw new NothingWrittenError(
      `'${type}' is a links blocked_by edge, not a relation row`,
      APPROVED_REQUEST_UNKNOWN_SENTENCE,
      "validation"
    );
  }
  // D4/I3: read back the persisted inherited placement — a present-null
  // `resolvedWorkspaceId` (pod-wide edge, both endpoints pod-wide) beats the
  // job's ambient workspace, which `??` alone would swallow (re-pinning a
  // pod-wide edge — the four-door bug, relation flavour).
  const resolvedRelationWorkspaceId = resolveMaterializedRelationWorkspaceId(
    data,
    workspaceId
  );
  await commit(async (tx) => {
    const [made] = await tx
      .insert(relations)
      .values({
        ...(id ? { id } : {}),
        sourceEntityId,
        targetEntityId,
        type,
        workspaceId: resolvedRelationWorkspaceId,
        userId: author,
        metadata: (data.metadata as Record<string, unknown>) ?? {},
      })
      .onConflictDoNothing()
      .returning({ id: relations.id });
    return made ? made.id : false;
  });
  logger.info(
    { id, sourceEntityId, targetEntityId, type },
    "Relation materialized"
  );
}

/**
 * Materialize an approved `projectMember/create` proposal (chantier α — the
 * governed path for `grantAnchorMembership`). AuthZ happened at proposal-creation
 * (assertAnchorAdmin) + human approval. Idempotent via onConflictDoNothing on the
 * (project_id, user_id) unique constraint.
 */
async function materializeProjectMember(
  commit: CommitApproved,
  action: string,
  data: Record<string, unknown>
): Promise<void> {
  if (action !== "create") {
    throw unknownAction("projectMember", action);
  }
  const projectId = data.projectId as string | undefined;
  const userId = data.userId as string | undefined;
  if (!projectId || !userId) {
    throw incomplete("the project or the person");
  }
  const role = (data.role as "owner" | "editor" | "viewer") ?? "viewer";
  await commit(async (tx) => {
    const [made] = await tx
      .insert(projectMembers)
      .values({ projectId, userId, role })
      .onConflictDoNothing()
      .returning({ id: projectMembers.id });
    return made ? made.id : false;
  });
  logger.info({ projectId, userId, role }, "ProjectMember materialized");
}

// ── CLI Command Execution (proposal-approved) ────────────────────────────────

/** Allowlisted environment variables — mirrors hub-protocol-rest.ts */
const SAFE_ENV_VARS = [
  "PATH",
  "HOME",
  "USER",
  "SHELL",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "TMPDIR",
  "TMP",
  "TEMP",
  "NODE_ENV",
  "NODE_PATH",
  "NPM_CONFIG_PREFIX",
  "EDITOR",
  "VISUAL",
  "PAGER",
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
];

function buildSafeEnv(): Record<string, string> {
  const env: Record<string, string> = { TERM: "dumb" };
  for (const key of SAFE_ENV_VARS) {
    if (process.env[key]) env[key] = process.env[key]!;
  }
  return env;
}

function validateWorkingDir(dir: string | undefined): string {
  if (!dir) return process.cwd();
  const resolved = resolvePath(dir);
  if (!existsSync(resolved)) return process.cwd();
  try {
    const real = realpathSync(resolved);
    const BLOCKED = [
      "/etc",
      "/var",
      "/usr",
      "/bin",
      "/sbin",
      "/boot",
      "/sys",
      "/proc",
      "/dev",
      "/root",
    ];
    for (const b of BLOCKED) {
      if (real === b || real.startsWith(b + "/")) return process.cwd();
    }
    return real;
  } catch {
    return process.cwd();
  }
}

/**
 * Execute a CLI command that was previously proposed and now approved.
 * Re-applies the same security controls as the original REST endpoint.
 */
async function materializeCommand(
  commit: CommitApproved,
  action: string,
  subjectId: string,
  userId: string,
  data: Record<string, unknown>,
  correlationId?: string
): Promise<void> {
  if (action !== "execute") {
    throw unknownAction("command", action);
  }

  const command = data.command as string;
  if (!command) {
    throw incomplete("the command");
  }
  // The operator switch and the one content check, again, right before the
  // shell (audit F1/F8): a pending command can be REVISED after filing, and
  // the switch can be turned off after it was filed. Nothing has run yet, so
  // refusing here is a clean no-op.
  if (!isPodShellAllowed(process.env, config.server.localMode === true)) {
    throw new NothingWrittenError(
      "Running commands on the pod host is off",
      "This was approved, but the command was not run: running commands is turned off on this pod.",
      "permission"
    );
  }
  const refusal = commandPolicyRefusal(command);
  if (refusal) {
    throw new NothingWrittenError(
      `Refused by the command policy: ${refusal}`,
      "This was approved, but the command was not run: this pod does not allow it.",
      "permission"
    );
  }

  const workingDir = validateWorkingDir(data.workingDir as string | undefined);
  const timeoutMs = Math.min(Number(data.timeoutMs) || 30_000, 300_000);

  logger.info(
    { command, workingDir, userId, correlationId },
    "Executing approved command"
  );

  let stdout = "";
  let stderr = "";
  let exitCode = 0;

  try {
    const result = execFileSync("/bin/sh", ["-c", command], {
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
      cwd: workingDir,
      encoding: "utf-8",
      env: buildSafeEnv(),
    });
    stdout = String(result ?? "");
  } catch (execErr: unknown) {
    const err = execErr as {
      stdout?: string;
      stderr?: string;
      status?: number;
      message?: string;
    };
    stdout = err.stdout ?? "";
    stderr = err.stderr ?? err.message ?? "";
    exitCode = err.status ?? 1;
  }

  // Truncate
  const MAX = 50_000;
  if (stdout.length > MAX) stdout = stdout.slice(0, MAX) + "\n... (truncated)";
  if (stderr.length > MAX) stderr = stderr.slice(0, MAX) + "\n... (truncated)";

  logger.info(
    { command, exitCode, stdoutLen: stdout.length, correlationId },
    "Approved command executed"
  );

  // The outcome is kept on the request the person approved, with the fact that
  // says so. BEST-EFFORT: the command has ALREADY executed, and a throw would
  // make pg-boss run it again.
  const ran = {
    command,
    workingDir,
    exitCode,
    reason: data.reason as string | undefined,
    // Redacted like the direct door's output (audit F8): this event reaches
    // automations and event readers.
    stdoutPreview: redactSecrets(stdout).slice(0, 500),
    approvedExecution: true,
  };
  try {
    await commit(async (tx) => {
      await tx
        .update(proposals)
        .set({
          data: drizzleSql`COALESCE(${proposals.data}, '{}'::jsonb) || ${JSON.stringify({ commandOutcome: { exitCode, stdoutPreview: ran.stdoutPreview, ranAt: new Date().toISOString() } })}::jsonb`,
        })
        .where(eq(proposals.id, data.sourceProposalId as string));
    }, ran);
  } catch (err) {
    logger.error(
      { err, subjectId, correlationId },
      "Command outcome not recorded (command already executed; not retrying)"
    );
  }
}
