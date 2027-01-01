import { TRPCError } from "@trpc/server";
import { db, getDb, proposals, eq, transitionProposal } from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";
import { auditLog } from "../../../utils/audit-log.js";
import {
  addSessionBlocker,
  RELEASE_DIFFERS_ERROR,
} from "../../../services/focus-sessions/session-blocked-by.js";
import { applyApprovedDependencyLink } from "../../../services/links/dependency-links.js";
import {
  parseReleaseOn,
  RELEASE_ON_KEY,
  RELEASE_ON_PROBLEM,
} from "@synap-core/types/connections";
import {
  linkProjectToWorkspace,
  USES_PURPOSE_KEY,
} from "../../../utils/project-workspace.js";
import {
  isWorkLinkType,
  normaliseDependencyRelation,
} from "@synap-core/types/connections";
import {
  assertMayHandOver,
  handedOverData,
} from "../../../services/proposals/handed-over.js";
import { handoffOf } from "../../../services/proposals/materialize-handoff.js";
import {
  doorOfRequest,
  saysAnotherAct,
  SAYS_ANOTHER_ACT,
} from "../../../services/proposals/request-door.js";
import {
  attachFailureMeta,
  registerProposalExecutor,
  type ProposalEffect,
  type ProposalExecutor,
  type ProposalExecutorArgs,
  type ProposalExecutorResult,
  type StoredProposalData,
} from "../execution-registry.js";
import { reportApproved } from "./shared.js";

/**
 * `${subjectType}/${action}` pairs the MATERIALIZER WORKER
 * (`packages/jobs/src/workers/materializer.ts`) actually WRITES — i.e. the doors
 * for which emitting `.validated` hands the write to a real writer instead of
 * dying somewhere between that switch's `default:` and a `materializeX`
 * function's own early return.
 *
 * ⚠️ KEYED ON THE PAIR, NOT THE SUBJECT. This used to be a set of bare
 * subjectTypes, and that granularity was WRONG — measurably, on two live doors.
 * The worker's `switch (subjectType)` dispatches on the subject, but EVERY
 * handler then re-guards on the ACTION and returns when it does not match:
 *
 *     materializeCell     — `if (action !== "create") { warn; return; }`
 *     materializeRelation — `if (action !== "create") { warn; return; }`
 *     materializeLink / materializeProjectMember / materializeRelationDef — same
 *     materializeCommand  — `if (action !== "execute") { warn; return; }`
 *
 * So `cell` and `relation` were listed as materialized subjects, and the two
 * governed doors `cell/update` and `relation/update` therefore SAILED PAST the
 * honesty gate below and returned `{ applied: "deferred", validatedEventId }` —
 * a receipt for a handoff to a writer that immediately logs a warning and
 * returns. Approval read GREEN, the config was never written, and this was
 * strictly WORSE than the throw every other severed door gets, because the
 * receipt actively asserted a handoff had happened.
 *
 * That is the same "counting a case LABEL instead of its BODY" mistake the
 * `whiteboard` exclusion note already recorded — one level finer. A subject-
 * level allowlist structurally CANNOT express "cell/create yes, cell/update
 * no", so the granularity itself was the defect, not the list contents.
 *
 * This is a MIRROR of behaviour that lives in another package, kept honest by
 * `executors/__tests__/catch-all-effect-receipt.test.ts`, which parses the
 * worker's ACTION GUARDS (not its case labels) and fails on drift. Do not edit
 * this list without running that test.
 *
 * `whiteboard` has a `case` in the worker but no pair here: that case logs "not
 * yet supported" and returns, so it is a no-op writer end to end. It reaches
 * the gate as an ACKNOWLEDGED_NOOP_KEY instead.
 */
export const MATERIALIZED_DOORS = new Set([
  "entity/create",
  "entity/update",
  "entity/delete",
  // `case "facet":` and `case "entity_facet":` fall through to one body, so
  // both spellings reach `materializeEntityFacet`. Only the `facet/*` spelling
  // is a declared governed door today; `entity_facet/*` is mirrored so an
  // event emitted under the worker's other accepted label is not mis-thrown.
  "facet/attach",
  "facet/update",
  "facet/detach",
  "entity_facet/attach",
  "entity_facet/update",
  "entity_facet/detach",
  "profile/create",
  "profile/update",
  "profile/delete",
  "relation_def/create",
  "view/create",
  "view/update",
  "view/delete",
  "command/execute",
  "cell/create",
  "link/create",
  "relation/create",
  "projectMember/create",
]);

