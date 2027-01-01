/**
 * Proposals service — shared data access behind the MCP proposal tools.
 *
 * The MCP handlers (`synap_list_proposals`, `synap_governance`,
 * `synap_revise_proposal`) delegate here so the adapter does ZERO bespoke DB
 * work. These preserve the adapter's exact, creator-scoped semantics — which
 * differ from the review-queue doors (`proposals.list`/`groups` and Hub
 * `GET /api/hub/proposals`, which floor on LENS ∪ OWNERSHIP via
 * `proposalUserFloor`, so they also admit a TEAMMATE's rows in a shared
 * workspace). This door is the pure-ownership lens and is NOT interchangeable
 * with them.
 */

import {
  db,
  proposals,
  focusSessions,
  ProposalStatus,
  eq,
  and,
  or,
  desc,
  drizzleSql,
  getActingAgentUserId,
  transitionProposal,
  isUniqueViolation,
  ne,
  personalRequestVisibleWhere,
  isRunRequest,
  mayTouchOwnRecords,
  ACTS_WITH_ACCOUNT_OF_KEY,
  personalRequestSql,
  storedRequestTwinHash,
} from "@synap/database";
import type { ProposalRevision } from "@synap/database";
import { getRequestGrant } from "@synap/database";
import { isFencedGrant } from "../../access/grant-door-fence.js";
import { isDeepStrictEqual } from "node:util";
import { withCellContentFingerprint } from "../cells/cell-content-fingerprint.js";
import { TRPCError } from "@trpc/server";
import { assertReviewedRevision } from "../../utils/reviewed-revision.js";
import {
  COMPOSITE_OPERATION_KINDS,
  isCompositeProposalData,
  isNestedEnvelope,
} from "@synap-core/types/proposals";
import { findPodRegistrationCode } from "@synap-core/types/proposals/capability-run";
import type { ProposalStatusFilter } from "../../routers/hub-protocol/rest/_codecs/proposal.js";
import type { GraphRedecision } from "./redecide-graph-revision.js";
import { ownAgentUserFilter } from "../agent-identity-service.js";
import {
  isSharingRequest,
  SHARING_REQUEST_PINNED,
} from "./sharing-requests.js";
import {
  reviewPackageOfRow,
  type ReviewPackage,
} from "./review-package-of-row.js";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "proposals-service" });

/**
 * List proposals CREATED BY a user (optionally narrowed to a workspace/status),
 * newest first. `status` accepts the MCP arg strings — anything other than a
 * known state (or "all") maps to PENDING, and "all" skips the filter.
 *
 * Every value the `proposals.status` column can hold is selectable. Notably
 * `auto_approved`: an auto-approved agent write executes immediately and files
 * a proposal row purely as an audit receipt ("audited here for traceability" —
 * schema/proposals.ts). While this map held only three states, those receipts
 * were unlistable — and worse, asking for `auto_approved` silently fell through
 * to PENDING and returned a confidently wrong list.
 */
export async function listCreatedProposals(params: {
  createdBy: string;
  workspaceId?: string;
  /**
   * Gate 2: session review pack. When set, floors by **session ownership**
   * (caller owns the focus_session) and lists all proposals for that session —
   * not only rows createdBy the agent key (agent vs human createdBy mismatch).
   */
  sessionId?: string;
  status?: string;
  limit?: number;
  /** Rows to skip (newest first), for paging with `limit`. */
  offset?: number;
  /**
   * Only rows of this REVIEW PACKAGE (`reviewPackageOfRow`). Decided per row,
   * so it filters a bounded scan ({@link PACKAGE_SCAN_LIMIT}) of the newest
   * matching rows, then takes `limit`.
   */
  package?: ReviewPackage;
}): Promise<Array<typeof proposals.$inferSelect>> {
  const rows = await listCreatedProposalRows({
    ...params,
    limit: params.package ? PACKAGE_SCAN_LIMIT : params.limit,
  });
  if (!params.package) return rows;
  return rows
    .filter((r) => reviewPackageOfRow(r) === params.package)
    .slice(params.offset ?? 0, (params.offset ?? 0) + (params.limit ?? 20));
}

/** Rows a `package` filter scans before taking `limit`. */
const PACKAGE_SCAN_LIMIT = 500;

async function listCreatedProposalRows(params: {
  createdBy: string;
  workspaceId?: string;
  sessionId?: string;
  status?: string;
  limit?: number;
  offset?: number;
}): Promise<Array<typeof proposals.$inferSelect>> {
  const statusArg = params.status || "pending";
  // `satisfies` against the wire filter type: adding a status to the column
  // without naming it here is a compile error, not a silent fall-through to
  // PENDING — which is how both `auto_approved` and `expired` slipped past.
  const statusMap = {
    pending: ProposalStatus.PENDING,
    approved: ProposalStatus.APPROVED,
    rejected: ProposalStatus.REJECTED,
    auto_approved: ProposalStatus.AUTO_APPROVED,
    reverted: ProposalStatus.REVERTED,
    approval_failed: ProposalStatus.APPROVAL_FAILED,
    withdrawn: ProposalStatus.WITHDRAWN,
    expired: ProposalStatus.EXPIRED,
  } as const satisfies Record<
    Exclude<ProposalStatusFilter, "all">,
    ProposalStatus
  >;
  const status =
    (statusMap as Record<string, ProposalStatus>)[statusArg] ??
    ProposalStatus.PENDING;

  // Session pack path: verify ownership then list by sessionId only.
  if (params.sessionId) {
    const [owned] = await db
      .select({ id: focusSessions.id })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.id, params.sessionId),
          eq(focusSessions.userId, params.createdBy)
        )
      )
      .limit(1);
    if (!owned) return [];

    const conditions = [
      eq(proposals.sessionId, params.sessionId),
      personalRequestVisibleWhere(params.createdBy),
    ];
    if (statusArg !== "all") conditions.push(eq(proposals.status, status));
    return db
      .select()
      .from(proposals)
      .where(and(...conditions))
      .orderBy(desc(proposals.createdAt))
      .limit(params.limit ?? 20)
      .offset(params.offset ?? 0);
  }

  // AUTHOR FLOOR = me OR an agent I created.
  //
  // `createdBy` alone is the wrong column for agent lineage: it is overloaded
  // ("userId or agentUserId that authored this proposal" — schema/proposals.ts),
  // so a proposal filed by my own agent-user carries the AGENT's id there and
  // fell out of my own queue. Measured live: 4 of 6 pending rows returned.
  // Keying a lineage branch on `agentUserId` (FK-backed, always the agent)
  // catches the rows measured live. The THIRD branch covers the other half of
  // the overload: a write path that puts an agent id in `createdBy` while
  // leaving `agentUserId` NULL. No row on this pod has that shape today, and no
  // insert path produces it: every agent-authored write sets BOTH columns —
  // `permission-check.ts` (:1657/:1659 pending, :1226/:1227 auto-approve
  // receipt), `jobs/utils/automation-governance.ts` (:556/:557), and
  // `event-backed-proposal.ts` (:164/:179, whose `createdBy` can only fall back
  // to the agent id when `agentUserId` was passed). That invariant is
  // hand-maintained per call site with no tripwire, and has already been broken
  // once in the sibling direction (see the post-mortem comment at
  // `routers/capture.ts:2734`), so this branch is kept as the cheap structural
  // guard: both columns are indexed, so the extra semi-join is negligible.
  //
  // This deliberately does NOT reuse `utils/proposal-visibility.ts`'s rule: that
  // one's second branch is a WORKSPACE-MEMBERSHIP floor, which would admit a
  // TEAMMATE's agent-authored proposals in a shared workspace — the boundary
  // `utils/pending-capture-dedup.ts` defends. Only the lineage half transfers;
  // every branch here resolves through `ownAgentUserFilter`, floored on
  // `users.createdByUserId = me AND userType = 'agent'`.
  //
  // NOT a claim that the workspace floor is unreachable by an agent: it already
  // is. `synap_diagnose type:"proposal"` (services/diagnose/global.ts) counts
  // pending on the same MCP door under a workspace-bearing predicate.
  //
  // UPDATED (B1): the REVIEW-QUEUE doors — `proposals.list`/`groups` (tRPC)
  // and Hub `GET /api/hub/proposals` — no longer floor on the bare workspace
  // lens. Their default population is now LENS ∪ OWNERSHIP
  // (`proposalUserFloor`, routers/proposals/scope-conditions.ts), so a caller's
  // own row in an orphaned/unjoinable workspace is no longer invisible there.
  //
  // That does NOT make this queue interchangeable with them, and the contract
  // this comment protects is unchanged: THIS list is the pure-OWNERSHIP door
  // and must never acquire a workspace term. A membership branch here would
  // admit a TEAMMATE's rows — the union doors accept that deliberately (a
  // workspace admin is expected to review a teammate's proposal); this one is
  // the "what did *I* file" answer and must not. On a single-user pod the two
  // numbers coincide; add one teammate and they must not.
  const authorFloor = or(
    eq(proposals.createdBy, params.createdBy),
    ownAgentUserFilter(proposals.agentUserId, params.createdBy),
    ownAgentUserFilter(proposals.createdBy, params.createdBy)
  )!;
  const conditions = [
    authorFloor,
    personalRequestVisibleWhere(params.createdBy),
  ];
  if (params.workspaceId)
    conditions.push(eq(proposals.workspaceId, params.workspaceId));
  if (statusArg !== "all") conditions.push(eq(proposals.status, status));

  return db
    .select()
    .from(proposals)
    .where(and(...conditions))
    .orderBy(desc(proposals.createdAt))
    .limit(params.limit ?? 20)
    .offset(params.offset ?? 0);
}

