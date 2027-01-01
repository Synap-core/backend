/**
 * The WRITE operations a module frame may ask its host for, and the payload
 * each one may carry. The hard ceiling, like the read table (`read-ops.ts`):
 * a host never forwards an op outside this table, nor a field outside the
 * op's own list.
 *
 * Moved from synap-app `packages/web/src/cell-runtime/ViewFrame.tsx`
 * (`ALLOWED_MUTATE_OPS`) and the browser's `createViewFrameHandlers.ts`, which
 * each read the payload their own way. One shape now, typed and checked here.
 *
 * Being allowed here does NOT mean a write runs: the host sends it to the
 * pod's governed door (`entities.create` / `update` / `delete`,
 * `relations.create`), stamped with the frame's identity (`viewContext`) and
 * `source: "user"`. The pod re-resolves the view's trust server-side
 * (`checkPermissionOrPropose`): an untrusted view's write becomes a proposal.
 * Nothing is applied optimistically: the frame reads what the pod answered
 * (`CellBridgeMutateResult`).
 *
 * The frame never chooses its lens or its trust: `workspaceId`, `projectId`,
 * `viewContext`, `source` and `trusted` are in no list, so they are dropped.
 * A stored HTML PAGE refuses every write (`CELL_BRIDGE_WRITE_REFUSED`): only
 * a module frame with a type writes.
 */

import { isUuid } from "../property-render/structured-value.js";
import { CREATABLE_VIEW_DEFINITIONS } from "../renderables/views.js";
import type { CellBridgeErrorCode } from "./error-codes.js";
import { CELL_BRIDGE_WRITE_REFUSED } from "./protocol.js";

/**
 * Op → field → rule. `!` = required. `uuid` an id, `slug64` a slug of at most
 * 64 characters, `object` a plain object of JSON values (`properties`),
 * `string|null` a string or an explicit null.
 */
