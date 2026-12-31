/**
 * capture-plan-preflight — the DB half of a connected plan's preflight.
 *
 * Called ONLY from `preflightCaptureGraphOperations` (submit-capture-graph.ts),
 * which is the one preflight a submit, a `validate: true` dry run and a
 * revision of a pending plan all run. The pure half (ref integrity, cycles,
 * limits) is `validatePlanOperations`; this adds what needs the database:
 *
 *   - every EXISTING session id a plan names belongs to the plan's owner — the
 *     same owner floor the edge producers apply at approval, raised at propose
 *     time so a proposal that approval would refuse is never filed;
 *   - every existing entity / project id is visible to that owner;
 *   - every existing goal id is visible to that owner AND readable by the
 *     calling key's grant;
 *   - an arm (`option`) on an EXISTING decision names one of its options;
 *   - each `create_project` step's EVIDENCE: in-plan entity refs + visible
 *     existing ids, against the agent floor `projects.create` enforces. Below
 *     the floor is NOT a refusal inside a plan — the verdict is stamped onto
 *     the step so the reviewer sees it, and an agent-mode plan carrying it can
 *     never auto-apply (`submitCaptureGraph`).
 */

import {
  and,
  eq,
  inArray,
  entities,
  focusSessions,
  projects,
  projectTracks,
  readPodNumberSetting,
  type db,
} from "@synap/database";
import {
  isPlanOperation,
  type CompositeProposalOperation,
  type PlanDocumentHome,
  type PlanProjectEvidence,
} from "@synap-core/types/proposals";
import { grantReadPredicate } from "../../access/grant-read.js";
import { ownerPrivateVisibleWhere } from "../../utils/user-visible-where.js";
import { isSubjectEntityVisible } from "../../utils/project-subject.js";
import { entityBodyDocumentIdFrom } from "../../utils/store-entity-source-blob.js";
import {
  bodyReplaceRefusal,
  loadExistingBody,
} from "../entity-body/body-replace-guard.js";
import { documentHomeFor } from "../document-home/document-home.js";
import { armOptionProblem } from "../links/arm-option.js";
import {
  planRefKinds,
  validatePlanOperations,
  type CapturePlanProblem,
} from "./capture-plan.js";
import { isUuid } from "@synap-core/types/property-render";

type PlanDb = typeof db;

export interface PlanPreflightResult {
  problems: CapturePlanProblem[];
  /**
   * The same operations with each `create_project` step's `evidence` stamped
   * by the pod (any caller-supplied value is overwritten).
   */
  operations: CompositeProposalOperation[];
  /** Each stamped document's `ref`, and the sentence for the AI that wrote it. */
  documentHomes: Array<{ ref: string; said: string }>;
}