/** Count PENDING proposals in a workspace (all authors). */
export async function countPendingProposals(
  workspaceId: string,
  userId: string
): Promise<number> {
  const rows = await db
    .select({ count: drizzleSql<number>`cast(count(*) as integer)` })
    .from(proposals)
    .where(
      and(
        eq(proposals.workspaceId, workspaceId),
        eq(proposals.status, ProposalStatus.PENDING),
        personalRequestVisibleWhere(userId)
      )
    );
  return rows[0]?.count ?? 0;
}

// ---------------------------------------------------------------------------
// Shared revise core — the ONE door every "merge a patch into a pending
// proposal" caller routes through (tRPC `revise`, hub `updateProposal`, MCP
// `reviseProposal`). Folds in the best of the three doors that had drifted:
//   • row-lock (`SELECT … FOR UPDATE`) so no lost update  (was Door C's strength)
//   • assert PENDING under the lock → CONFLICT, never silent success (Door A intent)
//   • the ONE nesting contract (`isNestedEnvelope`) so an inner-fields patch lands
//     in the SAME slot the approve executors read, regardless of caller
//   • append a `revisionHistory` entry on EVERY revise (was Door C only) so
//     "Save & Approve" is finally recorded for the analyzer loop
// ---------------------------------------------------------------------------

/**
 * A field-edit patch expressed in the caller's own language:
 *   - `"inner"`   — inner entity-level fields (the IS `update_proposal` tool and
 *     any programmatic reviser send these FLAT). For a nested-reader envelope
 *     they merge into `envelope.data` (the slot the executor reads); for a flat
 *     envelope (document / composite `{operations}` / capability.* / workspace/*)
 *     they merge at the top level.
 *   - `"envelope"` — a top-level envelope patch. The Studio reviewer's
 *     "Save & Approve" pre-wraps its edited inner as `{ data: inner }`, so the
 *     tRPC `revise` door hands that through verbatim as an envelope patch —
 *     byte-identical to the historic top-level merge.
 */
export type ProposalRevisionPatch = {
  kind: "inner" | "envelope";
  fields: Record<string, unknown>;
  /**
   * Text replacements in a long text field (a cell's source), so a revise
   * need not resend the whole text (ticket e1d590e1). Resolved into `fields`
   * before any check: {@link applyTextEdits}.
   */
  textEdits?: ReadonlyArray<{ field: string; find: string; replace: string }>;
};

/**
 * Turn a patch's `textEdits` into whole field values, read from the patch's
 * own `fields` when it sets the field, else from the stored level the patch
 * writes to. Each `find` must occur EXACTLY once, else nothing is revised and
 * the error names it (an ambiguous edit is a guess). Every later check sees a
 * plain `fields` patch.
 */
export function applyTextEdits(
  envelope: Record<string, unknown>,
  patch: ProposalRevisionPatch
): ProposalRevisionPatch {
  if (!patch.textEdits?.length) return patch;
  const bad = (message: string) =>
    new TRPCError({ code: "BAD_REQUEST", message });
  const stored = patchedLevel(envelope, patch);
  const fields = { ...patch.fields };
  for (const { field, find, replace } of patch.textEdits) {
    const current = Object.hasOwn(fields, field)
      ? fields[field]
      : stored[field];
    if (typeof current !== "string") {
      throw bad(
        `textEdits: \`${field}\` is not a text field of this proposal.`
      );
    }
    const at = find === "" ? -1 : current.indexOf(find);
    if (at === -1) {
      throw bad(
        `textEdits: \`${field}\` does not contain ${JSON.stringify(find.slice(0, 80))}. Nothing was revised.`
      );
    }
    if (current.indexOf(find, at + 1) !== -1) {
      throw bad(
        `textEdits: ${JSON.stringify(find.slice(0, 80))} occurs more than once in \`${field}\`; include more of the text around it. Nothing was revised.`
      );
    }
    fields[field] =
      current.slice(0, at) + replace + current.slice(at + find.length);
  }
  return { kind: patch.kind, fields };
}

/**
 * Envelope keys that are SYSTEM-authored and therefore never patchable by a
 * revise, at either level a reader looks for them.
 *
 * `sourceFile` is the staged-blob reference (`{documentId, storageKey, …}`).
 * `stagedSourceBlobFrom` reads it off the envelope top level (composite
 * proposals) OR off `.data` (entity/update proposals), so both levels are
 * protected — checking only the top level would leave the nested door open.
 */
/**
 * Fields a revision may never SET, and which are restored if a wholesale `data`
 * replacement drops them.
 *
 * `sourceFile` — staged bytes; dropping it orphans them (no terminal door would
 * ever see a reference to discard).
 *
 * `sourceId` — an AUTHORITY INPUT, not descriptive data. `computeCanReviewApproval`
 * derives `isOwner` from it (`review-authority.ts:153`, `:202`), and under the
 * default `owner_and_admins` policy `isOwner` ALONE grants approval to a caller
 * with no workspace membership at all. Left patchable, an agent authorised by the
 * author rung could `patch: {fields:{sourceId:"<any user id>"}}` on its own pending
 * proposal and hand that user approval authority over it — converting "needs an
 * admin" into "this viewer can approve". The agent-class floor added alongside this
 * covers the READ (an agent naming ITSELF); it cannot cover the WRITE, which is why
 * the field is pinned here. Nothing a reviser legitimately expresses requires
 * changing it: it is stamped once, by the door that created the proposal.
 */
/** The requests that decide where a space's AI posts go. */
const DELIVERY_REQUEST = "workspace.update:delivery";
const DELIVERY_OPERATIONS: ReadonlySet<unknown> = new Set([
  "set_delivery_preferences",
  "allow_delivery_target",
]);

/**
 * Fields a revise may not change for ONE proposal type (on top of
 * `PROTECTED_ENVELOPE_FIELDS`). A `messaging.external.send` is a message to
 * ONE person on ONE channel through ONE account (channels wave, lane D): the
 * author agent may still revise the words, but a revise that repointed the
 * channel would have the person approve a card for Marie and send to Bob.
 * The approval executor also sends to the row's `targetId` and refuses a
 * `data.channelId` that differs from it.
 */
export const PROTECTED_FIELDS_BY_TYPE: Readonly<
  Record<string, readonly string[]>
> = {
  "messaging.external.send": [
    "channelId",
    "entityId",
    "accountId",
    "provider",
    "platform",
    "threadId",
    "delivery",
  ],
  // `webhook/inbound_source.connect` (decision abaaa696): the card's request
  // (which source, which host project, which variables), the preview the
  // person read and its summary ARE what the approval acts on, and the
  // executor's own stamps (`progress`: which source this card minted;
  // `receipt`) decide what a retry replaces. Nothing in it is the author's to
  // reword after a person has seen it; `data` is pinned so a patch cannot
  // nest a second envelope the card would show instead. `_summary` also
  // stands for the revise's `summary` argument (the card shows it first).
  "inbound_source.connect": [
    "request",
    "preview",
    "summary",
    "_summary",
    "progress",
    "receipt",
    "data",
  ],
  // `installation/request` (the row's type is `request` on target
  // `installation`; looked up as `installation.request`, see
  // `typeProtectedKey`): an agent's ask for a tool on one of the person's
  // computers. WHAT is installed where, at which version and definition,
  // from which catalog entry, with which settings over which base, is what
  // the person approves; the author agent may reword its reasoning, never
  // move the card after it was written (review of PR #1592). `data` is
  // pinned too: a wholesale replacement of the ask could DROP a key (the
  // `definition` an update is held to) where a per-key check sees nothing.
  "installation.request": [
    "data",
    "settingsAsked",
    "settingsBase",
    "settings",
    "action",
    "version",
    "computerId",
    "id",
    "capabilityKey",
    "kind",
    "definition",
    "catalog",
  ],
  // An agent's personality ask (decision 689e87e9): WHICH personality it
  // writes (its row, slug and scope) and, for an edit or an archive, what it
  // held when filed (`__before`, the side the person compares against) are
  // pinned; the author agent may still revise the text it proposes.
  "personality.create": ["slug", "scope"],
  "personality.update": ["id", "slug", "scope", "__before"],
  "personality.archive": ["id", "slug", "scope", "__before"],
  // Which change of a space a request is: a revise never turns one into
  // another (its card would still describe the first).
  "workspace.update": ["operation"],
  "workspaces.update": ["operation"],
  // Where a space's AI posts go (`services/delivery-settings.ts`): the outside
  // channel and the sentence that names it ARE what the person approves.
  [DELIVERY_REQUEST]: [
    "id",
    "operation",
    "target",
    "deliveryPreferences",
    "summary",
    "_summary",
  ],
};

/**
 * The ONLY fields a revise may change, for a type whose request is otherwise
 * exactly what the person approves. A field not listed is refused, so one
 * added to the request later is pinned from the start.
 *
 * `capability.install` (finding 15f4851e): which package, from which source
 * and listing, where its install reaches, and every word of its card are read
 * from the catalog when it is filed. Its settings (`params`, the setup
 * repair) are the author's to change.
 *
 * `delete`, `delete_pack`, `purge`: the records it names are all there is to
 * approve (with, for many, when it was asked and how many of which kind), so
 * nothing in it is revisable. Withdraw it and ask again.
 */
export const REVISABLE_FIELDS_BY_TYPE: Readonly<
  Record<string, readonly string[]>
> = {
  "capability.install": ["params"],
  // An agent's ask to add or change a credential: only the key a person hands
  // over (the approval checks that they did) is written onto it.
  add_credential: ["newKeySecretId", "newKeyIsNew"],
  update_credential: ["newKeySecretId", "newKeyIsNew"],
  delete: [],
  delete_pack: [],
  purge: [],
  // A step's request: the step, and the finished record an answer reopens
  // (`reopens`, `refusalReopens`), are what the person answers and what their
  // answer is checked against. Nothing in it is the author's to change.
  "playbook.stage_gate": [],
  // A send an automation that asks first planned: where it goes, what it
  // carries and which secret references sign it are the plan the person
  // approves and the approval sends. Nothing in it is revisable: a revise
  // that could move the URL would carry the owner's secret elsewhere.
  "automation.send": [],
};