export const CELL_BRIDGE_WRITE_OPS = {
  create_entity: {
    profileSlug: "string!",
    properties: "object",
    title: "string",
  },
  // A rename (`title`), a change of fields (`properties`), or both: at
  // least one of them (`CELL_BRIDGE_WRITE_ONE_OF`).
  update_entity: {
    id: "uuid!",
    title: "string",
    properties: "object",
    expectedStatus: "string|null",
  },
  delete_entity: { id: "uuid!" },
  create_relation: {
    sourceEntityId: "uuid!",
    targetEntityId: "uuid!",
    type: "slug64!",
  },
  // ONE action a block offers the person in place (frame contract 23,
  // `@synap-core/types/actions`). `action` names a row of the closed table
  // `BLOCK_ACTIONS`, which names the ONE door the host sends it to;
  // `subjectId` is the object it acts on; `input` is checked against that
  // action's own rule by the host (`pickBlockActionInput`); `fingerprint` is
  // what the person was shown, the door's freshness check. A person-gesture
  // op (`CELL_BRIDGE_PERSON_WRITE_OPS`): only a frame its host lets act
  // (`CellFrameHostOptions.acts`) sends it.
  act: {
    action: "slug64!",
    subjectId: "uuid!",
    input: "object!",
    fingerprint: "string!",
  },
  // RUNS (frame contract 24: the command bar's quick-run). Each goes to the
  // ONE door that runs it for a person, stamped with the frame's identity:
  // `playbooks.run` (its launch choice is `resolveRunChoice`, its gate
  // `checkPermissionOrPropose` with the view as issuer) and
  // `capabilities.execute` (`executeCapability`, its gate the capability
  // gate's UNTRUSTED_VIEW floor). An untrusted cell's run is a proposal, and
  // the answer says so (`proposed`). `params`: the playbook's declared params
  // by name; the capability's arguments.
  run_playbook: { playbookId: "uuid!", params: "object" },
  run_capability: { verbId: "string!", params: "object" },
  // THE PALETTE BRAIN's writes (frame contract 39, wave 6f5b924c: what the
  // browser's palette does when nothing matched, and its AI commands). Each
  // goes to the ONE door the browser calls, stamped with the frame's
  // identity, its trust resolved by the pod (`resolveViewTrust`), never the
  // frame's claim:
  //   start_session → focusSessions.create (`goal`, in the host's space and
  //     project): an untrusted cell's start is a proposal;
  //   create_rule   → skills.createRule (`text` is the rule's words; `scope`
  //     one of `CREATE_RULE_FRAME_SCOPES`, `createRuleFrameScope`, its space
  //     the host's): an untrusted cell's rule, like an agent's, is a
  //     proposal;
  //   run_command   → intelligence.runCommand (`argumentValues`: the
  //     command's inputs by name, text only, `commandArgumentValues`),
  //     answered `{ threadId }`: only a trusted cell runs a command (a run
  //     has no review to wait in), an untrusted one is refused.
  start_session: { goal: "text!" },
  create_rule: { text: "text!", scope: "string" },
  run_command: { commandId: "uuid!", argumentValues: "object" },
  // THE BAR'S TWO KEEPS (frame contract 69: ⌘K keeps a typed thought, or a
  // pasted link). Each goes to the ONE door a person's own session calls,
  // stamped with the frame's identity (trust resolved by the pod, never the
  // frame's claim; an untrusted view writes nothing):
  //   capture_text → capture.submit (`text`: the words, kept FIRST as typed;
  //     AI then organises them and the organised version waits for the
  //     person's yes). Answered `approved` (organised and applied, or kept as
  //     typed: `CaptureTextAnswerData`) or `proposed` (the organised version
  //     waits). Structuring takes a while: its wait is
  //     `CELL_BRIDGE_WRITE_WAIT_MS`;
  //   keep_link → library.add (`url`: ONE http(s) link, up to the 4000
  //     characters the Library door takes: `text!`, not the 500 of `string!`).
  //     Answered `approved` `{ itemId, deduplicated }` (`KeepLinkAnswerData`);
  //     a link that is not http(s) is refused.
  // Neither is a person-gesture op: both are governed by the view's trust.
  capture_text: { text: "text!" },
  keep_link: { url: "text!" },
  // THE BAR MAKES SOMETHING NEW (frame contract 76: ⌘K "new"). Each goes to
  // the ONE door a person's own session calls, stamped with the frame's
  // identity (trust resolved by the pod, never the frame's claim; an
  // untrusted view writes nothing), in the page's space:
  //   create_document → documents.create (`title`: absent = the door's own
  //     "Untitled"). An empty markdown document. Answered `approved`
  //     `{ documentId }` (`CreateDocumentAnswerData`).
  //   create_view → views.create (`type`: one of the types a person can
  //     create, `CREATE_VIEW_FRAME_TYPES`, a whiteboard included, an unknown
  //     one refused before anything is stored; `name`: absent = the type's
  //     own name; `profileSlug`: the kind a structured view shows, resolved
  //     by the host to the pod's kind, `createViewFrameType`). Answered
  //     `approved` `{ viewId, documentId? }` (`CreateViewAnswerData`;
  //     `documentId` only for a whiteboard).
  // Neither is a person-gesture op: both are governed by the view's trust.
  create_document: { title: "string" },
  create_view: { type: "string!", name: "string", profileSlug: "string" },
  // THE BAR SPEAKS FOR THE PERSON (frame contract 72: ⌘K sends a typed line
  // into a conversation). `send_line` → sendLine.send (`targetKind`: one of
  // `SEND_LINE_TARGET_KINDS`; `targetId`: the goal, record, document or
  // session; `text`: the line, as typed; `clientRequestId`: ONE id per
  // send, so a retry of a send that landed is answered as that send, never
  // stored twice; `answering`: the id of the open question the line answers,
  // absent = "send it beside any open question"). It speaks in the person's
  // name, so it is a person-gesture op (`CELL_BRIDGE_PERSON_WRITE_OPS`): only
  // a renderer bundle from Synap declares it, and a host lets only such a
  // frame send it. The pod still resolves the view's trust, and an untrusted
  // view's send is refused before anything is stored. Answered `approved`
  // `{ conversationId, messageId, delivery }` (`SendLineAnswerData`); a
  // refusal is `denied` with the pod's sentence, a `code` that proves nothing
  // was stored and `data.reason` (the pod's reasonCode). Read the target
  // first with the read `sendLine.preview`.
  send_line: {
    targetKind: "string!",
    targetId: "uuid!",
    text: "text!",
    clientRequestId: "uuid!",
    answering: "uuid",
  },
  // A FILE ATTACHED in a room (frame contract 50, `room-doors.ts`): the
  // person's own upload, sent by the frame as its name, type and bytes
  // (base64, at most `CELL_BRIDGE_MAX_ATTACH_BYTES`); the host stores it
  // through the pod's ONE upload door (`POST /api/files/upload`, the
  // person's session) in its own space and answers the file's id, which the
  // send carries (`attachmentEntityIds`). A person-gesture op
  // (`CELL_BRIDGE_PERSON_WRITE_OPS`): only a frame its host lets act sends it.
  attach_file: { fileName: "string!", mimeType: "string!", data: "base64!" },
  // A DECK edited by hand, saved whole (frame contract 66; `slides.get` reads
  // it). `deck` is the structure, never HTML: the pod checks it, writes the
  // page from it and stores both. `baseRevision` is the revision it was read
  // at: a deck changed since is refused (`data.result: "conflict"`). Not an
  // `act`: a deck is larger than an action's input. A person-gesture op, and
  // the host sends it only for the document the frame was opened on.
  save_slides: {
    documentId: "uuid!",
    baseRevision: "posint!",
    deck: "structure!",
  },
  // A PAGE edited by hand, saved whole (frame contract 73; `pageLayout.get`
  // reads it): a deck's own rules, for its sections, columns and blocks.
  save_page: {
    documentId: "uuid!",
    baseRevision: "posint!",
    page: "structure!",
  },
} as const;

