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
 *   capture_text    → capture.submit (frame contract 69: the words, kept
 *                     first as typed; the pod's own wait for them is
 *                     `CELL_BRIDGE_WRITE_WAIT_MS`; an untrusted cell is
 *                     refused before anything is stored)
 *   keep_link       → library.add (frame contract 69: ONE link, in the
 *                     page's space and project; an untrusted cell is
 *                     refused before anything is stored)
 *   create_document → documents.create (frame contract 75: an empty
 *                     markdown document in the page's space, named by the
 *                     door when no title is given; an untrusted cell is
 *                     refused before anything is stored)
 *   create_view     → views.create (frame contract 75: a view of a type a
 *                     person can create, in the page's space and project; a
 *                     structured one shows the kind `profileSlug` names,
 *                     looked up first with profiles.get; an unknown type or
 *                     kind is refused before anything is stored, and an
 *                     untrusted cell is refused by the door)
 *   send_line       → sendLine.send (frame contract 72: a typed line into a
 *                     goal's, record's, document's or session's conversation,
 *                     in the person's name; a person-gesture op, and the
 *                     view's trust is stamped too: an untrusted view is
 *                     refused before anything is stored)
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
 *                     frame contract 49): the agent the card showed comes
 *                     off and its run ends now; an agent no longer on it
 *                     (handed on meanwhile) is stale, never stopped unseen.
 *                     `attest-ask` → focusSessions.attestOutput (an act
 *                     ask's "I did this", as it was shown).
 *                     The room's actions (frame contract 50), each the
 *                     door the browser's room calls, as the person:
 *                     `react-to-message` → chat.toggleReaction,
 *                     `pin-message` / `unpin-message` →
 *                     chat.setMessagePinned, `edit-message` →
 *                     chat.updateMessage, `delete-message` →
 *                     chat.deleteMessage, `start-thread` →
 *                     chat.createChannel (a branch of the room, in the
 *                     page's space; answered with its `id`),
 *                     `answer-route-choice` → chat.answerRouteChoice,
 *                     `settle-relayed-answer` → focusSessions.answerOutput
 *                     (`confirmRelayed` / `rejectRelayed`),
 *                     `trigger-automation` → automations.trigger (in the
 *                     page's space; answered with its run's `id`),
 *                     `add-room-member` / `remove-room-member` →
 *                     chat.addRoomMember / chat.removeRoomMember,
 *                     `bind-room` → chat.updateChannel (the record the
 *                     room is about).
 *                     Only a frame its host lets act sends it
 *                     (`CellFrameHostOptions.acts`).
 *   attach_file     → the pod's upload door (`POST /api/files/upload`, the
 *                     person's session, in the page's space; frame contract
 *                     45), answered `{ entityId, fileName, mimeType, size }`.
 *                     A person-gesture op: only a frame its host lets act.
 *
 *   save_slides     → documents.saveSlides (frame contract 66), as the person,
 *                     only for the document THIS frame was opened on
 *                     (`FrameWriteDoors.documentId`), answered `{ revision }`;
 *                     a deck changed since is denied with
 *                     `data.result: "conflict"`.
 *   save_page       → documents.savePageLayout (frame contract 73), as
 *                     `save_slides`, for a page's sections, columns and blocks.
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
 *   capture_text    → `approved` `{ result: "structured", sessionId,
 *                     proposalId, applied: true }` (a rule of the person's
 *                     said yes) or `{ result: "kept_as_typed", why, ai,
 *                     sourceDocumentId, sessionId }` (the words are saved as
 *                     typed: a SUCCESS, never `proposed`, never a failure);
 *                     `proposed` (with its proposal) when the organised
 *                     version waits for the person's yes
 *   keep_link       → `approved` `{ itemId, deduplicated }` (a link already
 *                     kept is a success too)
 *   create_document → `approved` `{ documentId }`
 *   create_view     → `approved` `{ viewId, documentId? }` (`documentId`
 *                     for a whiteboard), or `proposed` when the pod holds
 *                     the view for review; a type or kind that cannot be
 *                     made, or an untrusted cell, is `denied` with its
 *                     sentence
 *   send_line       → `approved` `{ conversationId, messageId, delivery }`
 *                     (the line is stored in every delivery); a refusal the
 *                     pod typed (FORBIDDEN, BAD_REQUEST, NOT_FOUND, or a
 *                     CONFLICT read as BAD_REQUEST) is `denied` with its
 *                     sentence, that `code` and `data.reason`; any other
 *                     failure is thrown on with no code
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
  createViewFrameType,
  SEND_LINE_TARGET_KINDS,
  SESSION_START_PROPOSED,
  type CellBridgeMutateResult,
  type CellFrameWriteRequest,
  type SendLineTargetKind,
} from "@synap-core/types/cell-bridge";
import { proposalRevisionOf } from "@synap-core/types/proposals/card";
import { approveProposalFromFrame } from "../../presence/frame-approval";
import {
  uploadSessionFile,
  type SentFile,
} from "../../command-bar/attach-model";
import { podUrl } from "../../../../lib/pod-address";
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

