/**
 * A module frame's WRITE (`CellFrameWriteRequest`, already checked and
 * stamped by `createCellFrameHost`) → the pod's governed door, called with
 * the VIEWER'S session:
 *
 *   create_entity   → entities.create
 *   update_entity   → entities.update (a `title`, `properties` or both,
 *                     with `expectedStatus`)
 *   delete_entity   → entities.delete
 *   create_relation → relations.create
 *   run_playbook    → playbooks.run (frame contract 24: its launch choice
 *                     `resolveRunChoice`, the view as the gate's issuer)
 *   run_capability  → capabilities.execute (the view's trust resolved by
 *                     the service: an untrusted cell's run proposes)
 *   start_session   → focusSessions.create (frame contract 39: the goal, in
 *                     the page's space and project; an untrusted cell's
 *                     start proposes)
 *   create_rule     → skills.createRule (frame contract 39: the words as
 *                     its intent, the scope `createRuleFrameScope` names;
 *                     an untrusted cell's rule proposes)
 *   run_command     → intelligence.runCommand (frame contract 39: in the
 *                     page's space; an untrusted cell is refused)
 *   act             → the ONE door its action names (`BLOCK_ACTIONS`,
 *                     `@synap-core/types/actions`): `answer-ask` →
 *                     focusSessions.answerOutput, as the person, only while
 *                     the question is still open (`requireOpen`) and as it
 *                     was shown (`askFingerprint`);
 *                     `set-project-icon` → projects.update `icon`;
 *                     `set-space-icon` → workspaces.setIdentityIcon (only
 *                     `settings.identity.icon`: `workspaces.update` replaces
 *                     the whole settings);
 *                     `approve-proposal` → proposals.approve, bound to the
 *                     revision the card showed (`expectedRevision`, read
 *                     off the fingerprint), with the proof of presence when
 *                     the pod asks for one (`approveProposalFromFrame`): the
 *                     ONE approve door, where an AI's key is refused and the
 *                     review ladder re-checked;
 *                     `reject-proposal` → proposals.reject (`reason`), bound
 *                     to the same revision;
 *                     `stop-session` → focusSessions.detachAgent with
 *                     `removeAs: "stop"` (a child card of a session's room,
 *                     frame contract 44): the agent the card showed comes
 *                     off and its run ends now; an agent no longer on it
 *                     (handed on meanwhile) is stale, never stopped unseen.
 *                     Only a frame its host lets act sends it
 *                     (`CellFrameHostOptions.acts`).
 *
 * Every call carries the host's stamp, never the frame's: `viewContext`
 * (the frame's type and view, from which the pod re-resolves its trust),
 * `source: "user"` and the host's lens. The pod decides
 * (`checkPermissionOrPropose`): an untrusted view's write becomes a proposal.
 *
 * The answer is what the POD said, mapped to approved / proposed / denied
 * (`readWriteAnswer`). Nothing is applied optimistically, and an answer this
 * reader does not recognise is never "approved".
 *
 * An approved write's `data` has ONE shape on every host (the desktop's
 * too), never mixed with `status`:
 *
 *   create_entity   → the entity record the pod returned (unwrapped)
 *   update_entity   → the entity record as the write left it (`id` + `written`)
 *   delete_entity   → `{ id }`
 *   create_relation → the relation record (`id`, both ends, `type`)
 *   act             → `{ result }` (`blockActionAnswer`): `applied`, or a
 *                     denial whose `data.result` says `denied`, `stale` or
 *                     `failed` (`blockActionErrorResult`), with the code the
 *                     door typed it with (`cellBridgeErrorCode`, frame
 *                     contract 36); never thrown on
 *   run_playbook    → `{ sessionId, runId }` of the run that started
 *   run_capability  → `{ result }`, what the run answered
 *   start_session   → `{ sessionId }` (`deduped: true` when an open session
 *                     of the same goal was there and was returned)
 *   create_rule     → `{ ruleId }`
 *   run_command     → `{ threadId, runId }`: the conversation it started
 *
 * A run that waits for the person (a proposal, an agent's held draft, a
 * one-shot's draft filed for review) is `proposed`; a run that did not start
 * (refused, skipped, not found, failed) is `denied` with the pod's sentence.
 */

