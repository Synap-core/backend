/**
 * BLOCK ACTIONS: what a block drawn inside a document lets the person DO in
 * place (founder, 9 Dec 2026: an ask card in a document is answered there,
 * like on the session page), as ONE contract every host and frame reads.
 * An ask card answers its question (`answer-ask`); a proposal card approves
 * or rejects its request (`approve-proposal`, `reject-proposal`, frame
 * contract 36); grading a criterion and moving a status are later rows of
 * the same table.
 *
 * The chain, end to end:
 *   1. A markdown directive names only its object (`:::synap-ask{sessionId
 *      slot}`): never a door, never an input.
 *   2. The block's read (`askEmbedRead` over the `sessions.ask` frame read,
 *      `ask/embed.ts`) is the only source of what the person may do:
 *      {@link blockActions} derives each action from it, with the
 *      fingerprint of what the person is shown and `canAct` (the viewer's
 *      role; who may answer stays a SERVER verdict, the door re-checks it).
 *   3. The frame sends `act { action, subjectId, input, fingerprint }`
 *      (`CELL_BRIDGE_WRITE_OPS.act`, frame contract 23), built by
 *      {@link blockActPayload}. Only a frame its host lets act sends it
 *      (`CellFrameHostOptions.acts`; only a renderer bundle from Synap
 *      declares `act`).
 *   4. The host checks `input` against the action's own rule
 *      ({@link pickBlockActionInput}), calls the ONE door the table names,
 *      and answers what the door said ({@link blockActionAnswer},
 *      {@link blockActionErrorResult}): `applied | proposed | denied | stale
 *      | failed`. Nothing is applied optimistically; the frame reads the
 *      result with {@link blockActionResult}.
 *
 * It EXTENDS the ask model (`../ask`: `askEmbedRead`, `askFingerprint`,
 * `askRefusalIsStale`) and the proposal card's (`../proposals/card`:
 * `proposalEmbedRead`, `proposalFingerprint`); it never re-derives a slot, a
 * standing, a review verdict or a refusal's meaning. Pure: no React, no
 * Intl, no I/O.
 */
import {
  askCardSlotOf,
  askFingerprint,
  askRefusalIsStale,
  effectiveSlotAsk,
  type EmbedAskRead,
} from "../ask/index.js";
import {
  proposalFingerprint,
  type EmbedProposalRead,
} from "../proposals/card.js";
import type { CellBridgeErrorCode } from "../cell-bridge/error-codes.js";
import { sessionStatusCategory } from "../focus-sessions/statuses.js";
import type { RoomChildCard } from "../session-room/index.js";
import {
  pickBridgeFields,
  type CellBridgeFieldRule,
  type CellBridgeFieldsOf,
  type CellBridgeJsonValue,
  type CellBridgeMutateResult,
} from "../cell-bridge/write-ops.js";

/** What an action came to, as the door said it. */
export const BLOCK_ACTION_RESULTS = [
  "applied",
  "proposed",
  "denied",
  "stale",
  "failed",
] as const;
export type BlockActionResult = (typeof BLOCK_ACTION_RESULTS)[number];