const CAPTURE_WHY = new Set<unknown>([
  "ai_unavailable",
  "question",
  "nothing_found",
  "filing_failed",
]);

/**
 * `capture.submit`'s answer, as the frame reads it. The words are always
 * saved FIRST, so no answer here says "not saved":
 *  - `structured` applied (a rule of the person's said yes): approved;
 *  - `structured` whose organised version waits: proposed, with its proposal;
 *  - `kept_as_typed`: approved. The words are kept as typed, and `why`, `ai`
 *    and `sourceDocumentId` say how (a success, never proposed or denied).
 * Anything else did not say what was kept.
 */
export function readCaptureTextAnswer(answer: unknown): CellBridgeMutateResult {
  const a = (answer ?? {}) as {
    result?: unknown;
    sessionId?: unknown;
    proposalId?: unknown;
    applied?: unknown;
    why?: unknown;
    ai?: unknown;
    sourceDocumentId?: unknown;
  };
  const sessionId = typeof a.sessionId === "string" ? a.sessionId : null;
  if (a.result === "structured") {
    const proposalId = typeof a.proposalId === "string" ? a.proposalId : null;
    const data = {
      result: "structured",
      sessionId,
      proposalId,
      applied: a.applied === true,
    };
    if (a.applied === true) return { status: "approved", data };
    return proposalId
      ? { status: "proposed", proposalId, data }
      : { status: "proposed", data };
  }
  if (
    a.result === "kept_as_typed" &&
    CAPTURE_WHY.has(a.why) &&
    typeof a.sourceDocumentId === "string"
  ) {
    return {
      status: "approved",
      data: {
        result: "kept_as_typed",
        why: a.why,
        sourceDocumentId: a.sourceDocumentId,
        sessionId,
        ai: a.ai ?? null,
      },
    };
  }
  return { status: "denied", error: UNREAD_WRITE_ANSWER };
}

/** What a frame reads when the link it sent is not one the Library keeps. */
export const KEEP_LINK_NOT_WEB =
  "That is not a web link: only http and https links can be kept.";

/** What a frame reads when the Library refused a link for another reason. */
export const KEEP_LINK_REFUSED = "This link could not be kept.";

/**
 * `library.add`'s answer for ONE link, as the frame reads it: kept (or
 * already kept: `deduplicated`) is approved with its item; a refusal is
 * denied with its words (`invalid_url`: not http(s), refused at
 * `stage.ts` before anything is stored). An answer naming neither did not
 * say.
 */