export type CellBridgeWriteOp = keyof typeof CELL_BRIDGE_WRITE_OPS;

/**
 * How long a frame waits for the pod's answer to a write that needs more than
 * the usual (the SDK's wait is 10 s for any call). The HOST writes the limit,
 * never the cell. `capture_text` waits for the pod to organise the words:
 * `capture.submit` gives its structurer 45 s (`STRUCTURE_TIMEOUT_MS`), then a
 * quick retry and the filing, so 90 s. `keep_link` reads the page for its
 * title and picture before it answers, so a slow site gets 30 s. `send_line`
 * (frame contract 72) stores the line and then wakes the room's agent, queued
 * and never awaited, so it answers fast: 30 s leaves room for a slow pod. Every
 * other op keeps the usual wait.
 */
export const CELL_BRIDGE_WRITE_WAIT_MS: Readonly<
  Partial<Record<CellBridgeWriteOp, number>>
> = { capture_text: 90_000, keep_link: 30_000, send_line: 30_000 };

/**
 * What a frame reads when a write's wait ran out. The pod may have stored the
 * words: that is NOT known, so it never says "not saved".
 */
export const CELL_BRIDGE_WRITE_WAIT_OVER =
  "The pod did not answer in time. It is not known whether this was saved: check before you send it again.";

/** The op a block's action is sent as (`act`). */
export const CELL_BRIDGE_ACT_OP = "act" as const satisfies CellBridgeWriteOp;

/**
 * Write ops that act AS THE PERSON at a door with no view trust to resolve
 * (an answer is the person's own gesture, never a proposal): declared only
 * by a renderer bundle from Synap (`parseDeclaredWrites`), and sent only
 * from a frame its host lets act (`CellFrameHostOptions.acts`).
 */
export const CELL_BRIDGE_PERSON_WRITE_OPS: ReadonlySet<CellBridgeWriteOp> =
  new Set<CellBridgeWriteOp>([
    CELL_BRIDGE_ACT_OP,
    "attach_file",
    "save_slides",
    // Frame contract 72: the bar sends a line in the person's name.
    "send_line",
    "save_page",
  ]);

/** True only for a person-gesture op (`CELL_BRIDGE_PERSON_WRITE_OPS`). */
export function isCellBridgePersonWriteOp(op: unknown): boolean {
  return (CELL_BRIDGE_PERSON_WRITE_OPS as ReadonlySet<unknown>).has(op);
}

/**
 * May a host send this person-gesture op (`CellFrameHostOptions.acts`) for
 * this cell's frame? Only when its stored row (`widget_definitions`, as
 * `widgetDefinitions.get` answers it) declares THAT op AND is still as a
 * person installed it (`trustLevel: "installed"`): only a renderer bundle from
 * Synap may store one (`parseDeclaredWrites`, the bundle install's source
 * check), and any other write over that row demotes it (`defineCell`), so
 * code changed by another door never acts. One op never stands for another:
 * a cell that may send a line may not approve a request.
 */
export function cellMaySendPersonOp(
  row: unknown,
  op: CellBridgeWriteOp
): boolean {
  if (!row || typeof row !== "object") return false;
  const { writes, trustLevel } = row as {
    writes?: unknown;
    trustLevel?: unknown;
  };
  return (
    isCellBridgePersonWriteOp(op) &&
    trustLevel === "installed" &&
    Array.isArray(writes) &&
    writes.some(
      (w) => !!w && typeof w === "object" && (w as { op?: unknown }).op === op
    )
  );
}

/** May a host let this cell's frame act: its installed row declares `act`. */
export function cellMayAct(row: unknown): boolean {
  return cellMaySendPersonOp(row, CELL_BRIDGE_ACT_OP);
}