import {
  blockActionAnswer,
  blockActionErrorResult,
  pickBlockActionInput,
} from "@synap-core/types/actions";
import {
  cellBridgeErrorCode,
  commandArgumentValues,
  createRuleFrameScope,
  SESSION_START_PROPOSED,
  type CellBridgeMutateResult,
  type CellFrameWriteRequest,
} from "@synap-core/types/cell-bridge";
import { proposalRevisionOf } from "@synap-core/types/proposals/card";
import { approveProposalFromFrame } from "../../presence/frame-approval";
import type { ProvePresence } from "../../presence/presence-model";
import { readableError } from "../../../../lib/format";
import type { BridgeClient } from "./html-bridge-reads";

export type WriteAnswer = {
  status?: unknown;
  proposalId?: unknown;
  id?: unknown;
  entity?: Record<string, unknown> | null;
  written?: Record<string, unknown> | null;
  statusMove?: { status?: unknown; proposalId?: unknown } | null;
};

const APPLIED = new Set<unknown>(["created", "updated", "deleted"]);

/** What the frame reads when the pod's answer says neither yes nor no. */
export const UNREAD_WRITE_ANSWER =
  "The pod did not say whether the change was made.";

/** What the frame reads when the pod refused without a sentence of its own. */
export const REFUSED_WRITE_ANSWER = "The pod refused this change.";

/**
 * The pod's answer to one write, as the frame reads it. `dataOf` is the op's
 * `data` (see the header); without it an approved answer carries its id.
 */
export function readWriteAnswer(
  answer: unknown,
  dataOf?: (answer: WriteAnswer) => unknown
): CellBridgeMutateResult {
  const a = (answer ?? {}) as WriteAnswer;
  if (a.status === "proposed") {
    return typeof a.proposalId === "string"
      ? { status: "proposed", proposalId: a.proposalId }
      : { status: "proposed" };
  }
  if (APPLIED.has(a.status)) {
    // An update whose status move was sent for review: the move waits, so
    // the frame must not draw the card in its new column.
    if (a.statusMove?.status === "proposed") {
      return typeof a.statusMove.proposalId === "string"
        ? { status: "proposed", proposalId: a.statusMove.proposalId }
        : { status: "proposed" };
    }
    if (dataOf) return { status: "approved", data: dataOf(a) };
    const id =
      typeof a.entity?.id === "string"
        ? a.entity.id
        : typeof a.id === "string"
          ? a.id
          : undefined;
    return id ? { status: "approved", data: { id } } : { status: "approved" };
  }
  return { status: "denied", error: UNREAD_WRITE_ANSWER };
}

/** What a frame reads when it runs an action on a page that is in no space. */
export const CAPABILITY_RUN_NEEDS_SPACE =
  "This action runs in a space: open one, or open the action's page.";

/**
 * `playbooks.run`'s answer, as the frame reads it: `running` (or a live run
 * already there) started; a proposal, an agent's held draft or a one-shot's
 * draft for review waits for the person; anything else did not start.
 */
export function readPlaybookRunAnswer(answer: unknown): CellBridgeMutateResult {
  const a = (answer ?? {}) as {
    status?: unknown;
    proposalId?: unknown;
    message?: unknown;
    run?: { id?: unknown } | null;
    session?: { id?: unknown } | null;
  };
  const started = () => ({
    ...(typeof a.session?.id === "string" ? { sessionId: a.session.id } : {}),
    ...(typeof a.run?.id === "string" ? { runId: a.run.id } : {}),
  });
  switch (a.status) {
    case "running":
      return { status: "approved", data: started() };
    case "already_running":
      return {
        status: "approved",
        data: { ...started(), alreadyRunning: true },
      };
    case "proposed":
    case "generated":
    case "draft":
      return typeof a.proposalId === "string"
        ? { status: "proposed", proposalId: a.proposalId }
        : { status: "proposed" };
    case "skipped":
      return {
        status: "denied",
        error: typeof a.message === "string" ? a.message : REFUSED_WRITE_ANSWER,
      };
    default:
      return { status: "denied", error: UNREAD_WRITE_ANSWER };
  }
}

/**
 * `capabilities.execute`'s answer (`ExecuteCapabilityResult`), as the frame
 * reads it: `run` ran, `proposed` waits for the person, and a refusal, a
 * failure or a verb that is not there did not run, with the pod's sentence.
 */