/** The first field a patch changes that is not one it may. */
function patchChangesOther(
  patch: ProposalRevisionPatch,
  envelope: Record<string, unknown>,
  allowed: readonly string[]
): string | null {
  for (const [key, value] of Object.entries(patch.fields)) {
    if (allowed.includes(key) || isDeepStrictEqual(value, envelope[key]))
      continue;
    // A patch's own `data` would nest a second request under this one.
    return key === "data" && value && typeof value === "object"
      ? (Object.keys(value)[0] ?? key)
      : key;
  }
  return null;
}

/**
 * The `PROTECTED_FIELDS_BY_TYPE` key of a proposal: its type as stored, else
 * `<targetType>.<type>` (the gate stores the bare verb, `request`, with the
 * subject in `targetType`).
 */
export function typeProtectedKey(
  proposalType: string | null | undefined,
  envelope: Record<string, unknown>
): string | undefined {
  if (!proposalType) return undefined;
  if (PROTECTED_FIELDS_BY_TYPE[proposalType]) return proposalType;
  // Filed flat or with its change under `data`: the operation says which.
  const inner = (envelope.data ?? {}) as Record<string, unknown>;
  if (
    DELIVERY_OPERATIONS.has(inner.operation) ||
    DELIVERY_OPERATIONS.has(envelope.operation)
  ) {
    return DELIVERY_REQUEST;
  }
  const qualified =
    typeof envelope.targetType === "string"
      ? `${envelope.targetType}.${proposalType}`
      : null;
  return qualified && PROTECTED_FIELDS_BY_TYPE[qualified]
    ? qualified
    : undefined;
}

/** Why a type's pinned field is refused, said to the caller that touched it. */
const PROTECTED_TYPE_REASON: Readonly<Record<string, string>> = {
  "messaging.external.send":
    "it names who the message goes to and through which account; the person approves that. Withdraw it and file a new one to write to someone else.",
  "inbound_source.connect":
    "it is what the person approves: which source gets a new secret and which host project receives it. Withdraw it and file inbound_source.connect again.",
  add_credential:
    "it is what the person approves: which credential is added, and where. Withdraw it and file it again.",
  update_credential:
    "it is what the person approves: which credential changes, and how. Withdraw it and file the change again.",
  "installation.request":
    "it is what the person approves: which tool goes on which computer, at which version, with which settings. Withdraw it and ask again.",
  "capability.install":
    "it is what the person approves: which package is installed, from which source, and how far its install reaches. Withdraw it and ask to install the other package.",
  delete_pack:
    "it is what the person approves: which records are deleted, how many, and since when their own changes are kept. Withdraw it and ask again with the other records.",
  delete:
    "it names what the person approves deleting. Withdraw it and ask to delete the other one.",
  purge:
    "it names what the person approves deleting for good. Withdraw it and ask to delete the other one.",
  "playbook.stage_gate":
    "it is what the person answers: which step, and what their answer changes on the record.",
  "automation.send":
    "it is what the person approves: what the automation sends, and where. Run the automation again to plan another send.",
  "personality.create":
    "it names which personality the person approves making. Withdraw it and propose the other one.",
  "personality.update":
    "it names which personality the edit changes and what it held when proposed. Withdraw it and propose the edit again.",
  "personality.archive":
    "it names which personality is archived and what it held when proposed. Withdraw it and propose the archive again.",
  "workspace.update":
    "it says which change of the space the person approves. Withdraw it and ask for the other one.",
  "workspaces.update":
    "it says which change of the space the person approves. Withdraw it and ask for the other one.",
  [DELIVERY_REQUEST]:
    "it names the outside channel the person approves. Withdraw it and ask for the other one.",
};

/**
 * The fields of a `messaging.external.send` a key limited to spaces may still
 * revise: the words, never the recipient or the account.
 */
export const MESSAGE_WORD_FIELDS: readonly string[] = ["body", "subject"];

export const PROTECTED_ENVELOPE_FIELDS = [
  "sourceFile",
  "sourceId",
  // `connectionSync` — stamped ONLY by the connection-sync door when it files a
  // connection's import.graph. It is an AUTHORITY INPUT twice over: approving a
  // proposal that carries it can mint the connection's `auto` governance rule
  // (`applyConnectionSyncApproval`), and every write materialized from it is
  // tagged `origin: "sync"`, which silently skips every event automation. A
  // revise that could set it would let any reviser suppress automations on an
  // unrelated approval, or plant `keepSyncing` on a pending import.
  "connectionSync",
  // `sessionSource` — stamped ONLY by `insertPendingProposal` when the row's
  // session was DERIVED (a guess, not named). It is an AUTHORITY INPUT: both
  // approve doors read it (`storedSessionSource`) to keep the guessed session's
  // project off the approved entities, because `belongs_to_project` widens
  // access. A reviser that could clear it would re-arm that placement on its own
  // pending proposal; one that could plant it would strip a real project.
  "sessionSource",
  // Why the insert door bound the session: the door's record, never a change.
  "sessionBoundBy",
  "sessionBindPending",
  // `asked` — the frozen copy of what an `app/connect` / `agent/connect`
  // request asked for, written at filing. Both executors refuse an approval
  // wider than it, so a revise that could rewrite it could widen the access
  // being approved.
  "asked",
  // The identity of an `agent/connect` / `app/connect` request: WHICH key is
  // activated, for WHICH agent, for WHICH app. A revise that could repoint them
  // would have a person approve one connection and activate another.
  "keyId",
  "agentUserId",
  "appId",
  // `kindFields` — the field defs a NEW kind's proposal creates on approval
  // (ticket a375443d). The proposal summary names them at filing; a revise
  // that could rewrite them would have a person approve one schema and
  // receive another (pod-wide base fields included).
  "kindFields",
  // `requiredToolIds` / `requiredToolNames` — the tools a code skill
  // `requires` (ticket c5058d24). Those edges ARE the scope its own provider
  // calls run under without a second review (`verbAct`), so a revise that
  // could add one would widen a scope the person never saw.
  "requiredToolIds",
  "requiredToolNames",
  // `__editBase` — the base a governed edit was filed on (`edit-base.ts`):
  // its approval writes only if the touched fields still hold it. A revise
  // that could clear it would re-arm the lost update (finding 3e98af1b).
  "__editBase",
  // `asPerson` / `instanceLabel` (W3): a request the CLI filed AS THE PERSON
  // needs a proof of presence in every mode, and the audit names the computer
  // it came from. A revise that could clear `asPerson` would drop that proof
  // in report mode; one that could rewrite `instanceLabel` would put another
  // computer's name on the approval.
  "asPerson",
  "instanceLabel",
  // `askLife` (A7, #1888 review f) — the question lives a session-update door
  // VETTED when it filed the patch (`vetAskResolvesWhen`): server-only. The
  // approval stamps them (`stampAskLife`), and a stamp carrying `resolvedBy`
  // RETIRES the question it names. A revise that could set it would let an
  // agent retire any open question of the person's on approval, with a
  // receipt it invented.
  "askLife",
  // `keptByPerson`: a person reopened this request after the reconciler closed
  // it (`proposals.reopen`), so no sweep ends it again. A revise that could
  // plant it would exempt an agent's own request from every sweep.
  "keptByPerson",
  // `actsWithAccountOf` — whose account approving the request runs with, read
  // by the insert door from the credential (`run-account.ts`). It decides who
  // alone may read and decide the request (`personal-proposal-targets.ts`): a
  // revise that could clear it would open another person's request to the
  // space, one that could set it would take a request from its reviewers.
  "actsWithAccountOf",
] as const;

/**
 * PLACEMENT the create door RESOLVED and persisted (invariant I3), which the
 * approve executor and the jobs materializer replay VERBATIM:
 *   - `resolvedWorkspaceId` — the lens the row lands in;
 *   - `resolvedHomeWorkspaceId` — the space a pod-wide row is filed for
 *     (0355), whose members it is then shared with.
 * A revise that could change either would land (or SHARE) the row somewhere
 * the reviewer never saw and the create door never authorized — e.g. plant a
 * home so a pending pod-wide decision is published to a space on approval.
 * No revise flow sets them (the destination re-target moves the proposal's
 * own `workspaceId` COLUMN, never these). Pinned, not protected: the Studio's
 * "Save & Approve" resends the whole inner payload, so a patch may ECHO the
 * stored value — only a DIFFERENT value is refused.
 */
export const PINNED_PLACEMENT_FIELDS = [
  "resolvedWorkspaceId",
  "resolvedHomeWorkspaceId",
  // `workspacePlacement` — the rung of the space ladder that placed a
  // proposed session start (W3); the approval stamps it on the session, and a
  // ladder rung widens an app grant's reach over it (D2 a). A revise that could
  // plant or change it would widen that reach after the person read the card.
  "workspacePlacement",
] as const;