/**
 * Whether a cell edits a page or slides by hand: its installed row declares
 * the save of one. Only a renderer bundle from Synap may store that
 * declaration (`cellMaySendPersonOp`). What the pod-wide search is lent to
 * (`CELL_BRIDGE_EDITOR_POD_LENS_OPS`).
 */
export function cellEditsByHand(row: unknown): boolean {
  return (
    cellMaySendPersonOp(row, "save_slides") ||
    cellMaySendPersonOp(row, "save_page")
  );
}

/**
 * Ops that need AT LEAST ONE of these optional fields: an update that names
 * nothing to change is refused, never sent as an empty write.
 */
export const CELL_BRIDGE_WRITE_ONE_OF: Readonly<
  Partial<Record<CellBridgeWriteOp, readonly string[]>>
> = {
  update_entity: ["title", "properties"],
};
/**
 * A field's rule. `!` = required. `uuid` an optional id (frame contract 72:
 * absent is fine, a value that is not an id refuses the whole write). `text` a longer text (an answer's words,
 * a session's goal, a rule's words), at most `CELL_BRIDGE_MAX_WRITE_TEXT`
 * characters. `base64!` a file's bytes as base64 (frame contract 50), at
 * most `CELL_BRIDGE_MAX_ATTACH_BASE64_CHARS` characters. `posint` a positive
 * integer (a version). `structure!` one object of JSON values, at most
 * `CELL_BRIDGE_MAX_STRUCTURE_CHARS` characters (frame contract 66).
 */
export type CellBridgeFieldRule =
  | "string!"
  | "string"
  | "text"
  | "text!"
  | "uuid!"
  | "uuid"
  | "slug64!"
  | "object"
  | "object!"
  | "string|null"
  | "posint"
  | "posint!"
  | "structure!"
  | "base64!";
type FieldRule = CellBridgeFieldRule;

/** Every allowed write op, in table order. */
export const CELL_BRIDGE_WRITE_OP_NAMES = Object.freeze(
  Object.keys(CELL_BRIDGE_WRITE_OPS)
) as readonly CellBridgeWriteOp[];

/** A JSON value, as `properties` may hold. */
export type CellBridgeJsonValue =
  | string
  | number
  | boolean
  | null
  | CellBridgeJsonValue[]
  | { [key: string]: CellBridgeJsonValue };

/** The value a field of this rule holds once checked. */
export type CellBridgeFieldValue<R extends FieldRule> = R extends
  "object" | "object!" | "structure!"
  ? Record<string, CellBridgeJsonValue>
  : R extends "string|null"
    ? string | null
    : R extends "posint" | "posint!"
      ? number
      : string;
/** A field spec's payload type: required fields as such, the rest optional. */
export type CellBridgeFieldsOf<S> = {
  -readonly [
    K in keyof S as S[K] extends `${string}!` ? K : never
  ]: CellBridgeFieldValue<S[K] & FieldRule>;
} & {
  -readonly [
    K in keyof S as S[K] extends `${string}!` ? never : K
  ]?: CellBridgeFieldValue<S[K] & FieldRule>;
};

/** The checked payload of one write op. */
export type CellBridgeWritePayload<Op extends CellBridgeWriteOp> =
  CellBridgeFieldsOf<(typeof CELL_BRIDGE_WRITE_OPS)[Op]>;

/**
 * What the pod answered a frame's write. Never "applied" before it was.
 * For a run (`run_playbook`, `run_capability`) `approved` means it STARTED
 * (`data`: `{ sessionId, runId }` for a playbook, `{ result }` for a
 * capability) and `proposed` that it waits for the person. Frame contract
 * 39: `start_session` answers `{ sessionId }` (`deduped: true` when an open
 * session of the same goal was there), `create_rule` `{ ruleId }`,
 * `run_command` `{ threadId, runId }`. Frame contract 69: `capture_text`
 * answers `approved` with `data` a `CaptureTextAnswerData` (applied, or kept
 * as typed) or `proposed` with the proposal (the organised version waits);
 * `keep_link` answers `approved` with a `KeepLinkAnswerData`. Frame contract
 * 70: `send_line` answers `approved` with a `SendLineAnswerData`, or `denied`
 * with the pod's sentence, a `code` and `data.reason` (the pod's reasonCode).
 * Frame contract 76: `create_document` answers `approved` with a
 * `CreateDocumentAnswerData`, `create_view` with a `CreateViewAnswerData`, or
 * `denied` with the pod's sentence (an untrusted view, a type or kind that
 * cannot be made); a view that waits for review is `proposed`.
 */