/**
 * Doors that legitimately reach this catch-all and legitimately write NOTHING.
 *
 * ACKNOWLEDGE, DON'T SYMMETRIZE — the same shape `__tripwires__/cross-door-verb-parity.test.ts`
 * uses. Making the catch-all throw for every unhandled key would break these on
 * purpose-built behaviour, so each is listed WITH A ONE-LINE REASON. An entry
 * here is a claim that "nothing was written" is the correct outcome; it is NOT a
 * place to park a severed door to silence the throw. Severed doors are tracked
 * (and ratcheted down) in `__tripwires__/governed-writes-have-approval-half.test.ts`,
 * and their honest outcome is the throw below.
 */
const ACKNOWLEDGED_NOOP_KEYS: Record<string, string> = {
  "proactive/recap":
    "DELIBERATE — the recap is already persisted when the proposal is filed " +
    '(services/session-recap/run-session-recap.ts: "approval is a no-op ' +
    'materialize"); approval records the human acknowledgement only.',
  "bento/arrange":
    "DELIBERATE — `bento.arrange` is in DEFAULT_AUTO_APPROVE, so the layout " +
    "write runs on the direct path. A pending proposal exists only in a " +
    "review-required workspace, where approval is the recorded ack, not the write.",
  "context/link":
    "DELIBERATE — `context.*` is in DEFAULT_AUTO_APPROVE; same shape as " +
    "bento/arrange. The link is written on the direct path.",
};

/**
 * Apply an approved `link/create` whose `linkType` is `blocked_by` THROUGH the
 * session blocker floor, instead of handing it to the materializer.
 *
 * WHY NOT THE MATERIALIZER. `materializeLink` inserts the edge RAW, and
 * @synap/jobs cannot import @synap/api (api depends on jobs), so the owner floor
 * cannot live in the worker. The session-blocked-by READERS are deliberately
 * owner-blind — safe only while every producer floors both endpoints on one
 * user. So this path never emits `.validated` for a `blocked_by` (that would
 * hand the same edge to the raw writer); it writes via `addSessionBlocker`.
 *
 * REVALIDATION IS THE POINT, not a repeat of `POST /links`: a proposal can sit
 * for days, and a session can be deleted or change owner between propose and
 * approve. The floor runs now, against today's rows. A refusal throws, which
 * `dispatchProposalApproval` records as APPROVAL_FAILED (retryable) with
 * nothing written.
 */