export function readCapabilityRunAnswer(
  answer: unknown
): CellBridgeMutateResult {
  const a = (answer ?? {}) as {
    kind?: unknown;
    result?: unknown;
    proposalId?: unknown;
    reason?: unknown;
    message?: unknown;
  };
  switch (a.kind) {
    case "run":
      return { status: "approved", data: { result: a.result ?? null } };
    case "proposed":
      return typeof a.proposalId === "string"
        ? { status: "proposed", proposalId: a.proposalId }
        : { status: "proposed" };
    case "deny":
    case "error":
    case "not_found": {
      const said =
        typeof a.reason === "string"
          ? a.reason
          : typeof a.message === "string"
            ? a.message
            : null;
      return { status: "denied", error: said ?? REFUSED_WRITE_ANSWER };
    }
    default:
      return { status: "denied", error: UNREAD_WRITE_ANSWER };
  }
}

/** A thrown tRPC error, as the client hands it. */
type WriteError = {
  message?: string;
  data?: {
    code?: string | null;
    reasonCode?: string | null;
    pendingProposalId?: string | null;
  } | null;
};

/** What a frame reads when it runs a command on a page that is in no space. */
export const COMMAND_RUN_NEEDS_SPACE =
  "This command runs in a space: open one, or run it from its own page.";

/**
 * `focusSessions.create`'s answer, as the frame reads it: the session it
 * started (or the open one of the same goal it returned, `deduped`).
 * Anything without its id did not start.
 */
export function readSessionStartAnswer(
  answer: unknown
): CellBridgeMutateResult {
  const a = (answer ?? {}) as { id?: unknown; deduped?: unknown };
  if (typeof a.id !== "string") {
    return { status: "denied", error: UNREAD_WRITE_ANSWER };
  }
  return {
    status: "approved",
    data: { sessionId: a.id, ...(a.deduped === true ? { deduped: true } : {}) },
  };
}

/**
 * A start `focusSessions.create` sent for review: the door throws on it (its
 * answer is a session) with `SESSION_START_PROPOSED` and the request it
 * filed, so the frame reads `proposed` with that request. Null for any other
 * error (refused or failed, read as before).
 */
export function sessionStartProposal(
  err: unknown
): CellBridgeMutateResult | null {
  const data = (err as WriteError)?.data;
  if (data?.reasonCode !== SESSION_START_PROPOSED) return null;
  return typeof data.pendingProposalId === "string"
    ? { status: "proposed", proposalId: data.pendingProposalId }
    : { status: "proposed" };
}

/**
 * `skills.createRule`'s verdict (it RETURNS a refusal, never throws one), as
 * the frame reads it: `created` with the rule's id, `proposed` with its
 * request, `denied` with the pod's sentence (a compile refusal names its
 * clause there). Anything else did not make a rule.
 */
export function readRuleCreateAnswer(answer: unknown): CellBridgeMutateResult {
  const a = (answer ?? {}) as {
    status?: unknown;
    ruleId?: unknown;
    proposalId?: unknown;
    reason?: unknown;
  };
  switch (a.status) {
    case "created":
      return typeof a.ruleId === "string"
        ? { status: "approved", data: { ruleId: a.ruleId } }
        : { status: "denied", error: UNREAD_WRITE_ANSWER };
    case "proposed":
      return typeof a.proposalId === "string"
        ? { status: "proposed", proposalId: a.proposalId }
        : { status: "proposed" };
    case "denied":
      return {
        status: "denied",
        error: typeof a.reason === "string" ? a.reason : REFUSED_WRITE_ANSWER,
      };
    default:
      return { status: "denied", error: UNREAD_WRITE_ANSWER };
  }
}

/**
 * `intelligence.runCommand`'s answer, as the frame reads it: the
 * conversation the run started. Anything without its thread did not run.
 */
export function readCommandRunAnswer(answer: unknown): CellBridgeMutateResult {
  const a = (answer ?? {}) as { threadId?: unknown; runId?: unknown };
  if (typeof a.threadId !== "string") {
    return { status: "denied", error: UNREAD_WRITE_ANSWER };
  }
  return {
    status: "approved",
    data: {
      threadId: a.threadId,
      ...(typeof a.runId === "string" ? { runId: a.runId } : {}),
    },
  };
}