export type CellBridgeMutateResult = {
  status: "approved" | "proposed" | "denied";
  data?: unknown;
  proposalId?: string;
  error?: string;
  /**
   * A denial the door TYPED (`error-codes.ts`, frame contract 36): carried
   * to the frame beside `error`. Absent: any other failure.
   */
  code?: CellBridgeErrorCode;
};

/**
 * `capture_text`'s `data` on an `approved` answer: `structured` = AI organised
 * the words and a rule of the person's already said yes (`applied`);
 * `kept_as_typed` = the words are saved as typed (`why`: `ai_unavailable`,
 * `question`, `nothing_found` or `filing_failed`; `ai` says in words why AI
 * could not, when it could not; `sourceDocumentId` is where they are kept).
 * A `proposed` answer carries `{ result: "structured", sessionId, proposalId }`.
 */
export type CaptureTextAnswerData =
  | {
      result: "structured";
      sessionId: string | null;
      proposalId: string | null;
      applied: boolean;
    }
  | {
      result: "kept_as_typed";
      why: "ai_unavailable" | "question" | "nothing_found" | "filing_failed";
      sourceDocumentId: string;
      sessionId: string | null;
      ai: unknown;
    };

/** `keep_link`'s `data` on an `approved` answer. */
export type KeepLinkAnswerData = { itemId: string; deduplicated: boolean };

/** `create_document`'s `data` on an `approved` answer: the new document. */
export type CreateDocumentAnswerData = { documentId: string };

/**
 * `create_view`'s `data` on an `approved` answer: the new view, and its
 * document when the type keeps its content in one (a whiteboard).
 */
export type CreateViewAnswerData = { viewId: string; documentId?: string };

/**
 * The view types a frame may ask for (`create_view` `type`): the pod's ONE
 * catalogue of what a person creates (`CREATABLE_VIEW_DEFINITIONS`: a
 * whiteboard in, the branch tree and the pipeline out), never a list of its
 * own. `views.create` itself takes any text, so the frame host checks here.
 */
export const CREATE_VIEW_FRAME_TYPES: readonly string[] =
  CREATABLE_VIEW_DEFINITIONS.map((definition) => definition.key);

/** The longest name `views.create` takes. */
export const CREATE_VIEW_NAME_MAX = 100;

/**
 * A frame's `create_view`, checked before anything is asked of the pod: the
 * type is one a person can create, the name (absent: the type's own) fits,
 * and a structured view names the kind it shows (`needsKind`: the host
 * resolves `profileSlug` to the kind's id, as `views.create` takes it).
 */
export function createViewFrameType(
  type: string,
  name: string | undefined
):
  | { ok: true; type: string; name: string; needsKind: boolean }
  | { ok: false; error: string } {
  const definition = CREATABLE_VIEW_DEFINITIONS.find((d) => d.key === type);
  if (!definition)
    return {
      ok: false,
      error: `"${type}" is not a view a person can make here.`,
    };
  const named = name?.trim() || definition.name;
  if (named.length > CREATE_VIEW_NAME_MAX)
    return {
      ok: false,
      error: `A view's name is at most ${CREATE_VIEW_NAME_MAX} characters.`,
    };
  return {
    ok: true,
    type: definition.key,
    name: named,
    needsKind: definition.category === "structured",
  };
}

/**
 * What a line may be sent to (frame contract 72): the targets the pod's
 * `sendLine` door takes (a test pins it equal to the service's own list).
 */
export const SEND_LINE_TARGET_KINDS = [
  "track",
  "entity",
  "document",
  "session",
] as const;
export type SendLineTargetKind = (typeof SEND_LINE_TARGET_KINDS)[number];

/**
 * `send_line`'s `data` on an `approved` answer, as the pod gave it
 * (`SendLineSent`): the conversation and the message the line became, and what
 * became of it (`answered` a waiting question, `woken` the room's agent,
 * `delivered` to a room somebody is in, `nobody_to_wake`, `unknown` a retry of
 * a send whose outcome is no longer known). The words ARE stored in each.
 */
export type SendLineAnswerData = {
  conversationId: string;
  messageId: string;
  delivery: "answered" | "woken" | "delivered" | "nobody_to_wake" | "unknown";
};