async function applyApprovedBlockedBy(
  proposal: { subjectUserId?: string | null },
  data: Record<string, unknown>,
  doorKey: string
): Promise<ProposalEffect> {
  const refuse = (why: string) =>
    new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `Approval for '${doorKey}' (blocked_by) refused: ${why} Nothing was applied.`,
    });

  if (
    data.fromType !== "session" ||
    data.toType !== "session" ||
    typeof data.fromId !== "string" ||
    typeof data.toId !== "string"
  ) {
    throw refuse("a blocked_by link must connect two sessions.");
  }

  // WHOSE FLOOR. `addSessionBlocker` requires both sessions to belong to ONE
  // user, and here that user must be the one the sessions belong to: the
  // principal the proposal was FILED FOR.
  //
  //   - NOT the approver (`args.userId`). A pod admin approving someone else's
  //     proposal would become the floor user, so a proposal naming two of the
  //     ADMIN's sessions would pass. The proposer would then be editing a work
  //     graph they do not own.
  //   - NOT anything in `data`. The proposer authored that JSON.
  //   - NOT `createdBy`, which is overloaded (a userId OR an agentUserId,
  //     depending on the door; the schema calls it "NOT an owner").
  //
  // `proposals.subjectUserId` (0248) is that principal. `checkPermissionOrPropose`
  // stamps it from the authenticated principal's EFFECTIVE user
  // (`envelope.access.userId` → `insertPendingProposal`, i.e.
  // `apiKeys.linkedUserId ?? apiKeys.userId`: an agent key's linked human). It
  // is the same identity `POST /links` validated these sessions against before
  // filing. It is a column, not part of the payload, and no door updates it after
  // insert. A NULL (pre-0248) row has no owner to floor on, so it is refused. An
  // agent-valued subject (a pod-wide key) floors on the agent itself and fails
  // closed. It is never resolved through `users.createdByUserId`, which records
  // who is ACCOUNTABLE for the agent, not who owns a session.
  const ownerUserId = proposal.subjectUserId;
  if (!ownerUserId) {
    throw refuse(
      "the proposal records no owner (subject_user_id), so whose sessions these are cannot be established."
    );
  }

  // The PR whose merge releases the edge (`metadata.releaseOn`), as the
  // filing door wrote it: read again, the proposer authored the JSON.
  const meta =
    data.metadata && typeof data.metadata === "object"
      ? (data.metadata as Record<string, unknown>)
      : null;
  const releaseOn =
    meta && RELEASE_ON_KEY in meta
      ? parseReleaseOn(meta[RELEASE_ON_KEY])
      : null;
  if (meta && RELEASE_ON_KEY in meta && !releaseOn) {
    throw refuse(RELEASE_ON_PROBLEM);
  }

  // `from --blocked_by--> to` ≡ addBlocker(sessionId: from, blocker: to).
  // `addSessionBlocker` derives the edge's workspace from the blocked
  // session's own row, not `proposal.workspaceId` (the REQUEST's workspace,
  // which can differ) — the same source every door stamps the edge with.
  const result = await addSessionBlocker({
    sessionId: data.fromId,
    blockerSessionId: data.toId,
    userId: ownerUserId,
    ...(releaseOn ? { releaseOn } : {}),
  });
  if (!result.linked) {
    throw refuse(
      result.reason === "self_blocker"
        ? "a session cannot block itself."
        : result.reason === "cycle"
          ? "the blocker now waits, directly or through others, on the session it would block — approving it would make them wait on each other."
          : result.reason === "release_differs"
            ? RELEASE_DIFFERS_ERROR
            : "both sessions must still exist and belong to the proposal's owner. One was deleted or is not theirs. Retry once that is true."
    );
  }

  // `rows` is the INSERT's own RETURNING count: `0` means the edge already
  // existed, and the receipt says so instead of claiming a write.
  return { applied: "verified", rows: result.inserted, subject: "link" };
}

/**
 * Doors filed under their OWN verb whose approved write is another door's
 * materializer write. The proposal keeps its verb (so it classes and renders
 * as what it is); only the `.validated` handoff speaks the writer's action.
 *
 * `relation/expose` — an exposure edge (`relations.exposeToAnchor`). Its own
 * verb puts it in the access lane and out of DEFAULT_AUTO_APPROVE; approval
 * writes the SAME `visible_to` edge `materializeRelation` writes for a create.
 */
const MATERIALIZE_AS = {
  "relation/expose": "create",
} as const satisfies Partial<Record<ProposalExecutor["key"], string>>;