/** The pinned placement field a patch would CHANGE at either level, or null. */
function patchChangesPinnedPlacement(
  envelope: Record<string, unknown>,
  patch: ProposalRevisionPatch
): (typeof PINNED_PLACEMENT_FIELDS)[number] | null {
  const asRecord = (v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : undefined;
  const storedInner = asRecord(envelope.data);
  const same = (a: unknown, b: unknown) =>
    JSON.stringify(a ?? null) === JSON.stringify(b ?? null) &&
    (a === undefined) === (b === undefined);
  // [patched level, stored level] pairs, the way the merge below applies them.
  const levels: Array<
    [Record<string, unknown> | undefined, Record<string, unknown> | undefined]
  > =
    patch.kind === "inner" && isNestedEnvelope(envelope)
      ? [[patch.fields, storedInner]]
      : [
          [patch.fields, envelope],
          [asRecord(patch.fields.data), storedInner],
        ];
  for (const key of PINNED_PLACEMENT_FIELDS) {
    for (const [patched, stored] of levels) {
      if (
        patched &&
        Object.hasOwn(patched, key) &&
        !same(patched[key], stored?.[key])
      ) {
        return key;
      }
    }
  }
  return null;
}

/**
 * The stored level an inner patch merges into: `.data` of a nested envelope,
 * else the envelope itself (`computeRevisedEnvelope`).
 */
function patchedLevel(
  envelope: unknown,
  patch: ProposalRevisionPatch
): Record<string, unknown> {
  const env = (envelope ?? {}) as Record<string, unknown>;
  const inner = env.data;
  return patch.kind === "inner" &&
    isNestedEnvelope(env) &&
    inner &&
    typeof inner === "object" &&
    !Array.isArray(inner)
    ? (inner as Record<string, unknown>)
    : env;
}

/**
 * The protected field a patch would SET or ALTER at either level, or null.
 *
 * ALTER means a value that DIFFERS from the stored one (deep-equal), never mere
 * presence: the web reviewer's "Save & Approve" / "Save draft" send the whole
 * stored inner back (`{ data: <inner> }`), protected keys included and
 * unchanged, and a presence check refused every such edit on a kind carrying
 * `kindFields` or a skill declaring tools (review of #199, R1). An OMITTED key
 * is restored by the re-pin in `computeRevisedEnvelope`.
 *
 * Compared with the stored value at the place the patch WRITES it: an inner
 * patch onto a nested envelope merges into `.data`, anything else at the top;
 * a patch's own `data[k]` then lands one level below that.
 *
 * Returns the offending KEY rather than a boolean so the error can name the
 * field the caller actually touched. The message used to hardcode `sourceFile`,
 * which was correct while that was the only entry and became a lie the moment a
 * second one was added — telling a caller to stop sending a field they never
 * sent. Prose in this codebase is executable; the message is derived, not typed.
 */
function patchAltersProtectedField<K extends string>(
  patch: ProposalRevisionPatch,
  envelope: Record<string, unknown>,
  keys: readonly K[]
): K | null {
  const { fields } = patch;
  const asRecord = (v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : undefined;
  const storedTop =
    patch.kind === "inner" && isNestedEnvelope(envelope)
      ? (asRecord(envelope.data) ?? {})
      : envelope;
  const storedNested = asRecord(storedTop.data) ?? {};
  const nested = asRecord(fields.data);
  const alters = (
    patched: Record<string, unknown>,
    stored: Record<string, unknown>,
    key: string
  ) =>
    Object.hasOwn(patched, key) &&
    !isDeepStrictEqual(patched[key], stored[key]);
  return (
    keys.find(
      (key) =>
        alters(fields, storedTop, key) ||
        (nested ? alters(nested, storedNested, key) : false)
    ) ?? null
  );
}

/** Why each protected field is refused — shown to the caller that touched it. */
const PROTECTED_FIELD_REASON: Record<
  (typeof PROTECTED_ENVELOPE_FIELDS)[number],
  string
> = {
  sourceFile: "it is system-authored file provenance, not reviewable content",
  sourceId:
    "it is the authority input reviewer eligibility is derived from, not reviewable content",
  connectionSync:
    "it is stamped by the connection-sync door and decides automation fan-out and sync governance, not reviewable content",
  sessionSource:
    "it records that the proposal's session was guessed, and decides whether approval places the write into that session's project, not reviewable content",
  sessionBoundBy:
    "it records why the pod bound the proposal to its session (the binder's cause), not reviewable content",
  sessionBindPending:
    "it marks a proposal the pod has yet to bind to its session, not reviewable content",
  asked:
    "it is what the access request originally asked for; a revise may narrow the requests, never rewrite what was asked",
  keyId:
    "it names the key an approval activates; a revise may narrow what it may do, never repoint it",
  agentUserId:
    "it names the agent the proposal is about; a revise may not repoint it to another agent",
  appId:
    "it names the app an approval connects; a revise may not repoint it to another app",
  kindFields:
    "it is the schema the person approves with the kind; propose the kind again to change its fields",
  requiredToolIds:
    "it is the tool scope the person approves with the skill; propose the skill again to change it",
  requiredToolNames:
    "it names the tool scope the person approves with the skill; propose the skill again to change it",
  asPerson:
    "it records that the request was filed as the person, which requires a proof of presence to approve",
  instanceLabel:
    "it names the computer the request came from, stamped from that computer's own key",
  askLife:
    "it is the question lives the door vetted when it filed the update (server-only); file the update again to change them",
  keptByPerson:
    "it records that a person reopened the request, not reviewable content",
  actsWithAccountOf:
    "it records whose account approving the request runs with, read by the pod when it was filed, not reviewable content",
  __editBase:
    "it is the version the edit was proposed on (server-only); its approval writes only if that version still holds, so propose the edit again to base it on the current one",
};

/** Does this revision change the stored request in any way? */
function revisesAnything(
  params: MergeProposalRevisionParams,
  stored: unknown
): boolean {
  const { patch, summary, reasoning, workspaceId, projectId } = params;
  return (
    summary !== undefined ||
    reasoning !== undefined ||
    workspaceId !== undefined ||
    projectId !== undefined ||
    !!patch?.textEdits?.length ||
    (!!patch &&
      patchChangesOther(patch, patchedLevel(stored, patch), []) !== null)
  );
}

export interface ComputeRevisedEnvelopeParams {
  /**
   * The row's `proposal_type`, when the caller has it: some types pin fields
   * of their own (`PROTECTED_FIELDS_BY_TYPE`).
   */
  proposalType?: string | null;
  /** The stored `proposals.data` envelope (never mutated). */
  envelope: Record<string, unknown>;
  /** Optional field edits (see {@link ProposalRevisionPatch}). */
  patch?: ProposalRevisionPatch;
  /** Human-readable summary — stored as `_summary` at the envelope top level. */
  summary?: string;
  /** Reasoning — stored as `reasoning` at the envelope top level. */
  reasoning?: string;
  /** The actor filing the revision — recorded as `by` on the history entry. */
  actorId?: string | null;
  /**
   * The AGENT that filed this revision on `actorId`'s behalf, when there is
   * one — recorded as `actingAgentUserId` on the entry. Attribution only.
   */
  actingAgentUserId?: string | null;
  /**
   * The pod's one "does this name read as a credential" rule
   * (`isSecretParamName`), needed only to apply `parameterEdits`. The locked
   * revise passes it; a caller without it cannot edit tool-run arguments.
   */
  isSecretName?: (key: string) => boolean;
}

/**
 * The ONE field a person's edit of a tool run's text arguments travels in
 * (`proposals.revise` `data.parameterEdits`: `{ <argument>: <new text> }`).
 * Applied KEY BY KEY onto `parameters`, never as a wholesale replace: the
 * card cannot see a credential's value (the pod never sends it), so a whole
 * `parameters` object from it would erase it; and the revision entry then
 * records only the keys that changed, so no credential rides the chain.
 * TEXT ONLY in v1: an existing, non-credential argument whose stored value is
 * text, replaced by text.
 */
export const PARAMETER_EDITS_FIELD = "parameterEdits";

function takeParameterEdits(fields: Record<string, unknown>): {
  rest: Record<string, unknown>;
  edits: Record<string, string> | null;
} {
  if (!(PARAMETER_EDITS_FIELD in fields)) return { rest: fields, edits: null };
  const { [PARAMETER_EDITS_FIELD]: raw, ...rest } = fields;
  const bad = (message: string) =>
    new TRPCError({ code: "BAD_REQUEST", message });
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw bad("`parameterEdits` must be an object of argument -> new text.");
  }
  if ("parameters" in rest) {
    throw bad(
      "Send either `parameters` (whole) or `parameterEdits` (the changed text), not both."
    );
  }
  const edits: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== "string") {
      throw bad(`\`${key}\` can only be changed to text.`);
    }
    edits[key] = value;
  }
  return { rest, edits };
}

/** A nested `cell/define` envelope whose payload carries the content to stamp. */
function isCellDefineEnvelope(
  envelope: Record<string, unknown>
): envelope is Record<string, unknown> & { data: Record<string, unknown> } {
  return (
    envelope.targetType === "cell" &&
    envelope.changeType === "define" &&
    isNestedEnvelope(envelope) &&
    !!envelope.data &&
    typeof envelope.data === "object" &&
    !Array.isArray(envelope.data)
  );
}

/**
 * PURE (no DB): compute the merged envelope + the `revisionHistory` entry for a
 * revise. The nesting decision is the shared `isNestedEnvelope` SSOT — the exact
 * predicate `buildRequestFromProposal` and the approve executors branch on — so
 * the SAME logical edit produces the SAME stored shape regardless of door.
 * Identity fields (`targetType`/`changeType`/`requestId`) are ALWAYS re-pinned
 * from the original envelope so a patch can never clobber what approve keys on.
 */