export async function preflightPlanOperations(
  database: PlanDb,
  operations: CompositeProposalOperation[],
  userId: string,
  /** Where the batch will be filed — see `validatePlanOperations`. */
  placement?: {
    workspaceId: string | null;
    /** The agent that wrote the plan; absent = a person's own. */
    agentUserId?: string | null;
  }
): Promise<PlanPreflightResult> {
  const problems = validatePlanOperations(operations, placement);
  const push = (opIndex: number, message: string) => {
    const op = operations[opIndex];
    const ref = (op as { ref?: unknown }).ref;
    problems.push({
      opIndex,
      ...(typeof ref === "string" && ref ? { ref } : {}),
      op: op.op,
      message,
    });
  };

  // ── Existing sessions: owned by the plan's owner ───────────────────────
  const sessionRefsById = new Map<string, number[]>();
  const noteSession = (id: string | undefined, opIndex: number) => {
    if (!id) return;
    sessionRefsById.set(id, [...(sessionRefsById.get(id) ?? []), opIndex]);
  };
  operations.forEach((op, i) => {
    if (op.op === "create_session") {
      noteSession(op.parentSessionId, i);
      for (const id of op.blockedBySessionIds ?? []) noteSession(id, i);
    } else if (op.op === "create_link" || op.op === "remove_link") {
      noteSession(op.fromSessionId, i);
      noteSession(op.toSessionId, i);
    } else if (op.op === "update_session") {
      noteSession(op.sessionId, i);
    } else if (op.op === "create_document") {
      noteSession(op.sessionId, i);
    }
  });
  const uuidShaped = [...sessionRefsById.keys()].filter((id) => isUuid(id));
  if (uuidShaped.length > 0) {
    const owned = await database
      .select({ id: focusSessions.id })
      .from(focusSessions)
      .where(
        and(
          inArray(focusSessions.id, uuidShaped),
          eq(focusSessions.userId, userId)
        )
      );
    const ownedIds = new Set(owned.map((r) => r.id));
    for (const id of uuidShaped) {
      if (ownedIds.has(id)) continue;
      for (const opIndex of sessionRefsById.get(id) ?? []) {
        // One sentence for missing AND not-yours: the owner floor cannot tell
        // them apart, and a split would be an existence oracle.
        push(opIndex, `session ${id} was not found among your sessions`);
      }
    }
  }

  // ── Existing projects: visible ─────────────────────────────────────────
  const projectIdsByOp = new Map<string, number[]>();
  operations.forEach((op, i) => {
    const id =
      op.op === "create_session" ||
      op.op === "create_entity" ||
      op.op === "create_track"
        ? op.projectId
        : undefined;
    if (id) projectIdsByOp.set(id, [...(projectIdsByOp.get(id) ?? []), i]);
  });
  // `create_entity.projectId` is also validated by the submit door's own pin
  // check; only plan batches reach this query for it, and a stale pin there is
  // still a problem worth naming at propose time.
  const hasPlanOp = operations.some(isPlanOperation);
  if (hasPlanOp && projectIdsByOp.size > 0) {
    const ids = [...projectIdsByOp.keys()];
    const visible = await database
      .select({ id: projects.id })
      .from(projects)
      .where(
        and(
          inArray(projects.id, ids),
          ownerPrivateVisibleWhere(
            projects.workspaceId,
            projects.userId,
            userId
          )
        )
      );
    const visibleIds = new Set(visible.map((r) => r.id));
    for (const id of ids) {
      if (visibleIds.has(id)) continue;
      for (const opIndex of projectIdsByOp.get(id) ?? []) {
        push(opIndex, `project ${id} was not found`);
      }
    }
  }

  // ── Existing goals: visible (a goal is visible iff its project is), and
  // readable by the calling key, as `getTrack` asks on every other door that
  // takes a goal's id. The floor below carries no grant, so it is added.
  const trackIdsByOp = new Map<string, number[]>();
  const noteTrack = (id: string | undefined, opIndex: number) => {
    if (!id) return;
    trackIdsByOp.set(id, [...(trackIdsByOp.get(id) ?? []), opIndex]);
  };
  operations.forEach((op, i) => {
    if (op.op === "create_session") noteTrack(op.trackId, i);
    else if (op.op === "create_link" || op.op === "remove_link")
      noteTrack(op.toTrackId, i);
    else if (op.op === "create_track") {
      noteTrack(op.parentGoalId, i);
      for (const id of op.blockedByTrackIds ?? []) noteTrack(id, i);
    }
  });
  const trackIds = [...trackIdsByOp.keys()].filter((id) => isUuid(id));
  if (trackIds.length > 0) {
    const visible = await database
      .select({ id: projectTracks.id })
      .from(projectTracks)
      .innerJoin(projects, eq(projects.id, projectTracks.projectId))
      .where(
        and(
          inArray(projectTracks.id, trackIds),
          grantReadPredicate(projectTracks),
          ownerPrivateVisibleWhere(
            projects.workspaceId,
            projects.userId,
            userId
          )
        )
      );
    const visibleIds = new Set(visible.map((r) => r.id));
    for (const id of trackIds) {
      if (visibleIds.has(id)) continue;
      for (const opIndex of trackIdsByOp.get(id) ?? []) {
        push(opIndex, `goal ${id} was not found`);
      }
    }
  }

  // ── Existing entities: visible (subject / attach / evidence) ───────────
  const entityChecks = new Map<string, number[]>();
  const noteEntity = (id: string | undefined, opIndex: number) => {
    if (!id) return;
    entityChecks.set(id, [...(entityChecks.get(id) ?? []), opIndex]);
  };
  operations.forEach((op, i) => {
    if (op.op === "create_session") noteEntity(op.subjectEntityId, i);
    else if (op.op === "create_document") noteEntity(op.entityId, i);
    // A step that waits on a decision (an existing entity).
    else if (op.op === "create_link" || op.op === "remove_link")
      noteEntity(op.toEntityId, i);
    // A rebuild's change to an existing entity (the reused group container).
    else if (op.op === "update_entity") noteEntity(op.entityId, i);
    else if (op.op === "create_project") {
      noteEntity(op.subjectEntityId, i);
      for (const id of op.evidenceEntityIds ?? []) noteEntity(id, i);
    }
  });
  const visibleEntityIds = new Set<string>();
  for (const id of entityChecks.keys()) {
    if (await isSubjectEntityVisible(database, id, userId)) {
      visibleEntityIds.add(id);
    }
  }
  operations.forEach((op, i) => {
    const mustSee =
      op.op === "create_session"
        ? [op.subjectEntityId]
        : op.op === "create_document"
          ? [op.entityId]
          : op.op === "create_project"
            ? [op.subjectEntityId]
            : op.op === "update_entity"
              ? [op.entityId]
              : op.op === "create_link" || op.op === "remove_link"
                ? [op.toEntityId]
                : [];
    for (const id of mustSee) {
      if (id && !visibleEntityIds.has(id)) {
        push(i, `entity ${id} was not found`);
      }
    }
  });

  // ── Existing decisions: an arm names one of their options ─────────────
  // The rule the dependency door applies at approval (`armOptionProblem`),
  // raised now: an arm on an EXISTING decision is otherwise filed and fails
  // only when the person approves. An in-plan decision is judged by the pure
  // half (`validatePlanOperations`), which reads its options in the plan.
  const armLinks = operations.flatMap((op, i) =>
    op.op === "create_link" &&
    op.toEntityId &&
    typeof op.option === "string" &&
    op.option.trim() &&
    visibleEntityIds.has(op.toEntityId)
      ? [{ opIndex: i, toId: op.toEntityId, option: op.option }]
      : []
  );
  if (armLinks.length > 0) {
    const rows = await database
      .select({
        id: entities.id,
        type: entities.type,
        properties: entities.properties,
      })
      .from(entities)
      .where(inArray(entities.id, [...new Set(armLinks.map((a) => a.toId))]));
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const arm of armLinks) {
      const problem = armOptionProblem(byId.get(arm.toId), arm.option);
      if (problem) push(arm.opIndex, problem);
    }
  }

  // ── Existing entities: a document step never replaces a body ──────────
  // The rule `entities.update` enforces at approval (body-replace-guard),
  // raised now so the plan is refused before it is filed. A plan step has no
  // `replaceBody`: replacing a body on purpose is `synap_create_document`.
  const attachTargets = [
    ...new Set(
      operations.flatMap((op) =>
        op.op === "create_document" &&
        op.entityId &&
        visibleEntityIds.has(op.entityId)
          ? [op.entityId]
          : []
      )
    ),
  ];
  if (attachTargets.length > 0) {
    const rows = await database
      .select({
        id: entities.id,
        documentId: entities.documentId,
        properties: entities.properties,
      })
      .from(entities)
      .where(inArray(entities.id, attachTargets));
    for (const row of rows) {
      const bodyId = entityBodyDocumentIdFrom(row);
      if (!bodyId) continue;
      const message = bodyReplaceRefusal(
        row.id,
        await loadExistingBody(bodyId, database)
      );
      operations.forEach((op, i) => {
        if (op.op === "create_document" && op.entityId === row.id) {
          push(i, message);
        }
      });
    }
  }

  // ── Project evidence: stamped, never waived silently ───────────────────
  const kinds = planRefKinds(operations);
  const minimum = operations.some((op) => op.op === "create_project")
    ? await readPodNumberSetting(database, "governance.project_evidence_min")
    : 0;
  // ── Documents: where each goes, stamped (never a caller's value) ───────
  // A record's body follows its record, and a plan in a space stays there.
  const homes = new Map<number, PlanDocumentHome>();
  const documentHomes: PlanPreflightResult["documentHomes"] = [];
  for (const [i, op] of operations.entries()) {
    if (
      op.op !== "create_document" ||
      !op.sessionId ||
      !isUuid(op.sessionId) ||
      op.entityId ||
      op.entityRef ||
      placement?.workspaceId ||
      !placement?.agentUserId
    )
      continue;
    const home = await documentHomeFor({
      userId,
      agentUserId: placement.agentUserId,
      named: undefined,
      sessionId: op.sessionId,
      sessionNamed: true,
      focus: null,
    });
    homes.set(i, {
      workspaceId: home.workspaceId,
      ...(home.space
        ? { space: home.space.name, openToPod: home.space.open }
        : {}),
    });
    if (home.said) documentHomes.push({ ref: op.ref, said: home.said });
  }
  const stamped = operations.map((op, i): CompositeProposalOperation => {
    if (op.op === "create_document") {
      const { home: _sent, ...rest } = op;
      const home = homes.get(i);
      return home ? { ...rest, home } : rest;
    }
    if (op.op !== "create_project") return op;
    const inPlan = new Set(
      (op.evidenceRefs ?? []).filter((ref) => kinds.get(ref) === "entity")
    );
    const existing = new Set(
      (op.evidenceEntityIds ?? []).filter((id) => visibleEntityIds.has(id))
    );
    const counted = inPlan.size + existing.size;
    const evidence: PlanProjectEvidence = {
      counted,
      minimum,
      belowAgentFloor: counted < minimum,
    };
    return { ...op, evidence };
  });

  return { problems, operations: stamped, documentHomes };
}