/**
 * The CLOSED table: action → the one door it reaches, the kind of object it
 * acts on, its input rule (the field rules of `write-ops.ts`; `oneOf` as
 * there), and whether it asks to be confirmed or destroys something. A host
 * calls no door outside this table.
 *
 *   answer-ask → `focusSessions.answerOutput`, on a session: `slot` (the
 *     slot's key, bound by the read), and the person's words (`text`) or
 *     typed answer (`value`, `AskAnswerValueSchema`, parsed by the door).
 *     The host sends `fingerprint` as `askFingerprint` and asks the door to
 *     refuse a question that is no longer open (an answer given meanwhile),
 *     so a second answer is refused, never written over the first.
 *     `askVersion` is the version of the slot's ask the person was shown
 *     (absent on the slot = 1): the door refuses a revised question. A host
 *     that does not know the field drops it (unchecked, as before).
 *   set-project-icon → `projects.update`, on a project: `icon` (one emoji,
 *     `glyph:<lucide-name>`, or null for the initials).
 *   set-space-icon → `workspaces.setIdentityIcon`, on a space: the same
 *     `icon`, stored at `settings.identity.icon` without touching any other
 *     setting (`workspaces.update` REPLACES settings, so it is not the door).
 *     Both are the person's own edit from the icon picker cell; the pod
 *     checks the icon's grammar (`isProjectIcon`) and the permission, and an
 *     untrusted caller's write is a proposal. They carry no fingerprint to
 *     compare: the cell sends a constant one and the host ignores it.
 *   approve-proposal → `proposals.approve`, on a proposal: no input. The
 *     host sends the revision the person was shown (the fingerprint,
 *     `proposalFingerprint`) as `expectedRevision`: a request revised
 *     meanwhile is refused (stale), a decided one too (stale: it was
 *     decided once, never twice). The door is the ONE approve door every
 *     surface uses (the SDK's `approveProposal` binds the same revision):
 *     approval is the human step, an AI's key is refused there, and the
 *     viewer's review ladder is re-checked there.
 *   reject-proposal → `proposals.reject`, on a proposal: an optional
 *     `reason` (the person's words) and, from frame contract 50, an optional
 *     `reasonCode` (the "why" chip, `PROPOSAL_REJECTION_REASONS`; the door
 *     refuses one it does not know). Its door refuses a decided request
 *     (stale) and re-checks the same ladder.
 *   stop-session → `focusSessions.detachAgent` with `removeAs: "stop"`, on
 *     a session (a child card of a session's room, frame contract 49): the
 *     agent that holds it (`agentId`, bound by the card's read, never picked
 *     by the person) is taken off and its run ends now, fenced with the
 *     cause `stop` and the person named (the orchestration wave's child acts,
 *     #2040). The fingerprint is that agent: a run handed to another agent
 *     meanwhile is refused (stale), never stopped unseen. Asks to be
 *     confirmed: it ends work in flight.
 *
 *   attest-ask → `focusSessions.attestOutput`, on a session (frame contract
 *     45): an `act` ask's "I did this", the person's own word that they did
 *     the step (`slot`, bound by the read; `askVersion` as on `answer-ask`). Sent with `askFingerprint` like
 *     `answer-ask`: a question changed meanwhile is refused (stale). Offered
 *     by {@link blockActions} beside `answer-ask` only for an open `act` ask.
 *
 * THE ROOM'S ACTIONS (frame contract 50, lane R1 of the room wave): what the
 * app's one `RoomView` does, each to the ONE door the browser's room calls,
 * as the person (the door re-checks who may: the channel visibility rule,
 * the author for an edit or a delete, the governed gate for a run). They are
 * not derived from a block's read: the room sends them from its own message
 * menu ({@link roomActPayload}) with the constant fingerprint
 * {@link ROOM_ACT_FINGERPRINT} (a door that compares a state does it
 * itself: a decided route choice is refused stale).
 *   react-to-message → `chat.toggleReaction`, on a message: `emoji` (the
 *     person's reaction, added or taken back).
 *   pin-message / unpin-message → `chat.setMessagePinned` `pinned: true` /
 *     `false`, on a message.
 *   edit-message → `chat.updateMessage`, on a message: `content` (the new
 *     words, at most `CELL_BRIDGE_MAX_WRITE_TEXT`, the frame's own send cap);
 *     only the author's own message.
 *   delete-message → `chat.deleteMessage`, on a message; only the author's
 *     own. Asks to be confirmed: it removes the message.
 *   start-thread → `chat.createChannel` as a branch of the room, on a
 *     channel (the room): `messageId` (the message the thread starts from),
 *     an optional `title`; in the host's space. Answered with the new
 *     channel's `id` (`data.id`) so the frame opens it.
 *   answer-route-choice → `chat.answerRouteChoice`, on a channel: the
 *     choice message (`choiceMessageId`) and the agent picked
 *     (`agentUserId`); a choice already answered is stale.
 *   settle-relayed-answer → `focusSessions.answerOutput` with
 *     `confirmRelayed` or `rejectRelayed` (`verdict`: `confirm` | `reject`),
 *     on a session: the person confirms or rejects the answer an agent
 *     relayed for them on that slot (`slot`), with the card's `askVersion`.
 *   trigger-automation → `automations.trigger`, on an automation (a
 *     message's `run://` button), in the host's space: governed like every
 *     run (an untrusted caller's run proposes); answered with the run's `id`.
 *     Asks to be confirmed: it starts work.
 *   add-room-member / remove-room-member → `chat.addRoomMember` /
 *     `chat.removeRoomMember`, on a channel: `userId` (a person or an agent;
 *     the door decides who may add whom: the room's owner, a member of its
 *     space).
 *   bind-room → `chat.updateChannel` with `contextObjectType: "entity"`, on
 *     a channel: `entityId`, the record the room is about (membership access,
 *     the door's own).
 */