/** `properties`: at most this many keys. */
export const CELL_BRIDGE_MAX_PROPERTY_KEYS = 50;
/** `properties`: at most this many characters of JSON. */
export const CELL_BRIDGE_MAX_PROPERTIES_CHARS = 32 * 1024;
/**
 * A `structure!` field: at most this many characters of JSON. The pod's own
 * reader of it may hold less (`MAX_DECK_CHARS`, `MAX_PAGE_CHARS`, `@synap-core/markdown-core`).
 */
export const CELL_BRIDGE_MAX_STRUCTURE_CHARS = 1_000_000;
/** A string field: at most this many characters. */
export const CELL_BRIDGE_MAX_WRITE_STRING = 500;
/** A `text` field (an answer's words): at most this many characters. */
export const CELL_BRIDGE_MAX_WRITE_TEXT = 4000;
/**
 * The largest file a frame attaches (bytes): the pod's buffered upload cap
 * (`FILE_BUFFERED_MAX_BYTES`, `@synap-core/types/capability-media`, 10 MB;
 * a test pins the two equal). A larger file is refused in the frame.
 */
export const CELL_BRIDGE_MAX_ATTACH_BYTES = 10 * 1024 * 1024;
/** A `base64!` field: at most the base64 of the largest attachment. */
export const CELL_BRIDGE_MAX_ATTACH_BASE64_CHARS =
  Math.ceil(CELL_BRIDGE_MAX_ATTACH_BYTES / 3) * 4;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const MAX_DEPTH = 12;
/**
 * A `structure!` field nests deeper: the words of a page stand 13 levels in
 * (section, row, column, block, line, run, each with its list).
 */
const MAX_STRUCTURE_DEPTH = 20;

const SLUG64 = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor"]);

/** True only for an op in the table (own keys only). */
export function isCellBridgeWriteOp(op: unknown): op is CellBridgeWriteOp {
  return (
    typeof op === "string" &&
    Object.prototype.hasOwnProperty.call(CELL_BRIDGE_WRITE_OPS, op)
  );
}

/** What a frame reads when it asks for a write outside the table. */
export function cellBridgeUnknownWrite(operation: string): string {
  return `"${operation}" is not a change a view can ask for.`;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** Why `value` is not a JSON value a property may hold, or null. */
function jsonProblem(
  value: unknown,
  path: string,
  depth: number,
  deepest = MAX_DEPTH
): string | null {
  if (depth > deepest) return `${path} is nested too deeply.`;
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return null;
  if (typeof value === "number")
    return Number.isFinite(value) ? null : `${path} is not a finite number.`;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const p = jsonProblem(value[i], `${path}[${i}]`, depth + 1, deepest);
      if (p) return p;
    }
    return null;
  }
  if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      if (FORBIDDEN_KEYS.has(key)) return `${path} has a "${key}" key.`;
      const p = jsonProblem(value[key], `${path}.${key}`, depth + 1, deepest);
      if (p) return p;
    }
    return null;
  }
  return `${path} is not a JSON value.`;
}

function checkProperties(
  value: unknown,
  field: string
):
  | { ok: true; value: Record<string, CellBridgeJsonValue> }
  | { ok: false; error: string } {
  if (!isPlainObject(value))
    return { ok: false, error: `${field} must be an object.` };
  const keys = Object.keys(value);
  if (keys.length > CELL_BRIDGE_MAX_PROPERTY_KEYS)
    return {
      ok: false,
      error: `${field} has ${keys.length} keys; at most ${CELL_BRIDGE_MAX_PROPERTY_KEYS}.`,
    };
  const problem = jsonProblem(value, field, 0);
  if (problem) return { ok: false, error: problem };
  const json = JSON.stringify(value);
  if (json.length > CELL_BRIDGE_MAX_PROPERTIES_CHARS)
    return {
      ok: false,
      error: `${field} is too large (${json.length} characters; at most ${CELL_BRIDGE_MAX_PROPERTIES_CHARS}).`,
    };
  return {
    ok: true,
    value: JSON.parse(json) as Record<string, CellBridgeJsonValue>,
  };
}

/**
 * `given` narrowed to the fields of `rules` and checked, or why it is
 * refused. `name` is what a refusal calls the whole (an op, an action's
 * slug). Unknown fields are dropped; a field that breaks its rule refuses the
 * whole, never a part; `oneOf` names optional fields of which at least one
 * must be given. The ONE checker of the bridge's field rules: the write table
 * and a block action's input (`@synap-core/types/actions`) both use it.
 */