export function readKeepLinkAnswer(answer: unknown): CellBridgeMutateResult {
  const a = (answer ?? {}) as {
    staged?: Array<{ itemId?: unknown; deduplicated?: unknown }>;
    refused?: Array<{ reason?: unknown }>;
  };
  const kept = a.staged?.[0];
  if (kept && typeof kept.itemId === "string") {
    return {
      status: "approved",
      data: { itemId: kept.itemId, deduplicated: kept.deduplicated === true },
    };
  }
  const refused = a.refused?.[0];
  if (refused) {
    return {
      status: "denied",
      error:
        refused.reason === "invalid_url"
          ? KEEP_LINK_NOT_WEB
          : KEEP_LINK_REFUSED,
      // The Library refused the link itself: nothing was stored.
      code: "BAD_REQUEST",
    };
  }
  return { status: "denied", error: UNREAD_WRITE_ANSWER };
}

/**
 * `documents.create`'s answer, as the frame reads it: the new document's id.
 * An answer without one did not say a document was made.
 */
export function readCreateDocumentAnswer(
  answer: unknown
): CellBridgeMutateResult {
  const a = (answer ?? {}) as { document?: { id?: unknown } | null };
  return typeof a.document?.id === "string"
    ? { status: "approved", data: { documentId: a.document.id } }
    : { status: "denied", error: UNREAD_WRITE_ANSWER };
}

/**
 * `views.create`'s answer, as the frame reads it: the new view (and its
 * document, for a whiteboard); `proposed` when the pod holds it for review.
 */
export function readCreateViewAnswer(answer: unknown): CellBridgeMutateResult {
  const a = (answer ?? {}) as {
    status?: unknown;
    proposalId?: unknown;
    view?: { id?: unknown } | null;
    documentId?: unknown;
  };
  if (a.status === "proposed")
    return typeof a.proposalId === "string"
      ? { status: "proposed", proposalId: a.proposalId }
      : { status: "proposed" };
  if (a.status === "created" && typeof a.view?.id === "string")
    return {
      status: "approved",
      data: {
        viewId: a.view.id,
        ...(typeof a.documentId === "string"
          ? { documentId: a.documentId }
          : {}),
      },
    };
  return { status: "denied", error: UNREAD_WRITE_ANSWER };
}

/** What a frame reads when the kind it named for a view is not there. */
export const CREATE_VIEW_NO_KIND =
  "This view shows one kind of record: name a kind that exists.";

/** What a frame reads when a structured view names no kind. */
export const CREATE_VIEW_NEEDS_KIND =
  "This view shows one kind of record: name the kind.";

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

/**
 * A keep's thrown refusal (`capture_text`, `keep_link`), WITH its code: the
 * bar offers "try again" only for a code that proves nothing was stored. Both
 * doors refuse (FORBIDDEN, BAD_REQUEST) before they store. Anything else is
 * thrown on and reaches the frame with no such code.
 */
function keepRefusal(err: unknown): CellBridgeMutateResult {
  const denied = deniedOrThrow(err);
  return { ...denied, code: "FORBIDDEN" };
}

/** What the frame reads when it names a kind of conversation the pod has none of. */
export const SEND_LINE_UNKNOWN_KIND =
  "This line cannot be sent there: it is not a goal, a record, a document or a session.";

/**
 * `sendLine.send`'s answer, as the frame reads it: the conversation and the
 * message the line became, and what became of it. An answer without both ids
 * did not say the line was stored.
 */
export function readSendLineAnswer(answer: unknown): CellBridgeMutateResult {
  const a = (answer ?? {}) as {
    conversationId?: unknown;
    messageId?: unknown;
    delivery?: unknown;
  };
  if (typeof a.conversationId !== "string" || typeof a.messageId !== "string")
    return { status: "denied", error: UNREAD_WRITE_ANSWER };
  return {
    status: "approved",
    data: {
      conversationId: a.conversationId,
      messageId: a.messageId,
      delivery: a.delivery,
    },
  };
}

/** The codes `sendLine.send` refuses with BEFORE it stores anything. */
const SEND_LINE_REFUSAL_CODES = new Set([
  "FORBIDDEN",
  "BAD_REQUEST",
  "NOT_FOUND",
]);