export function computeRevisedEnvelope(params: ComputeRevisedEnvelopeParams): {
  merged: Record<string, unknown>;
  revision: ProposalRevision;
} {
  const { envelope, summary, reasoning, actorId } = params;
  const edited = params.patch
    ? applyTextEdits(envelope, params.patch)
    : undefined;
  const taken = edited
    ? takeParameterEdits(edited.fields)
    : { rest: undefined, edits: null };
  const patch: ProposalRevisionPatch | undefined = edited
    ? { ...edited, fields: taken.rest ?? edited.fields }
    : undefined;

  // ── System-authored provenance is not reviewer-editable ─────────────────
  // `data.sourceFile` is written ONLY by `stageSourceBlob`'s callers and names
  // a `documents` row + storage key that the approval path LINKS onto an entity
  // and the rejection path DELETES. A revise that could set it turned the
  // reviewer's own edit door into a cross-tenant primitive: point your own
  // proposal at someone else's documentId, approve, and `entities.document_id`
  // — the column the presigned-URL door trusts — hands you their bytes.
  // Enforced HERE, in the shared core, so all three revise doors (tRPC
  // `revise`, MCP `synap_revise_proposal`, Hub `updateProposal`) inherit it.
  const protectedField = patch
    ? patchAltersProtectedField(patch, envelope, PROTECTED_ENVELOPE_FIELDS)
    : null;
  if (protectedField) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        `A revision cannot set or alter \`${protectedField}\` — ` +
        `${PROTECTED_FIELD_REASON[protectedField]}.`,
    });
  }
  // A proposal type's own pinned fields: WHO a message goes to is what the
  // person approves, so a revise may change the words, never the recipient.
  const typeKey = typeProtectedKey(params.proposalType, envelope);
  const typeProtected = typeKey ? PROTECTED_FIELDS_BY_TYPE[typeKey] : undefined;
  const revisable =
    params.proposalType &&
    Object.hasOwn(REVISABLE_FIELDS_BY_TYPE, params.proposalType)
      ? REVISABLE_FIELDS_BY_TYPE[params.proposalType]
      : undefined;
  const typeField = !patch
    ? null
    : revisable
      ? patchChangesOther(patch, envelope, revisable)
      : typeProtected
        ? patchAltersProtectedField(patch, envelope, typeProtected)
        : null;
  // The revise's `summary` argument writes `_summary`, the text the card
  // shows first: a type that pins `_summary` refuses it too.
  const summaryField =
    summary !== undefined &&
    (revisable || typeProtected?.includes("_summary")) &&
    summary !== envelope._summary
      ? "_summary"
      : null;
  if (typeField ?? summaryField) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `A revision cannot change \`${typeField ?? summaryField}\` — ${PROTECTED_TYPE_REASON[typeKey ?? params.proposalType!]}`,
    });
  }
  // A skill's `kind` is what every review labels it (code, instruction), so
  // a revise may not relabel what the person is asked to approve; the page-
  // only rule reads what the skill carries either way (`skillRequestExecutes`).
  if (
    patch &&
    envelope.targetType === "skill" &&
    patchAltersProtectedField(patch, envelope, ["kind"])
  ) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "A revision cannot change a skill's `kind` — it is what the person approves the skill as; propose the skill again to change it.",
    });
  }
  const pinnedField = patch
    ? patchChangesPinnedPlacement(envelope, patch)
    : null;
  if (pinnedField) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        `A revision cannot change \`${pinnedField}\` — it is where the create ` +
        `door placed this write (and who it is shared with); reject it and ` +
        `create it again where it belongs.`,
    });
  }
  const before: Record<string, unknown> = {};
  const historyPatch: Record<string, unknown> = {};

  let merged: Record<string, unknown> = { ...envelope };

  if (patch) {
    if (patch.kind === "inner" && isNestedEnvelope(envelope)) {
      // Inner-fields patch onto a nested-reader envelope → merge into `.data`.
      const priorInner = (envelope.data ?? {}) as Record<string, unknown>;
      for (const key of Object.keys(patch.fields)) {
        before[key] = priorInner[key];
        historyPatch[key] = patch.fields[key];
      }
      merged.data = { ...priorInner, ...patch.fields };
    } else {
      // Envelope patch, OR an inner patch onto a flat envelope → merge at top.
      for (const key of Object.keys(patch.fields)) {
        before[key] = envelope[key];
        historyPatch[key] = patch.fields[key];
      }
      merged = { ...merged, ...patch.fields };
    }
  }

  if (taken.edits) {
    if (
      params.proposalType !== "capability.run" ||
      isNestedEnvelope(envelope)
    ) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Only a tool run's arguments can be edited this way.",
      });
    }
    const current = envelope.parameters;
    if (!current || typeof current !== "object" || Array.isArray(current)) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "This tool run has no arguments to change.",
      });
    }
    const currentParams = current as Record<string, unknown>;
    if (!params.isSecretName) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Tool-run arguments cannot be edited from here.",
      });
    }
    const was: Record<string, unknown> = {};
    for (const key of Object.keys(taken.edits)) {
      if (!(key in currentParams) || typeof currentParams[key] !== "string") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `\`${key}\` is not a text argument of this run; only the text it was proposed with can be changed.`,
        });
      }
      if (params.isSecretName(key)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `\`${key}\` is a credential; it cannot be changed from the review.`,
        });
      }
      // The review shows this argument with its pod registration code masked
      // (plan a640c5bb B1): an edit of that text would drop the code.
      if (findPodRegistrationCode(currentParams[key])) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `\`${key}\` carries a pod registration code; it cannot be changed from the review.`,
        });
      }
      was[key] = currentParams[key];
    }
    // Only the changed keys on the chain: `before` is what was proposed.
    before.parameters = was;
    historyPatch.parameters = { ...taken.edits };
    merged = {
      ...merged,
      parameters: { ...currentParams, ...taken.edits },
    };
  }

  if (summary !== undefined) {
    before._summary = envelope._summary;
    historyPatch._summary = summary;
    merged._summary = summary;
  }
  if (reasoning !== undefined) {
    before.reasoning = envelope.reasoning;
    historyPatch.reasoning = reasoning;
    merged.reasoning = reasoning;
  }

  // Re-pin identity from the ORIGINAL envelope (mirrors the historic hub + tRPC
  // merges — undefined values serialize away, so this is byte-identical for the
  // flat envelopes that carry these at the row level instead).
  merged.targetType = envelope.targetType;
  merged.changeType = envelope.changeType;
  merged.requestId = envelope.requestId;

  // …and re-pin the protected provenance the same way. The patch cannot SET it
  // (rejected above), but an envelope patch that REPLACES `data` wholesale —
  // which is exactly what the Studio's "Save & Approve" sends — would drop a
  // nested `sourceFile` and orphan the staged bytes: no terminal door would
  // ever see a reference to discard. Restoring is the whole fix; there is
  // nothing a reviewer legitimately expresses by removing it.
  for (const key of [
    ...PROTECTED_ENVELOPE_FIELDS,
    ...PINNED_PLACEMENT_FIELDS,
  ]) {
    if (envelope[key] !== undefined) merged[key] = envelope[key];
    const priorInner = envelope.data;
    if (
      priorInner &&
      typeof priorInner === "object" &&
      !Array.isArray(priorInner) &&
      (priorInner as Record<string, unknown>)[key] !== undefined &&
      merged.data &&
      typeof merged.data === "object" &&
      !Array.isArray(merged.data)
    ) {
      (merged.data as Record<string, unknown>)[key] = (
        priorInner as Record<string, unknown>
      )[key];
    }
  }

  // A cell definition's fingerprint follows its content (decision Q9): the
  // gate stamped it when the proposal was filed, and a revision that changes
  // the source changes what the approval writes, so it is stamped again from
  // the merged payload, never taken from the patch. The approve executor then
  // refuses only a payload changed outside a door
  // (`services/cells/cell-content-fingerprint.ts`).
  if (isCellDefineEnvelope(merged)) {
    merged.data = withCellContentFingerprint(merged.data);
  }

  // `by` is the HUMAN the call acts for (every door passes the key owner), so an
  // agent's revision is indistinguishable from the human's own edit unless the
  // acting agent is recorded beside it — the agent scorecard reads this to count
  // only human corrections (B21). JSONB entry; absent on human revisions.
  const revision: ProposalRevision & { actingAgentUserId?: string } = {
    at: new Date().toISOString(),
    by: actorId ?? null,
    ...(params.actingAgentUserId
      ? { actingAgentUserId: params.actingAgentUserId }
      : {}),
    before,
    patch: historyPatch,
  };
  return { merged, revision };
}

export interface MergeProposalRevisionParams {
  proposalId: string;
  patch?: ProposalRevisionPatch;
  summary?: string;
  reasoning?: string;
  /** The actor filing the revision — recorded as `by` on the history entry. */
  actorId?: string | null;
  /**
   * AUTHOR RUNG (A). The AGENT principal filing this revision, when the caller
   * is an agent key — i.e. RFC 8693's `act`: the agent acting FOR the human in
   * `actorId`, with its own identity, never indistinguishable from them.
   *
   * Used ONLY to authorize an agent amending ITS OWN pending proposal
   * (`proposals.agentUserId === actingAgentUserId`). It is deliberately NOT
   * passed to `computeCanReviewApproval` — feeding an agent id into the
   * reviewer ladder is a self-approval hole, because `data.sourceId` holds the
   * AGENT on the dev-approval/stage-gate doors, which would make `isOwner` true
   * and hand the agent full reviewer authority over its own proposal under the
   * default `owner_and_admins` policy. Author authority and reviewer authority
   * are separate rungs and must stay separate.
   */
  actingAgentUserId?: string | null;
  /**
   * ATTRIBUTION ONLY: the agent to record on the revision entry when the door
   * must NOT grant the author rung (the Hub door, whose `actorId` is the key's
   * human owner). Never read by authorization. Defaults to `actingAgentUserId`.
   */
  attributionAgentUserId?: string | null;
  /**
   * The `revisionHistory.length` the reviser saw (e.g. an anchored comment's
   * `contentVersion`). Asserted UNDER the row lock: a revise against content
   * that has since been revised is refused with CONFLICT instead of silently
   * applying a comment to a version its author never saw. Undefined = no-op.
   */
  expectedRevision?: number;
  /**
   * Re-target this pending proposal's destination workspace — the TOP-LEVEL
   * `proposals.workspace_id` column, not `data.workspaceId`. Every visibility/
   * approval gate and the approve materializer key off this column, so a
   * `data`-only patch can never actually move a proposal between workspaces.
   * `undefined` = leave unchanged; `null` = make it pod-wide.
   */
  workspaceId?: string | null;
  /** Re-target this pending proposal's destination project (top-level
   * `proposals.project_id` column). `undefined` = leave unchanged. */
  projectId?: string | null;
  /**
   * The door's session-roster semantics for the reviewer ladder's session rung
   * (`rosterReadFor(ctx)` on the tRPC door). Absent = `false`: owner-only, the
   * agent-door answer — the MCP and Hub doors never widen, and a door that
   * says nothing can only ever be narrower, never wider.
   */
  roster?: boolean;
}