export const BLOCK_ACTIONS = {
  "answer-ask": {
    door: "focusSessions.answerOutput",
    subjectKind: "session",
    input: {
      slot: "string!",
      text: "text",
      value: "object",
      askVersion: "posint",
    },
    oneOf: ["text", "value"],
    confirm: false,
    destructive: false,
  },
  "set-project-icon": {
    door: "projects.update",
    subjectKind: "project",
    input: { icon: "string|null" },
    oneOf: ["icon"],
    confirm: false,
    destructive: false,
  },
  "set-space-icon": {
    door: "workspaces.setIdentityIcon",
    subjectKind: "space",
    input: { icon: "string|null" },
    oneOf: ["icon"],
    confirm: false,
    destructive: false,
  },
  "approve-proposal": {
    door: "proposals.approve",
    subjectKind: "proposal",
    input: {},
    confirm: false,
    destructive: false,
  },
  "reject-proposal": {
    door: "proposals.reject",
    subjectKind: "proposal",
    input: { reason: "text", reasonCode: "string" },
    confirm: false,
    destructive: false,
  },
  "stop-session": {
    door: "focusSessions.detachAgent",
    subjectKind: "session",
    input: { agentId: "string!" },
    confirm: true,
    destructive: true,
  },
  // Frame contract 50: an act ask's "I did this", and the room's actions.
  "attest-ask": {
    door: "focusSessions.attestOutput",
    subjectKind: "session",
    input: { slot: "string!", askVersion: "posint" },
    confirm: false,
    destructive: false,
  },
  "react-to-message": {
    door: "chat.toggleReaction",
    subjectKind: "message",
    input: { emoji: "string!" },
    confirm: false,
    destructive: false,
  },
  "pin-message": {
    door: "chat.setMessagePinned",
    subjectKind: "message",
    input: {},
    confirm: false,
    destructive: false,
  },
  "unpin-message": {
    door: "chat.setMessagePinned",
    subjectKind: "message",
    input: {},
    confirm: false,
    destructive: false,
  },
  "edit-message": {
    door: "chat.updateMessage",
    subjectKind: "message",
    input: { content: "text!" },
    confirm: false,
    destructive: false,
  },
  "delete-message": {
    door: "chat.deleteMessage",
    subjectKind: "message",
    input: {},
    confirm: true,
    destructive: true,
  },
  "start-thread": {
    door: "chat.createChannel",
    subjectKind: "channel",
    input: { messageId: "uuid!", title: "string" },
    confirm: false,
    destructive: false,
  },
  "answer-route-choice": {
    door: "chat.answerRouteChoice",
    subjectKind: "channel",
    input: { choiceMessageId: "uuid!", agentUserId: "uuid!" },
    confirm: false,
    destructive: false,
  },
  "settle-relayed-answer": {
    door: "focusSessions.answerOutput",
    subjectKind: "session",
    input: { slot: "string!", verdict: "string!", askVersion: "posint" },
    confirm: false,
    destructive: false,
  },
  "trigger-automation": {
    door: "automations.trigger",
    subjectKind: "automation",
    input: {},
    // A run starts work on one click otherwise: a message's `run://`
    // button asks first (room wave, lane S).
    confirm: true,
    destructive: false,
  },
  "add-room-member": {
    door: "chat.addRoomMember",
    subjectKind: "channel",
    input: { userId: "string!" },
    confirm: false,
    destructive: false,
  },
  "remove-room-member": {
    door: "chat.removeRoomMember",
    subjectKind: "channel",
    input: { userId: "string!" },
    confirm: true,
    destructive: true,
  },
  "bind-room": {
    door: "chat.updateChannel",
    subjectKind: "channel",
    input: { entityId: "uuid!" },
    confirm: false,
    destructive: false,
  },
} as const satisfies Readonly<
  Record<
    string,
    {
      door: string;
      subjectKind: string;
      input: Readonly<Record<string, CellBridgeFieldRule>>;
      oneOf?: readonly string[];
      confirm: boolean;
      destructive: boolean;
    }
  >