/**
 * A refusal `sendLine.send` TYPED, with its code and the pod's reason. The
 * pod checks everything before it stores the words, so each of these proves
 * nothing was stored: FORBIDDEN, BAD_REQUEST and NOT_FOUND carry their own
 * code, and a CONFLICT (the question is no longer the open one) is not in the
 * bridge's code set, so it is read as BAD_REQUEST with its reason kept (as is
 * PRECONDITION_FAILED, a session with no room).
 * Anything else (a lost connection, a 500, a code this does not know) is
 * thrown on and reaches the frame with NO code: it is not known whether the
 * line was stored.
 */
function sendLineRefusal(err: unknown): CellBridgeMutateResult {
  const e = err as WriteError;
  const raw = e?.data?.code;
  // No room to speak in (PRECONDITION_FAILED) is decided before the store too.
  const code =
    raw === "CONFLICT" || raw === "PRECONDITION_FAILED" ? "BAD_REQUEST" : raw;
  if (typeof code !== "string" || !SEND_LINE_REFUSAL_CODES.has(code)) throw err;
  const reason = e?.data?.reasonCode;
  return {
    status: "denied",
    error: readableError(e.message) ?? REFUSED_WRITE_ANSWER,
    code: code as "FORBIDDEN" | "BAD_REQUEST" | "NOT_FOUND",
    ...(typeof reason === "string" ? { data: { reason } } : {}),
  };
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
  doors: FrameWriteDoors,
  lens: CellFrameWriteRequest["lens"]
): Promise<CellBridgeMutateResult> {
  const picked = pickBlockActionInput(payload.action, payload.input);
  if (!picked.ok) return blockActionAnswer("denied", { error: picked.error });
  switch (picked.action) {
    case "answer-ask": {
      const { slot, text, value, askVersion } = picked.input;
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
          // The version the card showed: a revised question is refused (stale).
          ...(askVersion !== undefined ? { askVersion } : {}),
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
      const { reason, reasonCode } = picked.input;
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
          // The "why" chip (frame contract 50); the door parses its enum and
          // refuses one it does not know.
          ...(reasonCode !== undefined
            ? {
                reasonCode: reasonCode as NonNullable<
                  Parameters<
                    BridgeClient["proposals"]["reject"]["mutate"]
                  >[0]["reasonCode"]
                >,
              }
            : {}),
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
    case "attest-ask": {
      // An act ask's "I did this" (frame contract 50): the person's word,
      // as the ask was shown (the door refuses a changed question).
      const { slot, askVersion } = picked.input;
      try {
        await client.focusSessions.attestOutput.mutate({
          sessionId: payload.subjectId,
          expectedLabel: slot,
          askFingerprint: payload.fingerprint,
          ...(askVersion !== undefined ? { askVersion } : {}),
        });
      } catch (err) {
        return actRefusal(err);
      }
      return blockActionAnswer("applied");
    }
    // ── The room's actions (frame contract 50): each the ONE door the
    // browser's room calls, as the person; the door re-checks who may.
    case "react-to-message": {
      try {
        await client.chat.toggleReaction.mutate({
          messageId: payload.subjectId,
          emoji: picked.input.emoji,
        });
      } catch (err) {
        return actRefusal(err);
      }
      return blockActionAnswer("applied");
    }
    case "pin-message":
    case "unpin-message": {
      try {
        await client.chat.setMessagePinned.mutate({
          messageId: payload.subjectId,
          pinned: picked.action === "pin-message",
        });
      } catch (err) {
        return actRefusal(err);
      }
      return blockActionAnswer("applied");
    }
    case "edit-message": {
      try {
        await client.chat.updateMessage.mutate({
          messageId: payload.subjectId,
          content: picked.input.content,
        });
      } catch (err) {
        return actRefusal(err);
      }
      return blockActionAnswer("applied");
    }
    case "delete-message": {
      try {
        await client.chat.deleteMessage.mutate({
          messageId: payload.subjectId,
        });
      } catch (err) {
        return actRefusal(err);
      }
      return blockActionAnswer("applied");
    }
    case "start-thread": {
      // A thread is a branch of the room, made in the page's space (the
      // door refuses a parent the person cannot read, or of another space).
      const { messageId, title } = picked.input;
      let answer: { channelId?: unknown };
      try {
        answer = await client.chat.createChannel.mutate(
          {
            parentChannelId: payload.subjectId,
            branchedFromMessageId: messageId,
            branchPurpose: "Thread",
            title: title ?? "Thread",
            inheritContext: true,
          },
          lens.workspaceId
            ? { context: { workspaceId: lens.workspaceId } }
            : undefined
        );
      } catch (err) {
        return actRefusal(err);
      }
      return typeof answer?.channelId === "string"
        ? blockActionAnswer("applied", { id: answer.channelId })
        : blockActionAnswer("failed", { error: UNREAD_WRITE_ANSWER });
    }
    case "answer-route-choice": {
      const { choiceMessageId, agentUserId } = picked.input;
      let answer: { status?: unknown; reason?: unknown };
      try {
        answer = await client.chat.answerRouteChoice.mutate({
          channelId: payload.subjectId,
          choiceMessageId,
          agentUserId,
        });
      } catch (err) {
        return actRefusal(err);
      }
      if (answer?.status === "started") return blockActionAnswer("applied");
      // Answered meanwhile, or the agent is no longer one to pick: the card
      // is out of date, never "failed".
      return blockActionAnswer("stale", { error: ROUTE_CHOICE_MOVED_ON });
    }
    case "settle-relayed-answer": {
      const { slot, verdict, askVersion } = picked.input;
      if (verdict !== "confirm" && verdict !== "reject")
        return blockActionAnswer("denied", {
          error: `"settle-relayed-answer" verdict is confirm or reject.`,
        });
      try {
        await client.focusSessions.answerOutput.mutate({
          sessionId: payload.subjectId,
          expectedLabel: slot,
          ...(askVersion !== undefined ? { askVersion } : {}),
          ...(verdict === "confirm"
            ? { confirmRelayed: true }
            : { rejectRelayed: true }),
        });
      } catch (err) {
        return actRefusal(err);
      }
      return blockActionAnswer("applied");
    }
    case "trigger-automation": {
      // In the page's space (the door refuses another one); governed like
      // every run: a run that waits for review is proposed.
      let answer: { status?: unknown; runId?: unknown; proposalId?: unknown };
      try {
        answer = await client.automations.trigger.mutate({
          id: payload.subjectId,
          ...(lens.workspaceId ? { workspaceId: lens.workspaceId } : {}),
        });
      } catch (err) {
        return actRefusal(err);
      }
      if (answer?.status === "triggered")
        return blockActionAnswer(
          "applied",
          typeof answer.runId === "string" ? { id: answer.runId } : {}
        );
      if (answer?.status === "proposed")
        return blockActionAnswer(
          "proposed",
          typeof answer.proposalId === "string"
            ? { proposalId: answer.proposalId }
            : {}
        );
      return blockActionAnswer("failed", { error: UNREAD_WRITE_ANSWER });
    }
    // Who is in the room, and what it is about (frame contract 50): the
    // doors the room's own manage panel calls; each decides who may.
    case "add-room-member":
    case "remove-room-member": {
      const input = {
        channelId: payload.subjectId,
        userId: picked.input.userId,
      };
      try {
        if (picked.action === "add-room-member")
          await client.chat.addRoomMember.mutate(input);
        else await client.chat.removeRoomMember.mutate(input);
      } catch (err) {
        return actRefusal(err);
      }
      return blockActionAnswer("applied");
    }
    case "bind-room": {
      try {
        await client.chat.updateChannel.mutate({
          channelId: payload.subjectId,
          contextObjectType: "entity",
          contextObjectId: picked.input.entityId,
        });
      } catch (err) {
        return actRefusal(err);
      }
      return blockActionAnswer("applied");
    }
  }
}

/** What the frame reads when the route choice it answers was settled meanwhile. */
export const ROUTE_CHOICE_MOVED_ON =
  "This choice was already answered, or that agent can no longer take it.";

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
  /**
   * The upload door an attachment goes through (frame contract 50,
   * `attach_file`). Absent: the pod's own (`POST /api/files/upload`, the
   * person's session, `uploadSessionFile`). Tests stand one in.
   */
  uploadFile?: (p: {
    file: Blob;
    fileName: string;
    workspaceId: string;
  }) => Promise<SentFile>;
  /** The document the frame was opened on: the only one it may save. */
  documentId?: string | null;
}