/**
 * Read a request that was never read, or is named for an agent, and hand it to
 * its person, as its page does (`settledRunRequest`).
 */
async function settleBeforeRevision(proposalId: string): Promise<void> {
  const [stored] = await db
    .select({
      id: proposals.id,
      data: proposals.data,
      workspaceId: proposals.workspaceId,
      targetType: proposals.targetType,
      targetId: proposals.targetId,
      proposalType: proposals.proposalType,
      subjectUserId: proposals.subjectUserId,
      createdBy: proposals.createdBy,
    })
    .from(proposals)
    .where(eq(proposals.id, proposalId))
    .limit(1);
  if (!stored) return;
  const { settledRunRequest } =
    await import("../../utils/proposal-visibility.js");
  await settledRunRequest({ ...stored, targetId: stored.targetId ?? "" });
}

/**
 * Merge a patch into a still-pending proposal — the shared revise door.
 *
 * Row-locks the proposal (`FOR UPDATE`), asserts it is still PENDING (a decided
 * or concurrently-flipped proposal throws CONFLICT — never a silent no-op that
 * would drop the reviser's edits while approve materializes the original), then
 * writes the merged envelope + appended `revisionHistory` atomically.
 *
 * Returns what the re-decision of an agent's own graph revision did (S4), so
 * a revise door can say it; `null` when nothing was re-decided (the row then
 * waits as revised).
 */