export function pickBridgeFields(
  name: string,
  rules: Readonly<Record<string, CellBridgeFieldRule>>,
  payload: unknown,
  oneOf?: readonly string[]
): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    return { ok: false, error: `"${name}" needs a payload object.` };
  const given = payload as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [field, rule] of Object.entries(rules)) {
    const present =
      Object.prototype.hasOwnProperty.call(given, field) &&
      given[field] !== undefined;
    if (!present) {
      if (rule.endsWith("!"))
        return { ok: false, error: `"${name}" needs ${field}.` };
      continue;
    }
    const value = given[field];
    switch (rule) {
      case "uuid!":
      case "uuid":
        if (!isUuid(value))
          return { ok: false, error: `${field} must be an id.` };
        out[field] = value;
        break;
      case "slug64!":
        if (typeof value !== "string" || !SLUG64.test(value))
          return {
            ok: false,
            error: `${field} must be a slug of at most 64 characters.`,
          };
        out[field] = value;
        break;
      case "string!":
      case "string":
        if (
          typeof value !== "string" ||
          value.length === 0 ||
          value.length > CELL_BRIDGE_MAX_WRITE_STRING
        )
          return {
            ok: false,
            error: `${field} must be text of 1 to ${CELL_BRIDGE_MAX_WRITE_STRING} characters.`,
          };
        out[field] = value;
        break;
      case "text":
      case "text!":
        if (
          typeof value !== "string" ||
          value.length === 0 ||
          value.length > CELL_BRIDGE_MAX_WRITE_TEXT
        )
          return {
            ok: false,
            error: `${field} must be text of 1 to ${CELL_BRIDGE_MAX_WRITE_TEXT} characters.`,
          };
        out[field] = value;
        break;
      case "string|null":
        if (
          value !== null &&
          (typeof value !== "string" ||
            value.length > CELL_BRIDGE_MAX_WRITE_STRING)
        )
          return { ok: false, error: `${field} must be text or null.` };
        out[field] = value;
        break;
      case "posint":
      case "posint!":
        if (!Number.isSafeInteger(value) || (value as number) < 1)
          return { ok: false, error: `${field} must be a positive integer.` };
        out[field] = value;
        break;
      case "base64!":
        if (
          typeof value !== "string" ||
          value.length === 0 ||
          value.length > CELL_BRIDGE_MAX_ATTACH_BASE64_CHARS ||
          value.length % 4 !== 0 ||
          !BASE64.test(value)
        )
          return {
            ok: false,
            error: `${field} must be a file's bytes as base64, at most ${CELL_BRIDGE_MAX_ATTACH_BYTES} bytes.`,
          };
        out[field] = value;
        break;
      case "structure!": {
        const problem = isPlainObject(value)
          ? jsonProblem(value, field, 0, MAX_STRUCTURE_DEPTH)
          : `${field} must be an object.`;
        if (problem) return { ok: false, error: problem };
        const json = JSON.stringify(value);
        if (json.length > CELL_BRIDGE_MAX_STRUCTURE_CHARS)
          return {
            ok: false,
            error: `${field} is too large (${json.length} characters; at most ${CELL_BRIDGE_MAX_STRUCTURE_CHARS}).`,
          };
        out[field] = JSON.parse(json);
        break;
      }
      case "object":
      case "object!": {
        const checked = checkProperties(value, field);
        if (!checked.ok) return checked;
        out[field] = checked.value;
        break;
      }
    }
  }
  if (oneOf && !oneOf.some((field) => out[field] !== undefined))
    return { ok: false, error: `"${name}" needs ${oneOf.join(" or ")}.` };
  return { ok: true, value: out };
}

/**
 * The frame's payload narrowed to the op's own fields and checked, or why it
 * is refused. Unknown fields (the lens, `viewContext`, `source`, `trusted`)
 * are dropped; a field that breaks its rule refuses the whole write, never a
 * partial one.
 */
export function pickBridgeWritePayload<Op extends CellBridgeWriteOp>(
  op: Op,
  payload: unknown
):
  | { ok: true; payload: CellBridgeWritePayload<Op> }
  | { ok: false; error: string } {
  if (!isCellBridgeWriteOp(op))
    return { ok: false, error: cellBridgeUnknownWrite(String(op)) };
  const picked = pickBridgeFields(
    op,
    CELL_BRIDGE_WRITE_OPS[op] as Readonly<Record<string, FieldRule>>,
    payload,
    CELL_BRIDGE_WRITE_ONE_OF[op]
  );
  if (!picked.ok) return picked;
  return {
    ok: true,
    payload: picked.value as unknown as CellBridgeWritePayload<Op>,
  };
}

/** What a module frame without a type reads when it asks for a change. */
export const CELL_BRIDGE_WRITE_NEEDS_TYPE =
  "This view has no type, so it cannot make changes.";