/** Register the wildcard catch-all approve executor (must run LAST — see aggregator). */
export function registerCatchAllExecutor(): void {
  // ── Catch-all (generic request-shaped) — replaces silent NOT_IMPLEMENTED ─────
  // resolve() returns THIS for any unmatched key. The body is the verbatim
  // generic `.validated`-emit path PLUS the old shared tail (status flip +
  // reportProposalOutcome + emitProposalReviewed). Only a payload that ALSO
  // fails isRequestShapedProposalData throws — that throw is now EXPLICIT here,
  // no longer a forgotten-branch fallthrough.
  //
  // `materializeAs` (from {@link MATERIALIZE_AS}) replaces the stored change
  // type for the materializer handoff ONLY — the event action and the door it
  // is checked against. The stored proposal is never rewritten.
  const catchAll = {
    async execute(
      { proposal, payload, userId, input, deps }: ProposalExecutorArgs,
      materializeAs?: string
    ): Promise<ProposalExecutorResult> {
      const isRequestShaped = deps.isRequestShapedProposalData as (
        p: unknown
      ) => boolean;

      const doorKey = doorOfRequest(proposal);
      const acknowledgedNoopReason = ACKNOWLEDGED_NOOP_KEYS[doorKey];
      let effect: ProposalEffect;

      // The shared success tail: status flip, telemetry, review broadcast.
      // Every successful path settles through it, including the `blocked_by`
      // apply below, which returns before the materializer handoff.
      const settle = async (receipt: ProposalEffect) => {
        await transitionProposal(db, {
          to: ProposalStatus.APPROVED,
          set: {
            ...(isRequestShaped(payload) ? { data: payload } : {}),
            reviewedBy: userId,
            reviewedAt: new Date(),
            updatedAt: new Date(),
          },
          where: eq(proposals.id, input.proposalId),
        });

        // Report to IS telemetry (fire-and-forget — never blocks)
        reportApproved(deps, proposal, input.proposalId);

        deps.emitProposalReviewed(
          input.proposalId,
          proposal.workspaceId,
          "approved",
          userId
        );
        return { success: true, effect: receipt };
      };

      if (isRequestShaped(payload)) {
        // The act is the row's: what was judged is what runs. No door of the
        // pod files a payload naming another one here (`saysAnotherAct`).
        if (saysAnotherAct(proposal, payload)) {
          throw attachFailureMeta(
            new TRPCError({
              code: "PRECONDITION_FAILED",
              message: SAYS_ANOTHER_ACT,
            }),
            { errorClass: "validation" }
          );
        }
        const { targetType, proposalType: changeType } = proposal;
        const { data: requestData, correlationId: proposalCorrelationId } =
          payload as StoredProposalData & {
            data: unknown;
            correlationId?: string;
          };

        const eventPayload: Record<string, unknown> =
          typeof requestData === "object" && requestData !== null
            ? { ...(requestData as Record<string, unknown>) }
            : {};

        // Normalize entity payload fields
        if (targetType === "entity") {
          if (
            changeType === "update" &&
            eventPayload.entityId != null &&
            eventPayload.id == null
          ) {
            eventPayload.id = eventPayload.entityId;
          }
          if (
            changeType === "create" &&
            eventPayload.description != null &&
            eventPayload.preview == null
          ) {
            eventPayload.preview = eventPayload.description;
          }
        }

        const subjectId = (eventPayload.id as string) || proposal.targetId;

        // `link/create` hands off to the materializer's `materializeLink`, which
        // inserts the edge RAW. For `blocked_by` that skips the owner floor of
        // `addSessionBlocker` (session endpoints, no self-edge, both sessions
        // owned by one user) — the floor its owner-blind readers depend on. So
        // a `blocked_by` is applied HERE, re-floored on the proposal's owner at
        // approval time, and settles BEFORE any `.validated` event is appended.
        // See `applyApprovedBlockedBy` for whose floor, and why.
        if (
          targetType === "link" &&
          changeType === "create" &&
          eventPayload.linkType === "blocked_by" &&
          eventPayload.fromType === "session" &&
          eventPayload.toType === "session"
        ) {
          return settle(
            await applyApprovedBlockedBy(proposal, eventPayload, doorKey)
          );
        }
        // Every OTHER dependency edge (cross-kind `blocked_by`, `replaces`)
        // and the `serves` work edge (create or delete) is applied through THE dependency door, floored on
        // the proposal's owner against today's rows — never handed to the raw
        // materializer, which would skip the endpoint floor and the
        // `link.*.completed` event.
        if (
          targetType === "link" &&
          (changeType === "create" || changeType === "delete") &&
          isWorkLinkType(eventPayload.linkType as string)
        ) {
          const applied = await applyApprovedDependencyLink({
            action: changeType,
            data: eventPayload,
            ownerUserId: proposal.subjectUserId,
            proposalId: input.proposalId,
          });
          if (!applied.ok) {
            throw new TRPCError({
              code: "PRECONDITION_FAILED",
              message: `Approval for '${doorKey}' (${String(eventPayload.linkType)}) refused: ${applied.why} Nothing was applied.`,
            });
          }
          return settle({
            applied: "verified",
            rows: applied.rows,
            subject: "link",
          });
        }

        // `project --uses--> workspace` (a project's PILLAR, `metadata.purpose`)
        // is replayed through THE edge door (`linkProjectToWorkspace`), floored
        // on the proposal's owner NOW — never the raw materializer, whose
        // insert ignores an existing edge: an approved purpose change would
        // read green and write nothing. Same edge, same stamp as the direct
        // path (`setProjectWorkspaceMembershipGoverned`).
        if (
          targetType === "link" &&
          changeType === "create" &&
          eventPayload.linkType === "uses" &&
          eventPayload.fromType === "project" &&
          eventPayload.toType === "workspace" &&
          typeof eventPayload.fromId === "string" &&
          typeof eventPayload.toId === "string"
        ) {
          const ownerUserId = proposal.subjectUserId;
          if (!ownerUserId) {
            throw new TRPCError({
              code: "PRECONDITION_FAILED",
              message: `Approval for '${doorKey}' (uses) refused: the proposal records no owner, so whose project this is cannot be established. Nothing was applied.`,
            });
          }
          const meta = eventPayload.metadata as
            Record<string, unknown> | undefined;
          const purpose =
            meta && USES_PURPOSE_KEY in meta
              ? typeof meta[USES_PURPOSE_KEY] === "string"
                ? (meta[USES_PURPOSE_KEY] as string)
                : null
              : undefined;
          // The direct door's floor, today: its person sees both ends.
          const { checkLinkEndpointsVisible } =
            await import("../../hub-protocol/rest/link-endpoint-visibility.js");
          const unseen = await checkLinkEndpointsVisible(
            {
              fromType: "project",
              fromId: eventPayload.fromId,
              toType: "workspace",
              toId: eventPayload.toId,
            },
            ownerUserId,
            eventPayload.toId
          );
          if (unseen) {
            throw new TRPCError({
              code: "PRECONDITION_FAILED",
              message: `Approval for '${doorKey}' (uses) refused: ${unseen.error}. Nothing was applied.`,
            });
          }
          const uses = await linkProjectToWorkspace(await getDb(), {
            projectId: eventPayload.fromId,
            workspaceId: eventPayload.toId,
            userId: ownerUserId,
            ...(purpose !== undefined ? { purpose } : {}),
          });
          if (!uses.linked) {
            throw new TRPCError({
              code: "PRECONDITION_FAILED",
              message: `Approval for '${doorKey}' (uses) refused: the ${uses.reason === "workspace_not_found" ? "space" : "project"} no longer exists or is no longer visible to the proposal's owner. Nothing was applied.`,
            });
          }
          return settle({
            applied: "verified",
            rows: uses.linkId ? 1 : 0,
            subject: "link",
          });
        }

        // A `relation/create` for `blocks` / `depends_on` filed BEFORE those
        // slugs moved onto the dependency edge (4eacdeaf, migration 0301) is
        // the same fact: apply it through THE dependency door, direction-
        // normalised and floored on the owner — never as a raw relation row
        // that would undo 0301 one approval at a time.
        if (
          targetType === "relation" &&
          changeType === "create" &&
          typeof eventPayload.sourceEntityId === "string" &&
          typeof eventPayload.targetEntityId === "string"
        ) {
          const dependency = normaliseDependencyRelation(
            eventPayload.type as string,
            eventPayload.sourceEntityId,
            eventPayload.targetEntityId
          );
          if (dependency) {
            const metadata =
              eventPayload.metadata &&
              typeof eventPayload.metadata === "object" &&
              !Array.isArray(eventPayload.metadata)
                ? (eventPayload.metadata as Record<string, unknown>)
                : {};
            const applied = await applyApprovedDependencyLink({
              action: "create",
              data: {
                fromType: "entity",
                fromId: dependency.fromId,
                toType: "entity",
                toId: dependency.toId,
                linkType: dependency.linkType,
                metadata: { ...metadata, relationType: eventPayload.type },
              },
              ownerUserId: proposal.subjectUserId,
              proposalId: input.proposalId,
            });
            if (!applied.ok) {
              throw new TRPCError({
                code: "PRECONDITION_FAILED",
                message: `Approval for '${doorKey}' (${String(eventPayload.type)}) refused: ${applied.why} Nothing was applied.`,
              });
            }
            return settle({
              applied: "verified",
              rows: applied.rows,
              subject: "link",
            });
          }
        }

        // ── THE HONESTY GATE ────────────────────────────────────────────────
        // Reaching here means NO executor claimed this door. The only thing
        // this branch can do is append a `.validated` event, which the
        // materializer worker turns into a write — but ONLY for the subjects it
        // has a case for. For every other subject that event lands on the
        // worker's `default:` (warn + return) and NOTHING is ever written,
        // while this executor used to return `{ success: true }`.
        //
        // So: a subject the materializer writes → `deferred` (honest handoff).
        // A door listed as a deliberate no-op → `none` WITH ITS REASON.
        // Anything else → THROW. It is an unknown key, and silent success is
        // strictly worse than a throw: the throw is recorded as APPROVAL_FAILED
        // + rejectionReason by `dispatchProposalApproval`'s `onApprovalFailed`,
        // is retryable, and surfaces the missing approval half the FIRST time
        // anyone approves instead of never.
        // The pair the WORKER will dispatch on — subject picks the `case`,
        // action picks whether that case's body does anything at all. Checking
        // the subject alone is what let `cell/update` and `relation/update`
        // report a handoff to a writer that returns immediately.
        const materializerAction = materializeAs ?? changeType;
        const materializerDoorKey = `${targetType}/${materializerAction}`;
        if (
          acknowledgedNoopReason === undefined &&
          !MATERIALIZED_DOORS.has(materializerDoorKey)
        ) {
          throw new TRPCError({
            code: "NOT_IMPLEMENTED",
            message:
              `Approval for '${doorKey}' has no approval half: no executor is ` +
              `registered for it, and the materializer has no writer for ` +
              `'${materializerDoorKey}' (a case for subject '${targetType}' is ` +
              `not enough — every handler re-guards on the action). Approving ` +
              `would have changed nothing. Register an executor for this door ` +
              `(or, if writing nothing is correct, add it to ` +
              `ACKNOWLEDGED_NOOP_KEYS with a reason).`,
          });
        }

        // The worker writes what it is handed: who may approve it is asked
        // here, of the thing it will write (`handed-over.ts`).
        if (acknowledgedNoopReason === undefined) {
          await assertMayHandOver(doorKey, {
            proposal,
            data: eventPayload,
            approverId: userId,
          });
        }

        const validatedEvent = await auditLog({
          subjectType: targetType,
          action: materializerAction,
          phase: "validated",
          throwOnError: true,
          subjectId,
          userId,
          // The CHANGE was authored by the proposing agent (the human here is
          // only the APPROVER, kept in data.approvedBy). Stamp the agent so the
          // resulting activity attributes to it — "the agent did this, you
          // approved it" — instead of collapsing under the operator. Absent
          // (operator-authored proposal) → owner write, is_agent stays null.
          // This mirrors `batchApprove`'s inline emit, which always carried the
          // stamp; routing batch through this executor would otherwise DROP it.
          agentUserId: proposal.agentUserId ?? undefined,
          workspaceId: proposal.workspaceId ?? undefined,
          correlationId: proposalCorrelationId,
          data: {
            ...handedOverData(proposal, eventPayload),
            approvedBy: userId,
            approvedAt: new Date().toISOString(),
            approvalComment: input.comment,
          },
          source: "api",
        });

        if (validatedEvent && payload) {
          (payload as { validatedEventId?: string }).validatedEventId =
            validatedEvent.id;
        }

        // The receipt comes from the EVENT APPEND, not from "we got here".
        // No event row ⇒ no handoff happened ⇒ nothing will ever be written.
        if (!validatedEvent) {
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message:
              `Approval for '${doorKey}' could not record its .validated event, ` +
              `so no write was handed off. Nothing was applied.`,
          });
        }

        // Queued before the request reads approved: a job nobody could queue is
        // a write nobody will make.
        try {
          await handoffOf(validatedEvent.id);
        } catch (err) {
          // A yes that is only noted needs no worker.
          if (acknowledgedNoopReason === undefined)
            throw attachFailureMeta(
              new TRPCError({
                code: "INTERNAL_SERVER_ERROR",
                message: `Approval for '${doorKey}' could not be handed to the worker that makes the change. Nothing was applied.`,
                cause: err,
              }),
              { errorClass: "transient" }
            );
        }

        effect =
          acknowledgedNoopReason !== undefined
            ? { applied: "none", reason: acknowledgedNoopReason }
            : {
                applied: "deferred",
                validatedEventId: validatedEvent.id,
                subject: targetType,
              };
      } else {
        // Payload doesn't match any known request shape and targetType was not
        // handled by a specific executor above — throw rather than silently succeed.
        throw new TRPCError({
          code: "NOT_IMPLEMENTED",
          message: `Proposal approval for type '${proposal.targetType}' is not yet implemented`,
        });
      }

      return settle(effect);
    },
  };

  // Exact-key aliases resolve BEFORE the wildcard (`resolve()` precedence), so
  // each is a registered approval half for its door, running the same body.
  for (const [door, action] of Object.entries(MATERIALIZE_AS)) {
    registerProposalExecutor({
      key: door as ProposalExecutor["key"],
      execute: (args) => catchAll.execute(args, action),
    });
  }
  registerProposalExecutor({
    key: "*/*",
    execute: (args) => catchAll.execute(args),
  });
}