export async function mergeProposalRevision(
  params: MergeProposalRevisionParams
): Promise<GraphRedecision | null> {
  // ── Composite / plan revisions are RE-VALIDATED ─────────────────────────
  // A revision that replaces `operations` runs the SAME preflight a submit
  // runs (properties, reserved kinds, relation types, plan refs / cycles /
  // limits / ownership / evidence). Computed BEFORE the row lock — the
  // preflight reads through the shared pool, and holding the lock across it
  // would serialize every reader behind one revise — and REFUSED inside the
  // lock only after authority passes, so an unauthorized caller still reads
  // NOT_FOUND and learns nothing about the proposal's shape. `operations` is
  // replaced wholesale by a revision, so the verdict does not depend on the
  // stored base a concurrent revise might change.
  const revisionCheck = await validateRevisedOperations(params);
  const patch =
    revisionCheck && params.patch
      ? {
          ...params.patch,
          fields: {
            ...params.patch.fields,
            operations: revisionCheck.operations,
          },
        }
      : params.patch;

  // Same placement and reason as `validateRevisedOperations`: the payload
  // validators read through the shared pool, so they run BEFORE the row lock.
  const payloadCheck = await checkRevisedPayload(params);

  // Set inside the lock when the AGENT revised the operations it authored:
  // that revision is decided again once it has committed (S4).
  // (Asserted, not annotated: TS does not see the assignment in the closure.)
  let redecide = null as {
    actingAgentUserId: string;
    revisions: number;
  } | null;

  // A request never read, or named for an agent, is read and handed to its
  // person first, as its page does: outside the row lock, which this write
  // would wait for. A read that fails leaves it as it was (its person's).
  if (params.actorId) {
    await settleBeforeRevision(params.proposalId).catch((err) =>
      // The revision reads the row again under its lock, and judges an
      // unread one as its person's.
      logger.warn(
        { err, proposalId: params.proposalId },
        "a request's person could not be read before its revision"
      )
    );
  }

  await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        data: proposals.data,
        status: proposals.status,
        // Authority inputs — see the review-authority gate below.
        workspaceId: proposals.workspaceId,
        agentUserId: proposals.agentUserId,
        targetType: proposals.targetType,
        targetId: proposals.targetId,
        sessionId: proposals.sessionId,
        revisionHistory: proposals.revisionHistory,
        subjectUserId: proposals.subjectUserId,
        createdBy: proposals.createdBy,
        rejectionReason: proposals.rejectionReason,
        proposalType: proposals.proposalType,
      })
      .from(proposals)
      .where(eq(proposals.id, params.proposalId))
      .limit(1)
      .for("update");

    if (!existing) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Proposal not found" });
    }
    // A Library proposal is its person's alone (tRPC / Hub / MCP revise).
    if (params.actorId) {
      const { assertNotPersonalRequestOfAnother } =
        await import("../../utils/proposal-visibility.js");
      assertNotPersonalRequestOfAnother(existing, params.actorId);
    }

    // ── Review authority ────────────────────────────────────────────────────
    // A revise rewrites `summary` / `reasoning` — the exact text a human reads
    // when deciding to approve — so it requires the SAME authority as approve.
    // The gate lives HERE, in the one shared revise core, rather than at each
    // door: `proposals.revise` (tRPC) had it, while the MCP door
    // (`synap_revise_proposal` → `reviseProposal`) and the Hub door
    // (`hub-protocol/proposals.ts` `updateProposal`) both reached this core with
    // a RAW caller-supplied proposal id and no predicate at all — an agent could
    // rewrite the evidence under any pending proposal on the pod by id. One gate
    // in the core cannot drift out of the doors the way three copies can.
    //
    // Fail CLOSED: an absent `actorId` is not authorization. Every caller today
    // passes the authenticated user id.
    // NOT_FOUND (not FORBIDDEN) so an unauthorized caller cannot use this door
    // as an existence/status oracle for another user's proposals.
    // AUTHOR RUNG (A) — checked FIRST, and entirely separately from the
    // reviewer ladder. An agent may amend the proposal IT ITSELF authored: it is
    // still asking, not deciding, so amending its own pending request needs no
    // reviewer authority. This is the same author/owner-vs-reviewer split
    // `proposals.withdraw` already draws (routers/proposals.ts:1670 — a
    // proposer-only gate that explicitly refuses the reviewer ladder).
    //
    // Matched on the AGENT principal (`proposals.agentUserId`, already selected
    // in this transaction above), never on `data.sourceId` — which holds a
    // different principal per door and is not a reliable agent id.
    //
    // ⛔ The agent id is NOT forwarded into `computeCanReviewApproval` below.
    // Author authority lets an agent change WHAT IT IS ASKING FOR; it never
    // lets the agent decide the request. A human still approves.
    //
    // The acting agent is the AMBIENT one first (`runWithActingAgent`, entered
    // server-side at every key-auth door), then the door's own value: a door
    // that forgets to forward it cannot turn an agent into its human.
    const actingAgentUserId =
      getActingAgentUserId() ?? params.actingAgentUserId ?? null;
    const isAuthor =
      !!actingAgentUserId && existing.agentUserId === actingAgentUserId;

    // AN AGENT REVISES ONLY ITS OWN REQUEST (audit F1, 2026-10-28). Revising
    // someone else's pending proposal (another agent's, the IS's, a person's)
    // rewrites what a person is about to approve: that is a review act, and an
    // agent never reviews. The reviewer ladder below cannot judge it, because
    // an agent key is remapped to its HUMAN owner (`actorId`), who may always
    // review; and the key half (`assertMayReviseProposal`) passes for a
    // default agent grant (`*`). So an acting agent that is not the author is
    // refused here, before either. NOT_FOUND, like the ladder: no oracle.
    if (actingAgentUserId && !isAuthor) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Proposal not found" });
    }

    const { computeCanReviewApproval, assertMayReviseProposal } =
      await import("../../routers/proposals/review-authority.js");
    const { allowed: canReview } =
      !isAuthor && params.actorId
        ? await computeCanReviewApproval({
            // Reviewer-revise bar, unchanged. The AUTHOR path never reaches
            // here (`!isAuthor` guards it), so this cannot gate an agent
            // amending its own proposal.
            purpose: "reject" as const,
            proposal: {
              workspaceId: existing.workspaceId,
              data: existing.data,
              agentUserId: existing.agentUserId,
              targetType: existing.targetType,
              targetId: existing.targetId,
              sessionId: existing.sessionId,
              // The install rung reads it (finding 15f4851e): without it the
              // revise bar of an install was the owner rung's.
              proposalType: existing.proposalType,
              // Whose it is: its own person revises it.
              subjectUserId: existing.subjectUserId,
              createdBy: existing.createdBy,
            },
            roster: params.roster ?? false,
            userId: params.actorId,
          })
        : { allowed: false };
    if (!isAuthor && !canReview) {
      // NOT_FOUND (not FORBIDDEN) so an unauthorized caller cannot use this door
      // as an existence/status oracle for another user's proposals — the
      // pre-existing semantics of this gate, preserved deliberately.
      throw new TRPCError({ code: "NOT_FOUND", message: "Proposal not found" });
    }
    // The KEY half: a key revising a proposal its agent did not author needs
    // the approve right. After the ladder, so a refusal is no existence oracle.
    assertMayReviseProposal(existing);
    // A key limited to spaces may reword a proposal, never change what its
    // approval runs: a payload patch or a re-target passes no gate, so its
    // own proposal (filed in-grant) could be pointed outside the grant before
    // the person approves it (issue 314a6554). Every other key: unchanged.
    // One exception: the WORDS of a message (its body and subject). Who it
    // goes to, through which account, is pinned (`PROTECTED_FIELDS_BY_TYPE`,
    // and the executor sends to the row's target), so rewording a draft
    // cannot point it outside the grant (CRM Messages contract b4f8c2cd, D:
    // the person edits the proposed draft in the message box, then sends).
    const rewordsMessageOnly =
      existing.proposalType === "messaging.external.send" &&
      !!patch &&
      Object.keys(patch.fields).every((k) => MESSAGE_WORD_FIELDS.includes(k)) &&
      params.workspaceId === undefined &&
      params.projectId === undefined;
    // And the author agent may RENAME what it asked for (60dae4c8: the title
    // lint flags a defect after filing): a title already in the payload, and
    // nothing else. A name changes no target, space or act.
    const renamesOwnOnly =
      isAuthor &&
      !!patch &&
      Object.keys(patch.fields).length === 1 &&
      typeof patch.fields.title === "string" &&
      typeof patchedLevel(existing.data, patch).title === "string" &&
      params.workspaceId === undefined &&
      params.projectId === undefined;
    if (
      isFencedGrant(getRequestGrant()) &&
      !rewordsMessageOnly &&
      !renamesOwnOnly &&
      ((patch && Object.keys(patch.fields).length > 0) ||
        params.workspaceId !== undefined ||
        params.projectId !== undefined)
    ) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "A key limited to spaces can change a proposal's summary or reasoning, not what it does or where. Withdraw it and file the change again.",
      });
    }

    // A proposal whose approval FAILED is still open work: repairing it is
    // what its failure card asks for, so a revision REOPENS it as pending
    // (decision fa6c8833, 2026-10-29). It used to be refused as "reviewed
    // elsewhere", which left only withdraw-and-file-again: two sessions did
    // exactly that for the same 5 preferences, and a person reviewed both.
    const reopening = existing.status === ProposalStatus.APPROVAL_FAILED;
    if (existing.status !== ProposalStatus.PENDING && !reopening) {
      throw new TRPCError({
        code: "CONFLICT",
        message: revisionRefusedMessage(existing.status),
      });
    }
    if (reopening) assertReopenable(existing.data);

    // What shares something is approved as it was filed, whoever asks. Here,
    // after authority and the status check, so a refusal is no oracle; the
    // whole payload sent back unchanged ("Save & Approve") changes nothing.
    if (isSharingRequest(existing) && revisesAnything(params, existing.data)) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: SHARING_REQUEST_PINNED,
      });
    }

    // Stale-content guard, inside the lock (after authority, so an unauthorized
    // caller still reads NOT_FOUND and learns nothing from the version).
    assertReviewedRevision(params.expectedRevision, existing.revisionHistory);

    if (revisionCheck && revisionCheck.problems.length > 0) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          `Revision refused — the revised operations cannot apply, so nothing was changed (the proposal stays pending as it was):\n` +
          revisionCheck.problems.map((p) => `• ${p}`).join("\n") +
          `\nSend the FULL corrected operations again.`,
      });
    }

    const { merged, revision } = computeRevisedEnvelope({
      proposalType: existing.proposalType,
      envelope: withoutReceipt(
        reopening
          ? withoutFailureRecord(existing.data)
          : ((existing.data ?? {}) as Record<string, unknown>)
      ),
      patch,
      summary: params.summary,
      reasoning: params.reasoning,
      actorId: params.actorId,
      actingAgentUserId:
        params.attributionAgentUserId ?? actingAgentUserId ?? null,
      isSecretName: (await import("../capabilities/capability-catalog.js"))
        .isSecretParamName,
    });
    if (existing.targetType === "track" && patch) {
      const { keepGoalRequest } = await import("../tracks/goal-home-input.js");
      keepGoalRequest(existing.data, merged as Record<string, unknown>);
    }
    if (existing.targetType === "project" && patch) {
      const { keepHiddenParent } =
        await import("../projects/project-parent.js");
      await keepHiddenParent({
        before: existing.data,
        after: merged as Record<string, unknown>,
        actorId: params.actorId,
        reader: tx,
      });
    }
    // The stamp `computeRevisedEnvelope` derived knows no row; stamped again
    // here against the row this approval writes, at the scope it now targets
    // (a revision may re-target it, or rename the cell it writes), read in
    // this transaction. Same door as the gate (`stampCellDefinePayload`).
    if (isCellDefineEnvelope(merged)) {
      const { stampCellDefinePayload } =
        await import("../cells/define-cell.js");
      merged.data = await stampCellDefinePayload(
        merged.data,
        params.workspaceId !== undefined
          ? params.workspaceId
          : (existing.workspaceId ?? null),
        tx
      );
    }

    // WHOSE A REVISED REQUEST IS is read again from what it now says, in
    // this transaction, by the filing door's own function: a revision that
    // moves a run to another account, or a request to another person's
    // records or into a space, moves the request with it
    // (`request-account.ts`). A read that fails refuses the revision.
    {
      const revised = merged as Record<string, unknown>;
      const revisedWorkspaceId =
        params.workspaceId !== undefined
          ? params.workspaceId
          : (existing.workspaceId ?? null);
      // Its person, or who filed it when no other is recorded.
      const named = existing.subjectUserId ?? existing.createdBy;
      const read =
        named && (isRunRequest(existing) || mayTouchOwnRecords(existing))
          ? await (
              await import("./request-account.js")
            ).personWhoseAccountRequestUses(
              {
                workspaceId: revisedWorkspaceId,
                targetType: existing.targetType,
                proposalType: existing.proposalType,
                targetId: existing.targetId ?? "",
                data: revised,
                asUserId: named,
              },
              tx
            )
          : undefined;
      if (read === undefined) delete revised[ACTS_WITH_ACCOUNT_OF_KEY];
      else revised[ACTS_WITH_ACCOUNT_OF_KEY] = read;
    }

    // A revision that changes the PAYLOAD was checked before the lock by
    // the one check its filing ran (`checkRevisedPayload`); refused here,
    // after authority and the PENDING check, so a refusal is never an
    // existence oracle. Judged against the row as read then: a payload that
    // moved in between is refused rather than stored unchecked.
    if (payloadCheck) {
      if (JSON.stringify(existing.data ?? {}) !== payloadCheck.base) {
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "This proposal changed while your revision was being checked — read it again and send the revision again.",
        });
      }
      if (payloadCheck.problem) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: payloadCheck.problem,
        });
      }
    }

    // postgres.js 3.4.8 sql.json() is broken on the pod image — always
    // JSON.stringify + ::jsonb. In Drizzle .set() use drizzleSql, not raw sql.
    // The lock already holds PENDING; the WHERE re-guard is belt-and-suspenders.
    const revisionHistory = drizzleSql`COALESCE(${proposals.revisionHistory}, '[]'::jsonb) || ${JSON.stringify([reopening ? { ...revision, reopened: { from: existing.status, failure: failureSummaryOf(existing.data), rejectionReason: existing.rejectionReason ?? null } } : revision])}::jsonb`;
    const unchanged = and(
      eq(proposals.id, params.proposalId),
      eq(proposals.status, existing.status)
    );
    if (reopening) {
      // THE DEDUP INDEX. A pending agent row is unique on its `dedup_hash`
      // (`proposals_agent_dedup_uq`, global across agents), and a failed row is
      // outside that partial index.
      // Hashed as its filing hashes it (`storedRequestTwinHash`), from the
      // revised data: a personal request is the same only between the same
      // two people, read from the account its revision uses.
      const dedupHash = existing.agentUserId
        ? storedRequestTwinHash({
            workspaceId:
              params.workspaceId !== undefined
                ? params.workspaceId
                : existing.workspaceId,
            proposalType: existing.proposalType,
            targetType: existing.targetType,
            targetId: existing.targetId,
            subjectUserId: existing.subjectUserId,
            agentUserId: existing.agentUserId,
            data: merged as Record<string, unknown>,
          })
        : null;
      if (dedupHash) {
        const [twin] = await tx
          .select({
            id: proposals.id,
            personal: drizzleSql<boolean>`${personalRequestSql()}`,
          })
          .from(proposals)
          .where(
            and(
              eq(proposals.status, ProposalStatus.PENDING),
              eq(proposals.dedupHash, dedupHash),
              ne(proposals.id, params.proposalId)
            )
          )
          .limit(1);
        // A personal twin is not named.
        if (twin) throw sameRequestWaiting(twin.personal ? null : twin.id);
      }
      // Reopened: the failure is history (kept on the revision entry above),
      // and the row waits for a review again: approval_failed → pending,
      // through the status door.
      // The peek above and this write race a concurrent identical filing: the
      // index answers it with the same refusal, never a raw unique violation.
      await transitionProposal(tx, {
        to: ProposalStatus.PENDING,
        from: [ProposalStatus.APPROVAL_FAILED],
        set: {
          data: merged as typeof proposals.$inferInsert.data,
          revisionHistory,
          updatedAt: new Date(),
          rejectionReason: null,
          reviewedBy: null,
          reviewedAt: null,
          ...(dedupHash ? { dedupHash } : {}),
          ...(params.workspaceId !== undefined
            ? { workspaceId: params.workspaceId }
            : {}),
          ...(params.projectId !== undefined
            ? { projectId: params.projectId }
            : {}),
        },
        where: unchanged,
      }).catch((err: unknown) => {
        throw isUniqueViolation(err) ? sameRequestWaiting(null) : err;
      });
    } else {
      await tx
        .update(proposals)
        .set({
          data: merged as typeof proposals.$inferInsert.data,
          revisionHistory,
          updatedAt: new Date(),
          ...(params.workspaceId !== undefined
            ? { workspaceId: params.workspaceId }
            : {}),
          ...(params.projectId !== undefined
            ? { projectId: params.projectId }
            : {}),
        })
        .where(unchanged);
    }

    if (isAuthor && actingAgentUserId && revisionCheck) {
      redecide = {
        actingAgentUserId,
        revisions:
          (Array.isArray(existing.revisionHistory)
            ? existing.revisionHistory.length
            : 0) + 1,
      };
    }
  });

  // AFTER the commit, never inside the lock: the re-decision reads through
  // the shared pool, and it never throws (a failure leaves it pending).
  if (!redecide) return null;
  const { redecideOwnGraphRevision } =
    await import("./redecide-graph-revision.js");
  return redecideOwnGraphRevision({
    proposalId: params.proposalId,
    ...redecide,
  });
}