/**
 * A refusal the pod TYPED as one (FORBIDDEN) is a denial with its sentence;
 * any other failure is thrown on, and the frame host answers it as a denial
 * with the error's text (`cellBridgeErrorText`).
 */
function deniedOrThrow(err: unknown): CellBridgeMutateResult {
  const e = err as WriteError;
  if (e?.data?.code === "FORBIDDEN") {
    const detail = readableError(e.message);
    return detail
      ? { status: "denied", error: detail }
      : { status: "denied", error: REFUSED_WRITE_ANSWER };
  }
  throw err;
}

/** The header lens for a call the pod reads its space from. */
function lensContext(request: CellFrameWriteRequest) {
  const ws = request.lens.workspaceId;
  return ws ? { context: { workspaceId: ws } } : undefined;
}

/** A door's thrown refusal → the person's result, its words and its code. */
function actRefusal(err: unknown): CellBridgeMutateResult {
  const code = cellBridgeErrorCode(err);
  return blockActionAnswer(blockActionErrorResult(err), {
    error: readableError((err as WriteError)?.message),
    ...(code ? { code } : {}),
  });
}

/** What the frame reads when an approval names no revision it was shown. */
export const ACT_NEEDS_REVISION =
  "This request could not be decided here: the card did not say which version it showed.";

/** What the frame reads when the pod approved but the change did not apply. */
export const APPROVAL_NOT_APPLIED =
  "Approved, but the change could not be applied. Open the request to see why.";

/**
 * What `proposals.approve` answered, as the card reads it: `success: true`
 * applied (a large request queued for the background job too: the decision
 * is taken). Anything else did not apply (a failed apply handed back,
 * `success: false`): failed, never applied.
 */
function approvalActAnswer(answer: unknown): CellBridgeMutateResult {
  return (answer as { success?: unknown } | null)?.success === true
    ? blockActionAnswer("applied")
    : blockActionAnswer("failed", { error: APPROVAL_NOT_APPLIED });
}

/**
 * A block's action (`act`) → the one door the action table names. The input
 * is checked against that action's own rule first (nothing is sent on a
 * refusal); the door's refusal is the person's result (`stale`, `denied`,
 * `failed`), with its sentence only when it is a readable one.
 */
async function actForFrame(
  client: BridgeClient,
  payload: Extract<CellFrameWriteRequest, { op: "act" }>["payload"],
  doors: FrameWriteDoors
): Promise<CellBridgeMutateResult> {
  const picked = pickBlockActionInput(payload.action, payload.input);
  if (!picked.ok) return blockActionAnswer("denied", { error: picked.error });
  switch (picked.action) {
    case "answer-ask": {
      const { slot, text, value } = picked.input;
      try {
        await client.focusSessions.answerOutput.mutate({
          sessionId: payload.subjectId,
          expectedLabel: slot,
          ...(text !== undefined ? { text } : {}),
          // The door parses it (`AskAnswerValueSchema`): a bad one is refused.
          ...(value !== undefined
            ? {
                value: value as Parameters<
                  BridgeClient["focusSessions"]["answerOutput"]["mutate"]
                >[0]["value"],
              }
            : {}),
          askFingerprint: payload.fingerprint,
          requireOpen: true,
        });
      } catch (err) {
        return actRefusal(err);
      }
      return blockActionAnswer("applied");
    }
    case "set-project-icon":
    case "set-space-icon": {
      const { icon } = picked.input;
      // The rule makes `icon` required (`oneOf`); never read an absent one as
      // "clear the icon".
      if (icon === undefined)
        return blockActionAnswer("denied", {
          error: `"${picked.action}" needs icon.`,
        });
      try {
        const answer =
          picked.action === "set-project-icon"
            ? await client.projects.update.mutate({
                id: payload.subjectId,
                icon,
              })
            : await client.workspaces.setIdentityIcon.mutate({
                workspaceId: payload.subjectId,
                icon,
              });
        return iconActAnswer(answer);
      } catch (err) {
        return actRefusal(err);
      }
    }
    case "approve-proposal": {
      // The revision the card showed: an approval never lands on a version
      // the person did not see (the door refuses it: stale).
      const expectedRevision = proposalRevisionOf(payload.fingerprint);
      if (expectedRevision === null)
        return blockActionAnswer("denied", { error: ACT_NEEDS_REVISION });
      let answer: unknown;
      try {
        answer = await approveProposalFromFrame({
          client,
          proposalId: payload.subjectId,
          expectedRevision,
          ...(doors.prove ? { prove: doors.prove } : {}),
        });
      } catch (err) {
        return actRefusal(err);
      }
      return approvalActAnswer(answer);
    }
    case "reject-proposal": {
      const { reason } = picked.input;
      // Bound like Approve: a request revised since the card drew it is
      // refused (stale), never rejected unseen.
      const expectedRevision = proposalRevisionOf(payload.fingerprint);
      if (expectedRevision === null)
        return blockActionAnswer("denied", { error: ACT_NEEDS_REVISION });
      try {
        await client.proposals.reject.mutate({
          proposalId: payload.subjectId,
          expectedRevision,
          ...(reason !== undefined ? { reason } : {}),
        });
      } catch (err) {
        return actRefusal(err);
      }
      return blockActionAnswer("applied");
    }
    case "stop-session": {
      const { agentId } = picked.input;
      // Bound by the card's read: the agent the person was shown, nobody else.
      if (agentId !== payload.fingerprint)
        return blockActionAnswer("stale", { error: CHILD_MOVED_ON });
      let answer: { removed?: unknown };
      try {
        answer = await client.focusSessions.detachAgent.mutate({
          id: payload.subjectId,
          agentId,
          removeAs: "stop",
        });
      } catch (err) {
        return actRefusal(err);
      }
      // Nothing came off: the run was handed on, or already ended.
      return answer?.removed === true
        ? blockActionAnswer("applied")
        : blockActionAnswer("stale", { error: CHILD_MOVED_ON });
    }
  }
}