/**
 * Why a frame may not write at all, or null when it may. A stored HTML page
 * refuses every write (`CELL_BRIDGE_WRITE_REFUSED`, unchanged); a module
 * frame without a `typeKey` too: the pod resolves a write's trust from the
 * frame's type, and a frame with none has nothing to resolve.
 */
export function cellBridgeWriteRefusal(
  op: string,
  frame: {
    mechanism: "module" | "page";
    identity: { typeKey?: string; viewId?: string };
  }
): string | null {
  if (frame.mechanism !== "module") return CELL_BRIDGE_WRITE_REFUSED;
  if (!isCellBridgeWriteOp(op)) return cellBridgeUnknownWrite(op);
  if (!frame.identity.typeKey) return CELL_BRIDGE_WRITE_NEEDS_TYPE;
  return null;
}

// ── The palette brain's writes (frame contract 39) ──────────────────────────

/**
 * The scopes a frame's rule may name (`create_rule` `scope`): the pod (every
 * space), the host's space, or the person alone. The frame names the KIND
 * only: the space is always the host's (`createRuleFrameScope`).
 */
export const CREATE_RULE_FRAME_SCOPES = ["pod", "workspace", "user"] as const;
export type CreateRuleFrameScopeKind =
  (typeof CREATE_RULE_FRAME_SCOPES)[number];

/** What a frame reads when it names a space rule on a page in no space. */
export const CREATE_RULE_NEEDS_SPACE =
  "A rule for this space needs a page in a space: open one, or make it a rule for the pod.";

/**
 * The scope `skills.createRule` is sent for a frame's rule: the kind the
 * frame named (absent: the host's space when the page is in one, else the
 * pod, as the browser's composer does), with the HOST's space for a space
 * rule. A kind outside `CREATE_RULE_FRAME_SCOPES`, or a space rule on a page
 * in no space, is refused, never sent somewhere else.
 */
export function createRuleFrameScope(
  scope: string | undefined,
  lens: { workspaceId: string | null }
):
  | {
      ok: true;
      scope:
        | { kind: "pod" }
        | { kind: "user" }
        | { kind: "workspace"; workspaceId: string };
    }
  | { ok: false; error: string } {
  const kind = scope ?? (lens.workspaceId ? "workspace" : "pod");
  if (!(CREATE_RULE_FRAME_SCOPES as readonly string[]).includes(kind)) {
    return {
      ok: false,
      error: `scope must be one of ${CREATE_RULE_FRAME_SCOPES.join(", ")}.`,
    };
  }
  if (kind === "workspace") {
    return lens.workspaceId
      ? {
          ok: true,
          scope: { kind: "workspace", workspaceId: lens.workspaceId },
        }
      : { ok: false, error: CREATE_RULE_NEEDS_SPACE };
  }
  return { ok: true, scope: { kind: kind as "pod" | "user" } };
}

/**
 * The reason `focusSessions.create` gives a start it sent for review
 * (`data.reasonCode`, with `data.pendingProposalId`): the door throws on a
 * proposed start (its answer is a session), so a frame host's
 * `start_session` reads this to answer `proposed` with the request, never a
 * denial.
 */
export const SESSION_START_PROPOSED = "SESSION_START_PROPOSED" as const;

/** At most this many inputs one `run_command` carries. */
export const RUN_COMMAND_MAX_ARGUMENTS = 50;

/**
 * A `run_command`'s `argumentValues` as `intelligence.runCommand` takes them
 * (`Record<string, string>`): each input by its name, its value text. A
 * value that is not text is refused, never turned into one.
 */
export function commandArgumentValues(
  values: Record<string, CellBridgeJsonValue> | undefined
): { ok: true; values: Record<string, string> } | { ok: false; error: string } {
  const out: Record<string, string> = {};
  const entries = Object.entries(values ?? {});
  if (entries.length > RUN_COMMAND_MAX_ARGUMENTS) {
    return {
      ok: false,
      error: `argumentValues has ${entries.length} inputs; at most ${RUN_COMMAND_MAX_ARGUMENTS}.`,
    };
  }
  for (const [name, value] of entries) {
    if (typeof value !== "string" || value.length > CELL_BRIDGE_MAX_WRITE_TEXT)
      return {
        ok: false,
        error: `argumentValues.${name} must be text of at most ${CELL_BRIDGE_MAX_WRITE_TEXT} characters.`,
      };
    out[name] = value;
  }
  return { ok: true, values: out };
}