>;

export type BlockActionSlug = keyof typeof BLOCK_ACTIONS;
export type BlockActionDoor = (typeof BLOCK_ACTIONS)[BlockActionSlug]["door"];

/** Every action, in table order. */
export const BLOCK_ACTION_SLUGS = Object.freeze(
  Object.keys(BLOCK_ACTIONS)
) as readonly BlockActionSlug[];

/** True only for an action of the table (own keys only). */
export function isBlockActionSlug(v: unknown): v is BlockActionSlug {
  return (
    typeof v === "string" &&
    Object.prototype.hasOwnProperty.call(BLOCK_ACTIONS, v)
  );
}

/** The checked input of one action. */
export type BlockActionInput<A extends BlockActionSlug> = CellBridgeFieldsOf<
  (typeof BLOCK_ACTIONS)[A]["input"]
>;

/** One action a block offers, derived from its read. */
export interface BlockAction {
  action: BlockActionSlug;
  subject: {
    kind: (typeof BLOCK_ACTIONS)[BlockActionSlug]["subjectKind"];
    id: string;
  };
  door: BlockActionDoor;
  /** The input rule the host checks (`pickBlockActionInput`). */
  input: (typeof BLOCK_ACTIONS)[BlockActionSlug]["input"];
  /** Input fields the read fixes (an ask's slot key): the person never picks them. */
  bound: Record<string, string>;
  confirm: boolean;
  destructive: boolean;
  /**
   * The viewer may do it here: their role (an ask: `canAnswer`, the owner)
   * and the host (`readOnly`). A false draws the block's read-only state;
   * the door still decides (owner-only stays the server's verdict).
   */
  canAct: boolean;
  /** What the person was shown (an ask: `askFingerprint` of its ask). */
  fingerprint: string;
}

/**
 * A block's read, by kind: an ask card, a proposal card, a child card of a
 * session's room (`roomCards`, frame read `sessions.room`).
 */
export type BlockRead =
  | { kind: "ask"; read: EmbedAskRead }
  | { kind: "proposal"; read: EmbedProposalRead }
  | { kind: "child"; read: RoomChildCard };

/** What the host says of the viewer. `readOnly`: a public page, a review. */
export interface BlockViewer {
  readOnly?: boolean;
}

/**
 * The actions a block offers, from its read alone. A block whose read is not
 * actionable (loading, failed, hidden, answered, answered elsewhere) offers
 * none: the read's own state says why, an empty list is never a failure.
 */
export function blockActions(
  block: BlockRead,
  viewer: BlockViewer = {}
): BlockAction[] {
  if (block.kind === "proposal")
    return proposalBlockActions(block.read, viewer);
  if (block.kind === "child") return childBlockActions(block.read, viewer);
  const r = block.read;
  if (r.state !== "open") return [];
  const spec = BLOCK_ACTIONS["answer-ask"];
  // The ask the door compares, read off the card's own slot
  // (`askCardSlotOf`, what the card draws) through `effectiveSlotAsk`: a
  // decision slot stored without one answers its derived confirm.
  const ask = effectiveSlotAsk(askCardSlotOf(r.source));
  const fingerprint = askFingerprint(ask);
  const canAct = r.canAnswer && viewer.readOnly !== true;
  const actions: BlockAction[] = [
    {
      action: "answer-ask",
      subject: { kind: spec.subjectKind, id: r.session.id },
      door: spec.door,
      input: spec.input,
      bound: { slot: r.key },
      confirm: spec.confirm,
      destructive: spec.destructive,
      canAct,
      fingerprint,
    },
  ];
  // An `act` ask ("go do this, then say so") is also answered "I did this"
  // (frame contract 50): the attest door, bound to the same slot and ask.
  if ((ask as { mode?: unknown } | null)?.mode === "act") {
    const attest = BLOCK_ACTIONS["attest-ask"];
    actions.push({
      action: "attest-ask",
      subject: { kind: attest.subjectKind, id: r.session.id },
      door: attest.door,
      input: attest.input,
      bound: { slot: r.key },
      confirm: attest.confirm,
      destructive: attest.destructive,
      canAct,
      fingerprint,
    });
  }
  return actions;
}