/** What the frame reads when the run it would stop is no longer the agent's. */
export const CHILD_MOVED_ON =
  "This work is no longer run by that agent. Look again before stopping it.";

/**
 * What an icon door answered, as the frame reads it: `updated` applied,
 * `proposed` sent for review (with its proposal), anything else is NOT an
 * applied icon: the picker keeps the old one and says so (`failed`).
 */
function iconActAnswer(answer: unknown): CellBridgeMutateResult {
  const a = (answer ?? {}) as { status?: unknown; proposalId?: unknown };
  if (a.status === "updated") return blockActionAnswer("applied");
  if (a.status === "proposed") {
    return blockActionAnswer("proposed", {
      ...(typeof a.proposalId === "string" ? { proposalId: a.proposalId } : {}),
    });
  }
  return blockActionAnswer("failed", { error: UNREAD_WRITE_ANSWER });
}

/**
 * The request a card's act just DECIDED (approved or rejected, applied), so
 * the console reads its proposals and what needs the person again (the Review
 * list, the needs-you count), as a page's decision does. Null for anything
 * else: a refusal changed nothing. Pure.
 */
export function proposalDecidedBy(
  request: CellFrameWriteRequest,
  result: CellBridgeMutateResult
): string | null {
  if (request.op !== "act" || result.status !== "approved") return null;
  const { action, subjectId } = request.payload;
  return action === "approve-proposal" || action === "reject-proposal"
    ? subjectId
    : null;
}

/** What the host lends a write beyond its client. */
export interface FrameWriteDoors {
  /**
   * Asks the person for a proof of presence when the pod refuses an approval
   * for one (the console's presence dialog, `usePresence().prove`). Absent:
   * an approval goes without a proof and the pod decides.
   */
  prove?: ProvePresence;
}