/** What a frame reads when it saves slides of another document than its own. */
export const NOT_THIS_DECK = "These are not the slides this page opened.";

/** The same, for a page. */
export const NOT_THIS_PAGE = "This is not the page this editor opened.";

/** What a frame reads when it attaches a file on a page that is in no space. */
export const ATTACH_NEEDS_SPACE =
  "A file is attached in a space: open the room from its space.";
/** What a frame reads when the upload door refused the file. */
export const ATTACH_REFUSED = "The file could not be attached.";

/** A checked base64 payload's bytes (`base64!` was checked by the host). */
function bytesOfBase64(data: string) {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * A room's attachment (`attach_file`, frame contract 50) → the pod's upload
 * door, in the page's space, as the person. Answered with what the room's
 * send carries (`RoomUploadedFile`: `entityId`, `fileName`, `mimeType`,
 * `size`); a refusal is denied with the door's status in its words.
 */
async function attachForFrame(
  payload: Extract<CellFrameWriteRequest, { op: "attach_file" }>["payload"],
  lens: CellFrameWriteRequest["lens"],
  doors: FrameWriteDoors
): Promise<CellBridgeMutateResult> {
  const workspaceId = lens.workspaceId;
  if (!workspaceId) return { status: "denied", error: ATTACH_NEEDS_SPACE };
  const bytes = bytesOfBase64(payload.data);
  const file = new Blob([bytes], { type: payload.mimeType });
  const sent = await (
    doors.uploadFile ??
    ((p) =>
      uploadSessionFile({
        podUrl: podUrl(),
        file: p.file,
        fileName: p.fileName,
        workspaceId: p.workspaceId,
        channelId: null,
      }))
  )({ file, fileName: payload.fileName, workspaceId });
  if (!sent.ok) {
    return {
      status: "denied",
      error:
        sent.status === 413
          ? "The file is too large to attach."
          : sent.status === 415 || sent.status === 400
            ? "This kind of file cannot be attached."
            : ATTACH_REFUSED,
    };
  }
  return {
    status: "approved",
    data: {
      entityId: sent.fileId,
      fileName: payload.fileName,
      mimeType: payload.mimeType,
      size: bytes.length,
    },
  };
}

/**
 * What a person edited by hand → its document's one save door, and only for
 * the document this frame was opened on. A document changed since it was read
 * is an answer the editor acts on, not a failure: `data.result: "conflict"`.
 */
async function saveEditedForFrame(
  documentId: string,
  doors: FrameWriteDoors,
  notThisOne: string,
  save: () => Promise<{ revision: number }>
): Promise<CellBridgeMutateResult> {
  if (!doors.documentId || documentId !== doors.documentId)
    return { status: "denied", error: notThisOne, code: "FORBIDDEN" };
  try {
    const { revision } = await save();
    return { status: "approved", data: { revision } };
  } catch (err) {
    const e = err as WriteError;
    if (e?.data?.code !== "CONFLICT") throw err;
    return {
      status: "denied",
      error: readableError(e.message) ?? REFUSED_WRITE_ANSWER,
      data: { result: "conflict" },
    };
  }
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
      case "capture_text": {
        const p = request.payload;
        try {
          return readCaptureTextAnswer(
            await client.capture.submit.mutate(
              { text: p.text, viewContext },
              lensContext(request)
            )
          );
        } catch (err) {
          return keepRefusal(err);
        }
      }
      case "keep_link": {
        const p = request.payload;
        const { projectId } = request.lens;
        try {
          return readKeepLinkAnswer(
            await client.library.add.mutate(
              {
                items: [{ kind: "url", url: p.url }],
                // The page's project, never the frame's; its space rides the
                // header (`lensContext`).
                ...(projectId ? { projectId } : {}),
                viewContext,
              },
              lensContext(request)
            )
          );
        } catch (err) {
          return keepRefusal(err);
        }
      }
      case "create_document": {
        const p = request.payload;
        try {
          return readCreateDocumentAnswer(
            await client.documents.create.mutate(
              {
                // No title: the door names it ("Untitled").
                ...(p.title !== undefined ? { title: p.title } : {}),
                type: "markdown",
                viewContext,
              },
              lensContext(request)
            )
          );
        } catch (err) {
          return keepRefusal(err);
        }
      }
      case "create_view": {
        const p = request.payload;
        // A type a person cannot make, or a name too long: refused here,
        // before anything is asked of the pod.
        const plan = createViewFrameType(p.type, p.name);
        if (!plan.ok)
          return { status: "denied", error: plan.error, code: "BAD_REQUEST" };
        if (plan.needsKind && !p.profileSlug)
          return {
            status: "denied",
            error: CREATE_VIEW_NEEDS_KIND,
            code: "BAD_REQUEST",
          };
        const { projectId } = request.lens;
        try {
          // A structured view shows ONE kind: the pod's own id for it.
          let kindId: string | undefined;
          if (plan.needsKind && p.profileSlug) {
            try {
              const found = await client.profiles.get.query(
                { identifier: p.profileSlug },
                lensContext(request)
              );
              kindId = found.profile.id;
            } catch (err) {
              if ((err as WriteError)?.data?.code !== "NOT_FOUND") throw err;
              return {
                status: "denied",
                error: CREATE_VIEW_NO_KIND,
                code: "BAD_REQUEST",
              };
            }
          }
          return readCreateViewAnswer(
            await client.views.create.mutate(
              {
                name: plan.name,
                type: plan.type,
                ...(kindId ? { scopeProfileIds: [kindId] } : {}),
                // The page's project, never the frame's; its space rides the
                // header (`lensContext`).
                ...(projectId ? { projectId } : {}),
                source,
                viewContext,
              },
              lensContext(request)
            )
          );
        } catch (err) {
          return keepRefusal(err);
        }
      }
      case "send_line": {
        const p = request.payload;
        // A kind the pod has no conversation for: refused here, nothing sent.
        if (
          !(SEND_LINE_TARGET_KINDS as readonly string[]).includes(p.targetKind)
        )
          return {
            status: "denied",
            error: SEND_LINE_UNKNOWN_KIND,
            code: "BAD_REQUEST",
          };
        try {
          return readSendLineAnswer(
            await client.sendLine.send.mutate(
              {
                target: {
                  kind: p.targetKind as SendLineTargetKind,
                  id: p.targetId,
                },
                text: p.text,
                clientRequestId: p.clientRequestId,
                // Absent is "send it beside any open question".
                answering: p.answering ?? null,
                viewContext,
              },
              lensContext(request)
            )
          );
        } catch (err) {
          return sendLineRefusal(err);
        }
      }
      case "act":
        return await actForFrame(client, request.payload, doors, request.lens);
      case "save_slides":
        return await saveEditedForFrame(
          request.payload.documentId,
          doors,
          NOT_THIS_DECK,
          () => client.documents.saveSlides.mutate(request.payload)
        );
      case "save_page":
        return await saveEditedForFrame(
          request.payload.documentId,
          doors,
          NOT_THIS_PAGE,
          () => client.documents.savePageLayout.mutate(request.payload)
        );
      case "attach_file":
        return await attachForFrame(request.payload, request.lens, doors);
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