/**
 * A proposal card's actions: Approve and Reject, only while the request is
 * open to decide here (`proposalEmbedRead`: undecided, needing no input of
 * the person), both bound to the revision the card shows. `canAct` is the
 * pod's own review verdict (`viewerCanReview`) and the host's `readOnly`;
 * the doors re-check it.
 */
function proposalBlockActions(
  r: EmbedProposalRead,
  viewer: BlockViewer
): BlockAction[] {
  if (r.state !== "open") return [];
  const canAct = r.canReview && viewer.readOnly !== true;
  const fingerprint = proposalFingerprint(r.answer);
  return (["approve-proposal", "reject-proposal"] as const).map((action) => {
    const spec = BLOCK_ACTIONS[action];
    return {
      action,
      subject: { kind: spec.subjectKind, id: r.answer.id },
      door: spec.door,
      input: spec.input,
      bound: {},
      confirm: spec.confirm,
      destructive: spec.destructive,
      canAct,
      fingerprint,
    };
  });
}

/**
 * A child card's actions: Stop, only while the child has not ended and an
 * agent holds it (`agentUserId`, the agent the card shows), bound to that
 * agent. `canAct` is the host's `readOnly` alone: only the session's owner
 * may stop its run, and the door re-checks it (a person's act, signed in).
 */
function childBlockActions(
  child: RoomChildCard,
  viewer: BlockViewer
): BlockAction[] {
  const category = sessionStatusCategory(child.status);
  const ended = category === "done" || category === "lost";
  if (ended || !child.agentUserId) return [];
  const spec = BLOCK_ACTIONS["stop-session"];
  return [
    {
      action: "stop-session",
      subject: { kind: spec.subjectKind, id: child.sessionId },
      door: spec.door,
      input: spec.input,
      bound: { agentId: child.agentUserId },
      confirm: spec.confirm,
      destructive: spec.destructive,
      canAct: viewer.readOnly !== true,
      fingerprint: child.agentUserId,
    },
  ];
}

/** The `act` payload for one action and what the person gave. */
export function blockActPayload(
  action: BlockAction,
  input: Record<string, CellBridgeJsonValue>
): {
  action: BlockActionSlug;
  subjectId: string;
  input: Record<string, CellBridgeJsonValue>;
  fingerprint: string;
} {
  return {
    action: action.action,
    subjectId: action.subject.id,
    // The read's own fields win: the person never re-targets the action.
    input: { ...input, ...action.bound },
    fingerprint: action.fingerprint,
  };
}

/**
 * The fingerprint a room action carries (frame contract 50): the room's
 * actions are not bound to a block's read, and the host compares none.
 */
export const ROOM_ACT_FINGERPRINT = "room" as const;

/** The room's actions (frame contract 50), in table order. */
export const ROOM_ACTION_SLUGS = [
  "react-to-message",
  "pin-message",
  "unpin-message",
  "edit-message",
  "delete-message",
  "start-thread",
  "answer-route-choice",
  "settle-relayed-answer",
  "trigger-automation",
  "add-room-member",
  "remove-room-member",
  "bind-room",
] as const satisfies readonly BlockActionSlug[];
export type RoomActionSlug = (typeof ROOM_ACTION_SLUGS)[number];

/** The verdicts a relayed answer is settled with (`settle-relayed-answer`). */
export const RELAYED_ANSWER_VERDICTS = ["confirm", "reject"] as const;

/**
 * The `act` payload of one room action: the object it acts on, the person's
 * input (checked by the host against the action's rule) and the room's
 * constant fingerprint.
 */
export function roomActPayload(
  action: RoomActionSlug,
  subjectId: string,
  input: Record<string, CellBridgeJsonValue> = {}
): {
  action: RoomActionSlug;
  subjectId: string;
  input: Record<string, CellBridgeJsonValue>;
  fingerprint: string;
} {
  return { action, subjectId, input, fingerprint: ROOM_ACT_FINGERPRINT };
}

/** What a host answers an `act` naming an action outside the table. */
export function blockActionUnknown(action: string): string {
  return `"${action}" is not an action a block offers.`;
}

/**
 * An `act`'s action and input, checked against the table: the action's own
 * fields only, each by its rule, or why it is refused (nothing is sent).
 */