/** The reopen's refusal when the same request already waits as another row. */
function sameRequestWaiting(twinId: string | null): TRPCError {
  return new TRPCError({
    code: "CONFLICT",
    message: `The same request is already waiting for review${twinId ? ` as proposal ${twinId}` : ""}, so this one was left as it is. Revise that one instead, and withdraw this one (synap_reject_proposal, if it is yours).`,
  });
}

/** Why a revision is refused, by the status the row is actually in. */
function revisionRefusedMessage(status: string): string {
  switch (status) {
    case ProposalStatus.APPROVED:
    case ProposalStatus.AUTO_APPROVED:
      return "This proposal was already approved, so it can no longer be revised. To change what it did, file a new change.";
    case ProposalStatus.REJECTED:
      return "This proposal was rejected, so it can no longer be revised. File it again if it is still needed.";
    case ProposalStatus.WITHDRAWN:
      return "This proposal was withdrawn, so it can no longer be revised. File it again if it is still needed.";
    case ProposalStatus.REVERTED:
      return "This proposal was applied and then undone, so it can no longer be revised. File it again if it is still needed.";
    default:
      return `This proposal is ${status}, so it can no longer be revised. Reload to see its current state.`;
  }
}

/**
 * A failed CONNECTED PLAN is all-or-none: every step that applied was undone,
 * so reopening it is safe — unless a step could NOT be undone. Then part of it
 * is live and approving it again would apply that part twice.
 */
export function assertReopenable(data: unknown): void {
  const planFailure = (data as { planFailure?: unknown } | null)
    ?.planFailure as
    { compensation?: { notCompensated?: unknown[] } } | undefined;
  if ((planFailure?.compensation?.notCompensated?.length ?? 0) > 0) {
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "Part of this plan was applied and could not be undone, so it cannot be reopened. Withdraw it and file what is still missing as a new plan.",
    });
  }
}

/**
 * The envelope without the last attempt's receipt: it names the OLD version's
 * operations by index. What landed (`byOp`) stays: the next approval reads it.
 */
function withoutReceipt(
  data: Record<string, unknown>
): Record<string, unknown> {
  const materialized = data.materialized;
  if (
    !materialized ||
    typeof materialized !== "object" ||
    !("receipt" in materialized)
  ) {
    return data;
  }
  const { receipt: _receipt, ...record } = materialized;
  const { materialized: _materialized, ...rest } = data;
  return Object.keys(record).length > 0
    ? { ...rest, materialized: record }
    : rest;
}

/**
 * The envelope without the last attempt's failure record, nor the person's
 * approval kept for a run without them (`auto-apply-failed.ts`): a new
 * version needs a new approval.
 */
function withoutFailureRecord(data: unknown): Record<string, unknown> {
  const {
    failure: _failure,
    planFailure: _planFailure,
    autoApply: _autoApply,
    ...rest
  } = (data ?? {}) as Record<string, unknown>;
  return rest;
}

/** The failure class a reopened row carried, for its revision entry. */
function failureSummaryOf(data: unknown): string | null {
  const failure = (data as { failure?: { errorClass?: unknown } } | null)
    ?.failure;
  return typeof failure?.errorClass === "string" ? failure.errorClass : null;
}

/**
 * A revised PAYLOAD is judged by the ONE check its filing ran
 * (`proposalCannotApply`, `can-apply.ts`, keyed like the approve executors):
 * what that kind's approval would refuse is refused at revise time
 * (BAD_REQUEST, nothing changed) on all three revise doors, instead of
 * landing as an approval failure. Revise itself stays generic: no
 * target-specific tool or field list, only this hook. Composite `operations`
 * have their own pre-lock preflight (`validateRevisedOperations`).
 */
async function checkRevisedPayload(
  params: MergeProposalRevisionParams
): Promise<{ base: string; problem: string | null } | null> {
  if (!params.patch) return null;
  const [row] = await db
    .select({
      data: proposals.data,
      targetType: proposals.targetType,
      targetId: proposals.targetId,
      proposalType: proposals.proposalType,
      workspaceId: proposals.workspaceId,
      subjectUserId: proposals.subjectUserId,
      agentUserId: proposals.agentUserId,
      sessionId: proposals.sessionId,
    })
    .from(proposals)
    .where(eq(proposals.id, params.proposalId))
    .limit(1);
  // Absent row: the locked read answers NOT_FOUND.
  if (!row) return null;
  const before = (row.data ?? {}) as Record<string, unknown>;
  // The kind as the request envelope names it (what the approve executors
  // replay), else as the row's columns do (a flat payload: capability.run).
  const targetType =
    typeof before.targetType === "string" ? before.targetType : row.targetType;
  const proposalType =
    typeof before.changeType === "string"
      ? before.changeType
      : row.proposalType;
  const { proposalCannotApply, isCheckedProposalKind } =
    await import("./can-apply.js");
  if (!isCheckedProposalKind(targetType, proposalType)) return null;
  let merged: Record<string, unknown>;
  try {
    ({ merged } = computeRevisedEnvelope({
      envelope: before,
      patch: params.patch,
      summary: params.summary,
      reasoning: params.reasoning,
      actorId: params.actorId,
    }));
  } catch {
    // A malformed patch: the locked path throws the same error, after authority.
    return null;
  }
  const payloadOf = (envelope: Record<string, unknown>) =>
    (isNestedEnvelope(envelope) ? envelope.data : envelope) as Record<
      string,
      unknown
    >;
  const payload = payloadOf(merged);
  const base = JSON.stringify(before);
  // A revision that leaves the payload as it was (summary / reasoning only)
  // is not judged: it must stay possible on a proposal filed before a rule.
  if (JSON.stringify(payloadOf(before)) === JSON.stringify(payload)) {
    return null;
  }
  const refusal = await proposalCannotApply({
    targetType,
    targetId: row.targetId,
    proposalType,
    data: merged,
    userId: row.subjectUserId ?? params.actorId ?? "",
    workspaceId: row.workspaceId ?? null,
    agentUserId: row.agentUserId ?? null,
    sessionId: row.sessionId ?? null,
  });
  return {
    base,
    problem: refusal
      ? `Revision refused — the revised ${targetType} cannot apply, so nothing was changed (the proposal stays pending as it was): ` +
        refusal.message
      : null,
  };
}

/**
 * The re-validation half of a revision that replaces `operations`. Null when
 * the patch does not touch `operations` (nothing to validate).
 *
 * The owner the plan's floors are judged for is the proposal's SUBJECT user —
 * the principal the proposal was filed for, whose sessions and entities the
 * steps name — never the reviser, so an admin revising someone's plan cannot
 * point it at the admin's own sessions.
 */
async function validateRevisedOperations(
  params: MergeProposalRevisionParams
): Promise<{ problems: string[]; operations: unknown } | null> {
  const revised = params.patch?.fields?.operations;
  if (revised === undefined) return null;
  const [row] = await db
    .select({
      workspaceId: proposals.workspaceId,
      subjectUserId: proposals.subjectUserId,
      createdBy: proposals.createdBy,
      agentUserId: proposals.agentUserId,
      data: proposals.data,
    })
    .from(proposals)
    .where(eq(proposals.id, params.proposalId))
    .limit(1);
  // Absent row: the locked read below answers NOT_FOUND.
  if (!row) return null;
  // Only a composite proposal carries `operations` as its payload.
  if (!isCompositeProposalData(row.data as never)) return null;
  const candidate = { operations: revised };
  if (!isCompositeProposalData(candidate as never)) {
    return {
      problems: [
        `\`operations\` must be a non-empty array of recognized composite operations (${COMPOSITE_OPERATION_KINDS.join(", ")})`,
      ],
      operations: revised,
    };
  }
  const { validateCompositeOperations } =
    await import("../capture-agent/submit-capture-graph.js");
  const { draftingAgentOf } =
    await import("./materialize-approved-document.js");
  return validateCompositeOperations(db, {
    operations: (candidate as { operations: never }).operations,
    userId: row.subjectUserId ?? row.createdBy ?? params.actorId ?? "",
    workspaceId:
      params.workspaceId !== undefined ? params.workspaceId : row.workspaceId,
    agentUserId: draftingAgentOf(row.agentUserId, row.subjectUserId),
  });
}

/**
 * Revise the human-readable `summary` / `reasoning` of a still-pending
 * proposal — the MCP `synap_revise_proposal` door. Thin wrapper over the shared
 * `mergeProposalRevision` core (which row-locks, asserts PENDING → CONFLICT, and
 * appends the `revisionHistory` entry). No-op fields are ignored by the caller
 * (which requires at least one).
 */
export async function reviseProposal(params: {
  proposalId: string;
  summary?: string;
  reasoning?: string;
  /**
   * Amend WHAT WILL BE CREATED, not just the narrative a human reads. Without
   * it an agent could rewrite its summary while the payload it described stayed
   * unchanged — narrative and payload silently diverging is worse than no
   * amendment at all, because the human reads the narrative.
   */
  patch?: ProposalRevisionPatch;
  /** The actor filing the revision — recorded as `by` on the history entry. */
  actorId?: string | null;
  /** The acting AGENT principal, enabling the author rung (see the core). */
  actingAgentUserId?: string | null;
}): Promise<GraphRedecision | null> {
  return mergeProposalRevision({
    proposalId: params.proposalId,
    summary: params.summary,
    reasoning: params.reasoning,
    patch: params.patch,
    actorId: params.actorId,
    actingAgentUserId: params.actingAgentUserId,
  });
}