/** One checked, stamped write → the pod's governed door → its answer. */
export async function writeForFrame(
  client: BridgeClient,
  request: CellFrameWriteRequest,
  doors: FrameWriteDoors = {}
): Promise<CellBridgeMutateResult> {
  const { viewContext, source } = request;
  try {
    switch (request.op) {
      case "create_entity": {
        const p = request.payload;
        return readWriteAnswer(
          await client.entities.create.mutate(
            {
              profileSlug: p.profileSlug,
              ...(p.title !== undefined ? { title: p.title } : {}),
              ...(p.properties !== undefined
                ? { properties: p.properties }
                : {}),
              source,
              viewContext,
            },
            lensContext(request)
          ),
          (a) => a.entity ?? (typeof a.id === "string" ? { id: a.id } : {})
        );
      }
      case "update_entity": {
        const p = request.payload;
        return readWriteAnswer(
          await client.entities.update.mutate(
            {
              id: p.id,
              ...(p.title !== undefined ? { title: p.title } : {}),
              ...(p.properties !== undefined
                ? { properties: p.properties }
                : {}),
              ...(p.expectedStatus !== undefined
                ? { expectedStatus: p.expectedStatus }
                : {}),
              source,
              viewContext,
            },
            lensContext(request)
          ),
          (a) => ({ ...(a.written ?? {}), id: p.id })
        );
      }
      case "delete_entity": {
        const { id } = request.payload;
        return readWriteAnswer(
          await client.entities.delete.mutate(
            { id, source, viewContext },
            lensContext(request)
          ),
          () => ({ id })
        );
      }
      case "create_relation": {
        const p = request.payload;
        const ws = request.lens.workspaceId;
        return readWriteAnswer(
          await client.relations.create.mutate({
            sourceEntityId: p.sourceEntityId,
            targetEntityId: p.targetEntityId,
            type: p.type,
            viewContext,
            ...(ws ? { workspaceId: ws } : {}),
          }),
          (a) => ({
            ...(typeof a.id === "string" ? { id: a.id } : {}),
            sourceEntityId: p.sourceEntityId,
            targetEntityId: p.targetEntityId,
            type: p.type,
          })
        );
      }
      case "run_playbook": {
        const p = request.payload;
        const ws = request.lens.workspaceId;
        return readPlaybookRunAnswer(
          await client.playbooks.run.mutate({
            playbookId: p.playbookId,
            ...(p.params !== undefined ? { params: p.params } : {}),
            // The run lands in the playbook's own space unless the page is in
            // one (the door's ladder decides; the header is its last rung).
            ...(ws ? { workspaceId: ws } : {}),
            source,
            viewContext,
          })
        );
      }
      case "run_capability": {
        const p = request.payload;
        const ws = request.lens.workspaceId;
        // The execute door runs in a space: on a pod-wide page the action
        // opens its own page instead (the frame's choice), never a guess.
        if (!ws) return { status: "denied", error: CAPABILITY_RUN_NEEDS_SPACE };
        return readCapabilityRunAnswer(
          await client.capabilities.execute.mutate({
            verbId: p.verbId,
            workspaceId: ws,
            ...(p.params !== undefined ? { parameters: p.params } : {}),
            viewContext,
          })
        );
      }
      case "start_session": {
        const p = request.payload;
        const { workspaceId, projectId } = request.lens;
        try {
          return readSessionStartAnswer(
            await client.focusSessions.create.mutate({
              goal: p.goal,
              // The page's space and project, never the frame's.
              ...(workspaceId ? { workspaceId } : {}),
              ...(projectId ? { projectId } : {}),
              viewContext,
            })
          );
        } catch (err) {
          const proposed = sessionStartProposal(err);
          if (proposed) return proposed;
          throw err;
        }
      }
      case "create_rule": {
        const p = request.payload;
        // The scope kind is the frame's; the space is the page's, never one
        // the frame names.
        const scoped = createRuleFrameScope(p.scope, request.lens);
        if (!scoped.ok) return { status: "denied", error: scoped.error };
        return readRuleCreateAnswer(
          await client.skills.createRule.mutate(
            { intent: p.text, scope: scoped.scope, viewContext },
            lensContext(request)
          )
        );
      }
      case "run_command": {
        const p = request.payload;
        // The run door runs in a space: on a pod-wide page the command opens
        // its own page instead (the frame's choice), never a guess.
        if (!request.lens.workspaceId)
          return { status: "denied", error: COMMAND_RUN_NEEDS_SPACE };
        const values = commandArgumentValues(p.argumentValues);
        if (!values.ok) return { status: "denied", error: values.error };
        return readCommandRunAnswer(
          await client.intelligence.runCommand.mutate(
            {
              commandId: p.commandId,
              argumentValues: values.values,
              viewContext,
            },
            lensContext(request)
          )
        );
      }
      case "act":
        return await actForFrame(client, request.payload, doors);
      default: {
        // Every op of the one write table has a case: a new op fails the build here.
        const unanswered: never = request;
        throw new Error(
          `"${String((unanswered as { op?: unknown }).op)}" has no write here.`
        );
      }
    }
  } catch (err) {
    return deniedOrThrow(err);
  }
}