export function pickBlockActionInput(
  action: unknown,
  input: unknown
):
  | {
      [A in BlockActionSlug]: {
        ok: true;
        action: A;
        input: BlockActionInput<A>;
      };
    }[BlockActionSlug]
  | { ok: false; error: string } {
  if (!isBlockActionSlug(action))
    return { ok: false, error: blockActionUnknown(String(action)) };
  const spec = BLOCK_ACTIONS[action];
  const picked = pickBridgeFields(
    action,
    spec.input,
    input,
    "oneOf" in spec ? spec.oneOf : undefined
  );
  if (!picked.ok) return picked;
  // `action` is a union here, so TS cannot pair it with its own input type:
  // the pairing holds because `spec` was read off the same slug.
  return {
    ok: true,
    action,
    input: picked.value,
  } as {
    [A in BlockActionSlug]: {
      ok: true;
      action: A;
      input: BlockActionInput<A>;
    };
  }[BlockActionSlug];
}

/** The codes of a door's refusal that the person cannot retry their way past. */
const DENIED_CODES: ReadonlySet<string> = new Set([
  "FORBIDDEN",
  "NOT_FOUND",
  "BAD_REQUEST",
]);

/**
 * What a door's thrown refusal means for the person: `stale` when the object
 * moved on under them (CONFLICT, or the ask doors' own words,
 * `askRefusalIsStale`): re-read and redraw; `denied` when the door refused
 * this person or this input; `failed` for anything else (signed out, the pod
 * unreachable, a 500): an error with a retry, never an empty card.
 */
export function blockActionErrorResult(err: unknown): BlockActionResult {
  const e = (err ?? {}) as {
    message?: unknown;
    code?: unknown;
    data?: { code?: unknown } | null;
  };
  const code =
    typeof e.data?.code === "string"
      ? e.data.code
      : typeof e.code === "string"
        ? e.code
        : null;
  const message = typeof e.message === "string" ? e.message : "";
  if (code === "CONFLICT" || askRefusalIsStale(message)) return "stale";
  if (code && DENIED_CODES.has(code)) return "denied";
  return "failed";
}

/** What the frame reads when a host refused without a sentence of its own. */
export const BLOCK_ACTION_REFUSED = "This could not be done here.";

/**
 * A host's answer to an `act`, as the bridge carries it: `data.result` holds
 * the result; `approved` only for `applied`, `proposed` only for `proposed`,
 * every other result is `denied` with its words.
 */
export function blockActionAnswer(
  result: BlockActionResult,
  detail: {
    error?: string;
    proposalId?: string;
    /** The code the door typed a refusal with (frame contract 36). */
    code?: CellBridgeErrorCode;
    /**
     * The object an applied action made (frame contract 50: a thread's
     * channel, an automation's run), as `data.id`.
     */
    id?: string;
  } = {}
): CellBridgeMutateResult {
  switch (result) {
    case "applied":
      return {
        status: "approved",
        data: detail.id ? { result, id: detail.id } : { result },
      };
    case "proposed":
      return {
        status: "proposed",
        data: { result },
        ...(detail.proposalId ? { proposalId: detail.proposalId } : {}),
      };
    default:
      return {
        status: "denied",
        data: { result },
        error: detail.error?.trim() || BLOCK_ACTION_REFUSED,
        ...(detail.code ? { code: detail.code } : {}),
      };
  }
}

const RESULTS_BY_STATUS: Readonly<
  Record<CellBridgeMutateResult["status"], readonly BlockActionResult[]>
> = {
  approved: ["applied"],
  proposed: ["proposed"],
  denied: ["denied", "stale", "failed"],
};

/**
 * The result of an `act`, as the frame reads the host's answer: the typed
 * `data.result` when it agrees with the status, else what the status alone
 * says (a host refusal before any door, such as review mode or the in-flight
 * limit, carries no result: `denied`). Never `applied` unless approved.
 */
export function blockActionResult(
  answer: Pick<CellBridgeMutateResult, "status" | "data">
): BlockActionResult {
  const allowed = RESULTS_BY_STATUS[answer.status] ?? ["denied"];
  const typed = (answer.data as { result?: unknown } | undefined)?.result;
  if ((allowed as readonly unknown[]).includes(typed))
    return typed as BlockActionResult;
  return allowed[0]!;
}
