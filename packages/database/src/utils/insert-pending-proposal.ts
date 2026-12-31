import { createHash, randomUUID } from "crypto";
import {
  and,
  desc,
  eq,
  inArray,
  isNull,
  ne,
  or,
  sql as drizzleSql,
  type SQL,
} from "drizzle-orm";
import { db } from "../client-pg.js";
import { proposals, ProposalStatus } from "../schema/proposals.js";
import { notifications } from "../schema/notifications.js";
import { messages, MessageAuthorType } from "../schema/messages.js";
import { focusSessions } from "../schema/focus-sessions.js";
// The ONE project ladder. The hand-rolled duplicate that used to live in this
// file (explicit → session → channel, no rung 3.5) is gone; `deriveProposalProjectId`
// below is now a thin adapter over this. The `UUID_SHAPE` guard that used to live
// here moved WITH it, so no caller loses the 22P02 protection.
import { resolveProjectPlacement } from "../services/project-resolution-service.js";
import { stableStringify } from "./stable-stringify.js";
import {
  isRequestShapedProposalData,
  type StoredProposalData,
} from "@synap-core/types/proposals";
import { PROPOSAL_KEPT_KEY } from "@synap-core/types/proposals/ended";
import {
  ACTS_WITH_ACCOUNT_OF_KEY,
  RUN_REQUEST_TYPE,
  isAnothersPersonalRequest,
  isRunRequest,
  mayTouchOwnRecords,
  personalRequestDataSql,
  personalRequestOwner,
  type PersonalRequestRow,
} from "./personal-proposal-targets.js";
import { isUniqueViolation } from "./pg-errors.js";
import {
  hasProposalFactDoor,
  oweProposalCreated,
} from "./proposal-fact-door.js";
import {
  bindProposalSession,
  SESSION_BIND_PENDING_KEY,
  SESSION_BOUND_BY_MARKER_KEY,
  SESSION_SOURCE_MARKER_KEY,
} from "./proposal-session-binder.js";
import {
  endedByNoPersonSet,
  NOT_PARTLY_APPLIED,
  transitionProposal,
} from "./proposal-transition.js";
import {
  callingKeyAttribution,
  getOpenSupersedes,
  isDerivedSession,
  recordFiledProposal,
  type SessionSource,
} from "./request-write-context.js";
import { isUuid } from "@synap-core/types/property-render";

/**
 * The session source a stored proposal row persisted — read by every door that
 * re-runs the project ladder at APPROVAL (the request scope is gone by then).
 * `"derived"` only when `insertPendingProposal` stamped it; otherwise undefined,
 * which the ladder reads as explicit.
 */
export function storedSessionSource(data: unknown): "derived" | undefined {
  return (data as Record<string, unknown> | null | undefined)?.[
    SESSION_SOURCE_MARKER_KEY
  ] === "derived"
    ? "derived"
    : undefined;
}

/** The `proposals.data` key saying the write files into no project unless named. */
const PROJECT_PLACEMENT_MARKER_KEY = "projectPlacement";

/**
 * The `data` marker a proposal carries when it files into a project ONLY when
 * its caller named one (`ResolveProjectPlacementInput.explicitOnly`): an
 * import graph. Spread it into the proposal's data; every door that resolves
 * the proposal's project (the insert, the approval, the materializer) reads
 * it back with `proposalProjectExplicitOnly`.
 */
export const PROJECT_PLACEMENT_EXPLICIT_ONLY = {
  [PROJECT_PLACEMENT_MARKER_KEY]: "explicit",
} as const;

/** True when the proposal's data says it files into no project unless named. */
export function proposalProjectExplicitOnly(data: unknown): boolean {
  return (
    (data as Record<string, unknown> | null | undefined)?.[
      PROJECT_PLACEMENT_MARKER_KEY
    ] === "explicit"
  );
}

/**
 * The canonical PENDING-proposal row INSERT.
 *
 * This is the ONE place the `proposals` row shape for a pending proposal is
 * written — status, TTL/expiry default, and the conditional provenance spreads
 * (agentUserId / thread / commandRun / sourceMessage / correlation /
 * requestedEvent / session / project). Both writers call it:
 *   - `createPendingProposal` (in @synap/api's permission-check) — the
 *     `checkPermissionOrPropose` chat-AI path.
 *   - `proposeAutomationWrite` (in @synap/jobs's automation-governance) — the
 *     automation write path.
 *
 * Lives in @synap/database (not @synap/api) because @synap/api depends on
 * @synap/jobs (api → jobs), so a shared helper in api would be a circular
 * import for the jobs writer. Pushed down here — next to `openRunSession` —
 * both layers import it, and the hand-mirrored INSERT that used to live in
 * automation-governance.ts (with its documented drift risk) is deleted.
 *
 * This function OWNS the INSERT and the `proposal.created` it owes. Each caller keeps its own post-insert
 * side effects (createPendingProposal → notifyProposalCreated; proposeAutomation
 * Write → its automation-specific broadcast) because those
 * differ between the two paths and are not part of the persisted-row fork.
 */

/** Drizzle transaction handle — same insert surface as `db`. */
type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface InsertPendingProposalInput {
  workspaceId: string | null;
  targetType: string;
  targetId: string;
  proposalType: string;
  /** Payload — the caller builds the full stored `data` object. */
  data: Record<string, unknown>;
  /** Author of the row. Callers resolve their own fallback before calling. */
  createdBy: string | null;
  /**
   * Who `proposal.created` is by, when not the row's subject (an automation
   * write is by its agent). Not a column.
   */
  factUserId?: string | null;
  /** The HUMAN userId that filed this proposal (NULL for agent-authored rows). */
  proposedByUserId?: string | null;
  /**
   * The HUMAN this proposal is FOR — the operator/owner whose review it awaits.
   * THE OWNER FLOOR (0248). Distinct from `createdBy` (overloaded: userId OR
   * agentUserId), from `proposedByUserId` (the human PROPOSER, human-member path
   * only) and from `agentUserId` (the agent actor).
   *
   * Callers MUST pass the human they already hold, never an agent id and never a
   * guess: a wrong owner is worse than a NULL one, because the floor this column
   * is being built for would then admit the wrong person. A door that genuinely
   * cannot determine a human leaves it NULL.
   */
  subjectUserId?: string | null;
  /**
   * The person whose account approving this request runs with, as the filing
   * door read it from the credential the run will use. Makes the request
   * theirs alone (`personal-proposal-targets.ts`). Stored as
   * `data.actsWithAccountOf`; a value the caller put in `data` is dropped.
   * `null`: read, and the run uses nobody's account. Absent: not read (a
   * run left unread is judged later, `settle-personal-requests.ts`).
   */
  actsWithAccountOf?: string | null;
  agentUserId?: string | null;
  threadId?: string | null;
  commandRunId?: string | null;
  sourceMessageId?: string | null;
  /**
   * Groups every row produced by ONE originating intent (the request chain).
   * Optional for the CALLER — when omitted or null, this door MINTS one, so
   * every proposal carries a correlation id regardless of which of the ~10
   * writers filed it. Before that default only the two doors that mint their
   * own (`createProposal` in permission-check, `createEventBackedProposal`)
   * ever set it, and the direct-insert writers left it NULL — which made
   * "which writes belong to one intent" unanswerable for most rows.
   *
   * ⚠️ SCOPE OF THE FLOOR — do NOT read it as "every proposal row, ever".
   * This door writes `status: PENDING` unconditionally (see the insert below),
   * so the floor covers PENDING rows ONLY. The AUTO_APPROVED path is a
   * SEPARATE insert (`permission-check.ts`, the `_autoApprove` branch) which
   * still sets `correlationId` conditionally. A consumer that treats a
   * non-null `correlationId` as universal — or, worse, treats a NULL one as a
   * meaningful signal — will be wrong for the auto-approved population, which
   * is the majority of capture and governed-execute traffic.
   *
   * NOT part of the dedup hash: `computeProposalDedupHash` reads only
   * { workspaceId, proposalType, targetType, targetId?, data }, and `data`
   * has `correlationId` stripped by VOLATILE_DEDUP_KEYS — so a freshly minted
   * per-attempt id can never make two identical proposals hash differently.
   */
  correlationId?: string | null;
  requestedEventId?: string | null;
  sessionId?: string | null;
  /** Not a column — see `SessionSource`. A derived one is persisted in `data`. */
  sessionSource?: SessionSource;
  projectId?: string | null;
  /**
   * Rung 3.5 of the project ladder — the acting agent's DECLARED sticky project
   * focus (`agentMetadata.focusProjectId`), read by the CALLER. Forwarded to
   * `deriveProposalProjectId`; NOT a column. Omit it and the ladder simply falls
   * through, exactly as before.
   */
  focusProjectId?: string | null;
  /** Workflow attribution: the automation step run + flow node that
   *  produced this proposal. Both optional — non-automation proposals omit them. */
  stepRunId?: string | null;
  nodeId?: string | null;
  /** Optional explicit expiry. Omitted (or NULL) by default — proposals no
   *  longer auto-expire (see the C2 note at the INSERT below). */
  expiresAt?: Date | null;
  /**
   * Structured GOVERNANCE reason — the `PROPOSE_REASON` KEY the pure engine
   * stamped when it routed this write to review (e.g. "UNTRUSTED_ORIGIN").
   * Persisted to the `governance_reason` column so the review UI can branch on
   * WHY a write needs a human. Omitted/NULL for human-authored rows and the
   * plain default-propose case.
   */
  governanceReason?: string | null;
  /**
   * APP ATTRIBUTION (App Connect v1) — the `public_id` (`app_<uuid>`) of the
   * APPLICATION whose key filed this proposal, or null for a bare/human write.
   * Read by the caller off the request's grant (`getRequestGrant()?.clientId`).
   * Attribution only; it never affects governance.
   */
  appId?: string | null;
}

export interface InsertPendingProposalResult {
  /** The pending `proposals` row — freshly inserted, OR the pre-existing
   *  identical one when `deduped` is true. */
  proposal: typeof proposals.$inferSelect;
  /**
   * True when an identical PENDING proposal already existed and was returned
   * instead of inserting a duplicate. Only ever true for agent/automation-
   * authored proposals (see the guard in `insertPendingProposal`); human-authored
   * proposals are never deduped. Lets the caller skip the "created" notification
   * and tell the agent it already proposed this.
   */
  deduped: boolean;
  /**
   * Older PENDING versions this proposal REPLACED (see
   * {@link supersedesEarlierVersions}) — now `withdrawn` (with `reviewedAt`),
   * their notifications actioned. Each carries what the caller needs to run a
   * withdrawal's remaining side effects after its commit (the live queue
   * event, the staged source blob). Empty for a dedup hit and for every
   * proposal the rule skips. Optional on the TYPE only so hand-built results
   * (test doubles of this door) need not spell it; this function always sets it.
   */
  superseded?: SupersededVersion[];
}

/** One older version a new proposal replaced. */
export interface SupersededVersion {
  id: string;
  workspaceId: string | null;
  /** Its stored `data`, read for a staged source blob to discard. */
  data: unknown;
}

/** `proposals.data` key on a superseded row: the id of the version that replaced it. */
export const SUPERSEDED_BY_KEY = "supersededBy" as const;
/**
 * Does a new pending proposal REPLACE the agent's earlier pending versions of
 * itself? (founder, 2026-10-26: "supersede = same agent +
 * same session + same target, updates/patches only".)
 *
 * Only an AGENT's write in a SESSION (a person's proposal is never withdrawn
 * under them), and only a whole-target `update` (`update`, or a dotted
 * `<kind>.update`): a create is a new thing, not a version; a section or
 * narrative patch writes PART of a document, so two of them are two changes,
 * not a revision. A document `release` is whole-target too: a document has
 * ONE next release, so the agent's newer ask (another version, another
 * label) is its revision of the older one (versions plan b24e4f1a). The match itself — same agent, same session, same target,
 * same proposal type — is the WHERE in {@link supersedeEarlierVersions}, and
 * only a newer version that COVERS the older one replaces it
 * ({@link coversEarlierVersion}).
 */
function supersedesEarlierVersions(input: {
  agentUserId?: string | null;
  sessionId?: string | null;
  proposalType: string;
}): boolean {
  if (!input.agentUserId || !input.sessionId) return false;
  const action = input.proposalType.slice(
    input.proposalType.lastIndexOf(".") + 1
  );
  return action === "update" || action === "release";
}

/**
 * The fields a proposal payload CHANGES: its record's keys (the request
 * envelope's `data.data`, else the payload itself), minus the envelope and
 * plumbing keys the dedup hash ignores, with a plain-object value (an entity
 * update's `properties`) expanded one level — `properties.status` and
 * `properties.amount` are two changes, not one. Arrays and scalars are one
 * field each. Pure.
 */
export function changedFields(data: Record<string, unknown>): Set<string> {
  const record =
    isRequestShapedProposalData(data as unknown as StoredProposalData) &&
    data.data !== null &&
    typeof data.data === "object" &&
    !Array.isArray(data.data)
      ? (data.data as Record<string, unknown>)
      : data;
  const fields = new Set<string>();
  for (const [key, value] of Object.entries(record)) {
    if (VOLATILE_DEDUP_KEYS.has(key) || SUPERSEDE_META_KEYS.has(key)) continue;
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      const inner = Object.keys(value as Record<string, unknown>);
      if (inner.length === 0) fields.add(key);
      for (const k of inner) fields.add(`${key}.${k}`);
    } else {
      fields.add(key);
    }
  }
  return fields;
}

/** Stamps on a stored payload that are not part of the change. */
const SUPERSEDE_META_KEYS = new Set<string>([
  SUPERSEDED_BY_KEY,
  "withdrawReason",
  "sessionSource",
  SESSION_BOUND_BY_MARKER_KEY,
  SESSION_BIND_PENDING_KEY,
]);

/**
 * Does the NEWER pending version carry every change the older one proposed?
 * Only then is the older one "replaced": an update is a PARTIAL patch (the
 * entity executor merges `properties`), and the same type also carries moves
 * (`toWorkspaceId`), so `{status:'won'}` then `{amount:5000}` are two changes —
 * withdrawing the first would drop the status move with nobody left to
 * approve it. Pure.
 */
function coversEarlierVersion(
  newer: Record<string, unknown>,
  older: Record<string, unknown>
): boolean {
  const covered = changedFields(newer);
  for (const field of changedFields(older)) {
    if (!covered.has(field)) return false;
  }
  return true;
}

/**
 * Payload keys that vary between two attempts to propose the SAME change — fresh
 * request/correlation ids, per-run ids, the freshly-appended `.requested` event
 * id, LLM-authored prose (reasoning/summary), and the before-snapshot context.
 * They are envelope/plumbing, NOT the proposed change, so the dedup hash strips
 * them; otherwise every retry would hash differently and dedup could never fire.
 */
const VOLATILE_DEDUP_KEYS = new Set([
  // A create's pre-generated primary id — `data.id ?? randomUUID()` mints a
  // fresh one per attempt (permission-check / capture door), which otherwise
  // poisons every create hash and makes create-dedup permanently inert. The id
  // is still STORED (the materializer reads it on approval); only the hash
  // ignores it, so two identical creates with different ids now hash equal.
  "id",
  // The chat/createProposal envelope ALSO folds a top-level `targetId` into the
  // stored payload (permission-check.ts: `data.id ?? randomUUID()` for creates),
  // a SECOND per-attempt poison. Strip it too — this is what actually revives
  // create-dedup for the chat path (the commonest case). SAFE for non-creates:
  // computeProposalDedupHash re-adds the real `targetId` ARG for update/delete/
  // attach and excludes it for creates, so identity is preserved either way.
  "targetId",
  "requestId",
  "correlationId",
  "requestedEventId",
  "automationRunId",
  "reasoning",
  "summary",
  // An agent's own words for withdrawing a session step (`retireReason`):
  // prose, never the change, so two withdrawals of one step hash equal.
  "retireReason",
  "previousData",
  "targetName",
  // Written onto the stored row AFTER filing, never part of the change: a
  // revise's `_summary`, and the derived-session marker (`sessionSource`).
  // Without them a reopened failed row hashed apart from the same request
  // filed again (plan 8032a127 Q7).
  "_summary",
  SESSION_SOURCE_MARKER_KEY,
  SESSION_BOUND_BY_MARKER_KEY,
  SESSION_BIND_PENDING_KEY,
  // Stamped when a person reopens a reconciler's close: the same change.
  PROPOSAL_KEPT_KEY,
  // The insert door's reading, written after the hash: a stored row hashed
  // again must match its own filing. Whose it is enters as `person`.
  ACTS_WITH_ACCOUNT_OF_KEY,
  // The duplicate door's answer (B2): computed against the queue AS IT IS NOW,
  // so a second copy of the same create sees the first one as a candidate and
  // would otherwise hash differently from it — the exact layer would then never
  // collapse the very retry it exists for.
  "duplicateCheck",
]);

/**
 * What makes two proposed creates the SAME record: the record the create door
 * handed the gate, minus its per-attempt minted `id` and minus the install
 * clock on its package source-link (`metadata.marketSource.installedAt`). The
 * ONE rule both the dedup hash (two pending copies) and
 * `retireProposalsSatisfiedBy` (fact `record_landed`: a pending copy of a
 * record that has since landed) apply.
 *
 * The install clock: every package install/update run stamps
 * `installedAt: new Date().toISOString()` into the source-link it writes on a
 * created playbook (`package-apply-post-workspace.ts`, via
 * `stampPlaybookMarketSource`; the same `marketSource` shape is built by
 * `services/capabilities/market-source.ts`). It is when the run happened, not
 * what the record is: with it in the hash, each `synap templates update`
 * filed a fresh pending `create playbook` beside the last one (live
 * 2026-11-16: seven pending copies of three playbooks). Only that one leaf is
 * dropped: the rest of `marketSource` (package slug, version, baseline) is
 * the record's content and still tells two creates apart.
 */
export function createdRecordIdentity(
  record: Record<string, unknown>
): Record<string, unknown> {
  const { id: _mintedId, ...rest } = record;
  return withoutInstallClock(rest);
}

/**
 * `record` without the `cause` a reaction stamps on the move it proposes
 * (`TransitionCause`: the transition that set it off, its chain, its depth;
 * `moveStatus` files it inside the `entity/transition` record). It says WHY
 * this filing happened, not WHAT it changes: two output approvals of one stage
 * each fired `builtin:approved-output-reaches-status`, each with its own
 * source transition, so the same "move finding f40e7783 fixing → fixed" was
 * filed three times in six minutes (live 2026-11-27: 523ab42c, d3b5805f,
 * f8d92473; their payloads differed only in `cause.chainId` /
 * `cause.transitionId` once the volatile keys were stripped). The rest of the
 * move (the thing, its facet or role, `expectedFrom`, `to`) still tells two
 * moves apart: a different destination is a different proposal. The first
 * filing keeps its cause. Never mutates `record`.
 */
function withoutMoveCause(
  record: Record<string, unknown>
): Record<string, unknown> {
  if (!("cause" in record)) return record;
  const { cause: _filingCause, ...rest } = record;
  return rest;
}

/** `record` without `metadata.marketSource.installedAt`, never mutating it. */
function withoutInstallClock(
  record: Record<string, unknown>
): Record<string, unknown> {
  const metadata = record.metadata;
  if (!isPlainObject(metadata)) return record;
  const source = metadata.marketSource;
  if (!isPlainObject(source) || !("installedAt" in source)) return record;
  const { installedAt: _installClock, ...sourceRest } = source;
  return { ...record, metadata: { ...metadata, marketSource: sourceRest } };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Canonical exact-match dedup hash for a pending proposal:
 *   sha256( stableStringify({ workspaceId, proposalType, targetType,
 *                             targetId?, payload }) )
 *
 * - `targetId` is INCLUDED for real-target actions (update/delete/attach/…) where
 *   it identifies the thing being changed, and EXCLUDED for `create` — a create's
 *   targetId is a fresh randomUUID per attempt (permission-check builds it as
 *   `data.id ?? randomUUID()`), so hashing it would make every retry unique and
 *   defeat dedup entirely.
 * - `payload` is the stored `data` with the per-attempt VOLATILE_DEDUP_KEYS
 *   stripped, then key-sorted by stableStringify — so two identical proposals
 *   built in a different key order still hash equal.
 * - `person` is there only for a personal request ({@link personOfRequest}):
 *   the same change asked for two persons is then two requests.
 */
export function computeProposalDedupHash(p: {
  workspaceId: string | null;
  proposalType: string;
  targetType: string;
  targetId: string;
  data: Record<string, unknown>;
  person?: string;
}): string {
  // Normalize dotted proposalTypes ("entity.create", "note.create") to their
  // bare action verb before the create check. The generic Hub door
  // (POST /api/hub/proposals) passes the raw dotted `proposalType`, so keying
  // `isCreate` off the literal string "create" alone left create-dedup inert
  // there — the fresh per-attempt targetId leaked back into the hash.
  const action = p.proposalType.includes(".")
    ? p.proposalType.slice(p.proposalType.lastIndexOf(".") + 1)
    : p.proposalType;
  const isCreate = action === "create";
  const payload: Record<string, unknown> = {};
  for (const key of Object.keys(p.data)) {
    if (VOLATILE_DEDUP_KEYS.has(key)) continue;
    payload[key] = p.data[key];
  }
  // A create filed through the request envelope carries its RECORD one level
  // down (`data.data`), and the record's own minted id with it
  // (`entities.create` hands the gate `{ id: proposedEntityId ?? randomUUID(),
  // … }`). That nested id is the same per-attempt poison the top-level `id`
  // strip removes, so it is stripped here too — and ONLY the id: the record's
  // other keys (a `summary` property, a `reasoning` field) are the change.
  // Without this every agent entity create hashed uniquely (live 2026-10-18:
  // three byte-identical decision creates filed as three pending rows).
  //
  // Any OTHER action (an update's patch) keeps its `id` — it names the
  // target, which the hash carries anyway — but drops the install clock the
  // same way: a package reconcile replays the whole source-link on every
  // run (`reconcile-installed-playbooks.ts` → `playbooks.update` with
  // `metadata.marketSource`), so with the clock in the hash each
  // `synap templates update` filed a fresh pending update beside the last.
  const record = payload.data;
  if (
    // The REQUEST ENVELOPE `checkPermissionOrPropose` writes —
    // `{ requestId, targetType, changeType, data: <the record>, … }` — rather
    // than a flat record. The guard reads any object (it widens its argument
    // back to a record itself); the cast only meets its parameter type.
    isRequestShapedProposalData(p.data as unknown as StoredProposalData) &&
    isPlainObject(record)
  ) {
    payload.data = isCreate
      ? createdRecordIdentity(record)
      : withoutInstallClock(
          action === "transition" ? withoutMoveCause(record) : record
        );
  }
  const canonical = {
    workspaceId: p.workspaceId ?? null,
    proposalType: p.proposalType,
    targetType: p.targetType,
    ...(isCreate ? {} : { targetId: p.targetId }),
    ...(p.person ? { person: p.person } : {}),
    payload,
  };
  return createHash("sha256").update(stableStringify(canonical)).digest("hex");
}

/** The subset of an insert input the dedup probe reads (hash + agent scope). */
export type PendingDuplicateProbe = Pick<
  InsertPendingProposalInput,
  | "workspaceId"
  | "targetType"
  | "targetId"
  | "proposalType"
  | "data"
  | "actsWithAccountOf"
> & {
  agentUserId?: string | null;
  /** The person it is filed for: a personal request has no twin but theirs. */
  subjectUserId: string | null | undefined;
  /** Who files it (the rule's last resort for its person). */
  createdBy?: string | null;
};

/**
 * Who a PERSONAL request is between: the person whose it is and the person it
 * is filed for (its filer when nobody else is named, as the rule reads it).
 * Two of them are the same request only when both are the same. `undefined` =
 * not personal; `null` = personal, and nobody is recorded (it is then the
 * same as no other).
 */
export function personOfRequest(
  row: PersonalRequestRow
): string | null | undefined {
  const owner = personalRequestOwner(row);
  if (owner === undefined) return undefined;
  const filedFor = row.subjectUserId ?? row.createdBy;
  if (owner === null || !filedFor) return null;
  return JSON.stringify([owner, filedFor]);
}

/** The row the door will judge: whose account it uses is its own reading. */
function judgedRow(input: PendingDuplicateProbe): PersonalRequestRow {
  const { [ACTS_WITH_ACCOUNT_OF_KEY]: _callers, ...data } = input.data;
  return {
    targetType: input.targetType,
    proposalType: input.proposalType,
    subjectUserId: input.subjectUserId ?? null,
    workspaceId: input.workspaceId ?? null,
    createdBy: input.createdBy ?? null,
    data:
      input.actsWithAccountOf === undefined
        ? data
        : { ...data, [ACTS_WITH_ACCOUNT_OF_KEY]: input.actsWithAccountOf },
  };
}

/**
 * The hash a request is stored under, read from the row as it is stored
 * (whose account it uses inside its data): the hash its filing gave it, for a
 * door that hashes a request again (a reopened revision). `null` = no twin.
 */
export function storedRequestTwinHash(
  row: Omit<PendingDuplicateProbe, "actsWithAccountOf" | "data"> & {
    data: Record<string, unknown>;
  }
): string | null {
  const { [ACTS_WITH_ACCOUNT_OF_KEY]: account, ...data } = row.data;
  return dedupHashOf({
    ...row,
    data,
    actsWithAccountOf: Object.hasOwn(row.data, ACTS_WITH_ACCOUNT_OF_KEY)
      ? ((account as string | null) ?? null)
      : undefined,
  });
}

/** The hash a filing is stored and looked up under; `null` = it has no twin. */
function dedupHashOf(input: PendingDuplicateProbe): string | null {
  const person = personOfRequest(judgedRow(input));
  if (person === null) return null;
  return computeProposalDedupHash({
    workspaceId: input.workspaceId,
    proposalType: input.proposalType,
    targetType: input.targetType,
    targetId: input.targetId,
    data: input.data,
    ...(person ? { person } : {}),
  });
}

/**
 * Peek for an existing PENDING proposal that exactly matches the proposed
 * change — the ONE dedup lookup both the door (permission-check /
 * event-backed-proposal, BEFORE stamping a `.requested` event) and the SSOT
 * insert below share.
 *
 * GLOBAL dedup (founder-ratified): the match is scoped by dedup_hash alone, NOT
 * by `agentUserId` — one pending proposal per normalized change across ALL
 * agents/automations. So if two different agents independently propose the
 * identical change, the second is deduped onto the first (returned here) rather
 * than colliding on the partial unique index and failing. This is what makes the
 * DB index (unique on `dedup_hash` where agent_user_id IS NOT NULL) and this peek
 * agree: the index is global, so the peek must be global too.
 *
 * A PERSONAL request is a duplicate only of the same person's: the hash holds
 * who it is between ({@link personOfRequest}). A run whose account the caller
 * has not read yet matches that person's own waiting run either way, never
 * another person's; the insert door, which has the reading, decides the rest.
 *
 * Returns the matching row, or `null` when none exists / the write is
 * human-authored (no `agentUserId` — a person may deliberately file the same
 * change twice, and human rows carry NULL dedup_hash, are absent from the index,
 * and are never deduped).
 *
 * An index probe on the stored `dedup_hash` (not a scan-then-rehash), so the
 * candidate set is bounded by the partial unique index regardless of how many
 * pending proposals are open.
 */
export async function findExistingPendingDuplicate(
  input: PendingDuplicateProbe,
  executor: typeof db | DbTx = db
): Promise<typeof proposals.$inferSelect | null> {
  if (!input.agentUserId) return null;

  const dedupHash = dedupHashOf(input);
  if (!dedupHash) return null;
  const unread =
    input.proposalType === RUN_REQUEST_TYPE &&
    input.actsWithAccountOf === undefined;

  const [existing] = await executor
    .select()
    .from(proposals)
    .where(
      and(
        eq(proposals.status, ProposalStatus.PENDING),
        unread
          ? or(
              eq(proposals.dedupHash, dedupHash),
              and(
                eq(
                  proposals.dedupHash,
                  dedupHashOf({ ...input, actsWithAccountOf: null })!
                ),
                eq(proposals.subjectUserId, input.subjectUserId!)
              )
            )
          : eq(proposals.dedupHash, dedupHash)
      )
    )
    .limit(1);

  return existing ?? null;
}

/**
 * The provenance COLUMNS every proposal-writing door must set on the `proposals`
 * row. Named once, here, so the two doors that insert a row — this PENDING door
 * and the AUTO_APPROVED receipt insert in `@synap/api`'s permission-check —
 * cannot drift into writing different provenance sets.
 *
 * This is not decoration: the receipt door shipped WITHOUT `stepRunId` /
 * `nodeId` / `governanceReason` while this door had them, which is exactly how
 * "auto-approved agent writes are unjoinable" became a measured 0% on
 * `stepRunId`. A source-scan tripwire (`api/src/__tripwires__/
 * proposal-provenance-door-parity.test.ts`) asserts both inserts name every key
 * below, so adding a provenance column here forces both doors to carry it.
 */
export const PROPOSAL_PROVENANCE_KEYS = [
  // NOT provenance in the "where did this come from" sense — `subjectUserId` is
  // the OWNER floor (0248). It is listed here because this list is the only
  // mechanism that forces BOTH inserts to name a column, and an owner column
  // written by one door and not the other is exactly the drift that made
  // `stepRunId` a measured 0%: a floor that half the rows cannot satisfy is a
  // floor that can never be turned on.
  "subjectUserId",
  "agentUserId",
  "threadId",
  "commandRunId",
  "sourceMessageId",
  "correlationId",
  "requestedEventId",
  "sessionId",
  "projectId",
  "stepRunId",
  "nodeId",
  "governanceReason",
  // APP ATTRIBUTION (App Connect v1) — the app's `public_id` whose key filed
  // the proposal. Listed here (not only written) so the parity tripwire forces
  // BOTH inserts — PENDING and the AUTO_APPROVED receipt — to name it, exactly
  // as it forced `subjectUserId` onto both.
  "appId",
] as const;

/**
 * PROJECT LENS derivation for a proposal — now a THIN ADAPTER over the ONE
 * shared ladder, `resolveProjectPlacement` (services/project-resolution-service).
 *
 * IT USED TO BE A SECOND, HAND-ROLLED LADDER. It implemented explicit → session
 * → channel and stopped there, while the shared ladder ran explicit → session →
 * channel → 3.5 DECLARED FOCUS → relational gravity → NONE. The missing rung was
 * not cosmetic: a project focus set through `synap_set_project_focus` could not
 * reach ANY proposal raised outside a session or a channel — and structurally
 * EVERY `focus_session.create` proposal is raised outside one.
 *
 * WHY IT COULD NOT SIMPLY BE SWAPPED BEFORE: this copy carried a `UUID_SHAPE`
 * guard on the body-supplied ids and the shared ladder carried none. A malformed
 * uuid raises Postgres 22P02, which ABORTS THE ENCLOSING TRANSACTION — so a
 * straight swap would have turned "a bad id costs the lens" into "a bad id costs
 * the proposal". The guard was therefore MOVED INTO the shared ladder first
 * (purely additive: it can only skip a lookup guaranteed to throw), and only
 * then did this become a delegation.
 *
 * THE ADAPTER'S ONLY REAL JOB is the vocabulary: a proposal's channel is
 * `threadId` (`proposals.thread_id` FKs `channels.id`), which the ladder calls
 * `channelId`.
 *
 * EXECUTOR: runs on the caller's `executor`, so a session minted earlier in the
 * SAME transaction is visible — a read on another connection would miss it and
 * silently derive null. Still NOT wrapped in a try/catch: inside a transaction a
 * failed statement has already aborted the tx by the time a catch could run, so
 * the guard is a shape check BEFORE the query, never a catch after it.
 *
 * NO AI RUNG, NO DEFAULT — inherited from the shared ladder and non-negotiable.
 * `belongs_to_project` WIDENS cross-workspace access, so an AI-guessed project is
 * NEVER auto-linked and the ladder ending in NONE is a SAFETY PROPERTY, not a
 * gap to be filled.
 */
export async function deriveProposalProjectId(
  input: {
    projectId?: string | null;
    sessionId?: string | null;
    /** The CHANNEL this proposal was raised in (`proposals.thread_id` FKs
     *  `channels.id`) — rung 3 of the deterministic ladder. */
    threadId?: string | null;
    /**
     * Rung 3.5 — the acting agent's DECLARED sticky project focus, read by the
     * CALLER off `agentMetadata.focusProjectId` (the shared ladder never reaches
     * for an ambient identity of its own; that is its contract). This is the rung
     * the hand-rolled duplicate lacked.
     *
     * A DECLARATION, never an inference: it can only have been written by an
     * explicit `synap_set_project_focus` whose target was verified to exist and
     * be visible at set time.
     */
    focusProjectId?: string | null;
    /** Forwarded to the ladder — see `SessionSource`. */
    sessionSource?: SessionSource;
    /** Forwarded to the ladder — see `ResolveProjectPlacementInput.explicitOnly`. */
    explicitOnly?: boolean;
  },
  executor: typeof db | DbTx = db
): Promise<string | null> {
  const placement = await resolveProjectPlacement(executor, {
    explicitProjectId: input.projectId,
    ...(input.explicitOnly ? { explicitOnly: true } : {}),
    sessionId: input.sessionId,
    sessionSource: input.sessionSource,
    // Vocabulary bridge: a proposal's `threadId` IS the ladder's `channelId`.
    channelId: input.threadId,
    focusProjectId: input.focusProjectId,
  });
  return placement.projectId;
}

/**
 * Insert a single PENDING `proposals` row, or — for an agent/automation-authored
 * proposal that exactly matches an existing PENDING one — return that existing
 * row without inserting a duplicate. Result is `{ proposal, deduped }`.
 *
 * @param executor Optional transaction handle. When the caller is already
 *   inside a `db.transaction`, pass the tx so both the dedup SELECT and the
 *   INSERT join it; otherwise the shared `db` connection is used.
 */
export async function insertPendingProposal(
  input: InsertPendingProposalInput,
  executor: typeof db | DbTx = db
): Promise<InsertPendingProposalResult> {
  const result = await insertPendingProposalOrReplace(input, executor);
  // The MCP door hands the agent ONE link for its pending set: it reads what
  // this request filed here (a no-op on every other door).
  recordFiledProposal(result.proposal.id, result.proposal.sessionId);
  return result;
}

async function insertPendingProposalOrReplace(
  input: InsertPendingProposalInput,
  executor: typeof db | DbTx
): Promise<InsertPendingProposalResult> {
  const replaces = getOpenSupersedes();
  if (!replaces) return insertPendingProposalRow(input, executor);
  // THIS FILING REPLACES A FAILED PROPOSAL (plan 8032a127 D3, see
  // `runWithSupersedes`). Checked BEFORE anything is filed, and against the
  // request this row IS (the same predicate the end runs, `sameRequestAs`):
  // a filing that could not end the failed one files nothing. The check holds
  // the failed row locked until the end commits, so no decision or retry can
  // slip between them.
  const result = await (executor as typeof db).transaction(async (tx) => {
    const problem = await supersedesProblem(
      replaces.proposalId,
      input.subjectUserId ?? null,
      tx,
      {
        proposalType: input.proposalType,
        targetType: input.targetType,
        targetId: input.targetId,
      }
    );
    if (problem) {
      const refused = new SupersedesRefusedError(replaces.proposalId, problem);
      // Recorded on the slot too: a route that catches the throw and answers
      // its own way still reaches the door as a refusal (`fileSuperseding`).
      replaces.refused = refused.message;
      throw refused;
    }
    const filed = await insertPendingProposalRow(input, tx);
    const ended = await endReplacedProposal(tx, {
      replacedId: replaces.proposalId,
      replacement: filed.proposal,
      from: [ProposalStatus.APPROVAL_FAILED],
    });
    return { filed, ended };
  });
  replaces.filed ??= result.filed.proposal.id;
  // Claimed only when the failed row really ended. After the locked check
  // above it always does; were it not to, the door says "filed, but the
  // failed one did not end" (`leftFailedNote`), never "filed nothing".
  if (result.ended.length > 0) replaces.replacedBy = result.filed.proposal.id;
  return {
    ...result.filed,
    superseded: [...(result.filed.superseded ?? []), ...result.ended],
  };
}

/** A `supersedes` the filing door refused: nothing was filed. */
export class SupersedesRefusedError extends Error {
  readonly code = "SUPERSEDES_REFUSED";
  constructor(
    readonly proposalId: string,
    readonly problem: string
  ) {
    super(`supersedes ${proposalId}: ${problem} Nothing was filed.`);
    this.name = "SupersedesRefusedError";
  }
}

/** Which request a proposal is: what it does, to what. */
export interface ProposalRequest {
  proposalType: string;
  targetType: string;
  targetId: string;
}

/**
 * Does `proposalType` mint its own target id per attempt? A create's target is
 * the record it will make, a capture or import graph's a fresh id: two filings
 * of the same request never share it, so it says nothing about sameness.
 */
function mintsItsTarget(proposalType: string): boolean {
  const action = proposalType.slice(proposalType.lastIndexOf(".") + 1);
  return action === "create" || action === "graph";
}

/**
 * THE one "same request" predicate, over a `proposals` row: the same proposal
 * type and target type, and the same target unless the type mints its own.
 * {@link supersedesProblem} refuses with it and {@link endReplacedProposal}
 * ends with it, so a replacement is filed only when its filing ends the
 * failed one (wave-2 code review 1: the two used to differ, and a fix of
 * another kind was filed beside a failure that never ended).
 */
function sameRequestAs(request: ProposalRequest): SQL {
  return and(
    eq(proposals.proposalType, request.proposalType),
    eq(proposals.targetType, request.targetType),
    ...(mintsItsTarget(request.proposalType)
      ? []
      : [eq(proposals.targetId, request.targetId)])
  )!;
}

/**
 * Why `failedId` cannot be replaced by a filing for `ownerUserId`, or null.
 *
 * Only a FAILED proposal: a pending one is revised (its author) or decided (a
 * person about to approve it must not lose it under them). Only one filed for
 * the SAME person, which is the whole authority: the agent may be another one
 * than its author (Ask AI wakes the orchestrator), but the person's queue
 * keeps one request, the newer one, and never loses one of another person's.
 * Never a plan that partly applied ({@link NOT_PARTLY_APPLIED}). And, once
 * the filing's `request` is known (the insert door), only the SAME request
 * ({@link sameRequestAs}): a filing of another kind would leave the failed one
 * open beside it. The doors call it without `request` first, before the
 * route runs, so a wrong name is refused before any work.
 *
 * Read with a `request` (the insert door, on its transaction), the failed row
 * stays locked until that transaction ends.
 */
export async function supersedesProblem(
  failedId: string,
  ownerUserId: string | null,
  executor: typeof db | DbTx = db,
  request?: ProposalRequest
): Promise<string | null> {
  if (!isUuid(failedId)) return "is not a proposal id.";
  const query = executor
    .select({
      status: proposals.status,
      subjectUserId: proposals.subjectUserId,
      workspaceId: proposals.workspaceId,
      createdBy: proposals.createdBy,
      proposalType: proposals.proposalType,
      targetType: proposals.targetType,
      data: personalRequestDataSql(),
      settled: drizzleSql<boolean>`${NOT_PARTLY_APPLIED}`,
      sameRequest: request
        ? drizzleSql<boolean>`${sameRequestAs(request)}`
        : drizzleSql<boolean>`true`,
    })
    .from(proposals)
    .where(eq(proposals.id, failedId))
    .limit(1);
  const [failed] = await (request ? query.for("update") : query);
  // One sentence for "absent" and "another person's": no existence oracle.
  if (
    !failed ||
    !ownerUserId ||
    failed.subjectUserId !== ownerUserId ||
    isAnothersPersonalRequest(failed, ownerUserId)
  ) {
    return "is not a proposal filed for the same person as this one.";
  }
  if (failed.status !== ProposalStatus.APPROVAL_FAILED) {
    return failed.status === ProposalStatus.PENDING
      ? "is still pending: revise it (synap_revise_proposal) instead of filing a new one."
      : `is ${failed.status}, not failed: only a proposal whose approval failed is replaced this way.`;
  }
  if (!failed.settled) {
    return "partly applied and could not be undone: it stays for the person to see what landed.";
  }
  if (request && !failed.sameRequest) {
    const sameKind =
      failed.proposalType === request.proposalType &&
      failed.targetType === request.targetType;
    return sameKind
      ? "is the same kind of request on another record: only the same request on the same record replaces it. File it for that record, or file this one without `supersedes`."
      : `is another kind of request (${failed.proposalType} on ${failed.targetType}) than this call files (${request.proposalType} on ${request.targetType}): only the same request replaces it. File it again the way it was filed, or file this one without \`supersedes\`.`;
  }
  return null;
}

/**
 * End a proposal a newer filing REPLACED (plan 8032a127 D3 and the one
 * undecided send per channel): `withdrawn`, pointing at its replacement on the
 * key the pending supersede writes (`supersededBy`, which Relay links), and
 * its notifications leave the bell. Only by the same request
 * ({@link sameRequestAs}, the predicate `supersedesProblem` refuses with), never a plan
 * that partly applied, and naming no person (`endedByNoPersonSet`). Not
 * scored. Returns what ended, for the caller's after-commit side effects
 * (`settleSupersededProposals`).
 */
export async function endReplacedProposal(
  executor: typeof db | DbTx,
  args: {
    replacedId: string;
    replacement: {
      id: string;
      proposalType: string;
      targetType: string;
      targetId: string;
    };
    from: readonly ProposalStatus[];
  }
): Promise<SupersededVersion[]> {
  const { replacement } = args;
  // Why it ended is `data.ended` (`superseded`); never a sentence stored as
  // `withdrawReason`, which reads as its author's own words.
  const stamp = JSON.stringify({ [SUPERSEDED_BY_KEY]: replacement.id });
  const at = new Date();
  const ended = await transitionProposal(executor, {
    to: ProposalStatus.WITHDRAWN,
    from: args.from,
    ended: { reason: "superseded", supersededBy: replacement.id },
    set: {
      ...endedByNoPersonSet(),
      updatedAt: at,
      data: drizzleSql`COALESCE(${proposals.data}, '{}'::jsonb) || ${stamp}::jsonb`,
    },
    where: and(
      eq(proposals.id, args.replacedId),
      ne(proposals.id, replacement.id),
      sameRequestAs(replacement),
      NOT_PARTLY_APPLIED
    ),
  }).returning({
    id: proposals.id,
    workspaceId: proposals.workspaceId,
    data: proposals.data,
  });
  if (ended.length > 0) {
    await actionProposalNotifications([args.replacedId], executor);
  }
  return ended;
}

/** {@link insertPendingProposal} without a replaced failure. */
/** The request a reader is asked about. */
export interface RequestToRead {
  workspaceId: string | null;
  targetType: string;
  proposalType: string;
  targetId: string;
  data: Record<string, unknown>;
  asUserId: string;
}

/**
 * Reads whose account or own records a request uses (@synap/api
 * `personWhoseAccountRequestUses`): the person, `SEVERAL_PEOPLE`, `null`
 * for nobody's alone, `undefined` for a request it does not read. Filled at
 * boot; a caller that read it already passes `actsWithAccountOf`.
 */
export type RequestReader = (
  request: RequestToRead,
  executor: typeof db | DbTx
) => Promise<string | null | undefined>;

let requestReader: RequestReader | null = null;

/** Fill the reader of {@link RequestReader} (the API's, at boot). */
export function registerRequestReader(fn: RequestReader): void {
  requestReader = fn;
}

/**
 * Whose a request is, read here for a filer that did not read it (a job, a
 * service filing directly). A failed read leaves it unread: it files, and is
 * judged as its person's until the sweep reads it.
 */
async function readingOf(
  input: InsertPendingProposalInput,
  executor: typeof db | DbTx
): Promise<string | null | undefined> {
  if (input.actsWithAccountOf !== undefined) return input.actsWithAccountOf;
  const asUserId = input.subjectUserId ?? input.createdBy;
  if (
    !requestReader ||
    !asUserId ||
    !(isRunRequest(input) || mayTouchOwnRecords(input))
  ) {
    return undefined;
  }
  try {
    return await requestReader(
      {
        workspaceId: input.workspaceId ?? null,
        targetType: input.targetType,
        proposalType: input.proposalType,
        targetId: input.targetId,
        data: input.data,
        asUserId,
      },
      executor
    );
  } catch {
    return undefined;
  }
}

async function insertPendingProposalRow(
  input: InsertPendingProposalInput,
  executor: typeof db | DbTx
): Promise<InsertPendingProposalResult> {
  input = { ...input, actsWithAccountOf: await readingOf(input, executor) };
  // The request as its twin is looked for: its person named, even when none.
  const probe: PendingDuplicateProbe = {
    ...input,
    subjectUserId: input.subjectUserId ?? null,
  };
  // DEDUP GUARD (agent/automation-authored only): prevent a duplicate pending
  // proposal at the door instead of creating-then-rejecting. When an identical
  // PENDING proposal already exists (same workspace + type + target + normalized
  // payload, authored by the same agent), return it rather than inserting a
  // second row. Human-authored proposals (no agentUserId) are NEVER deduped.
  // Defense-in-depth: the callers already peek before stamping their
  // `.requested` event; this repeats the peek so the SSOT insert is safe for
  // every caller, and the 23505 catch below closes the concurrent-insert race
  // the read-then-insert peek can't (both racers peek empty, both insert, the
  // partial unique index rejects the loser).
  if (input.agentUserId) {
    const existing = await findExistingPendingDuplicate(probe, executor);
    if (existing) return { proposal: existing, deduped: true, superseded: [] };
  }

  // G3: persist the dedup hash for agent rows so the partial unique index can
  // enforce at-most-one PENDING agent proposal per normalized change. NULL for
  // human-authored proposals (never deduped, never constrained).
  const dedupHash = input.agentUserId ? dedupHashOf(probe) : null;

  // PROVENANCE FLOOR: every proposal gets a correlationId. Minted here (the
  // SSOT insert) rather than at each door, so the ~10 direct-insert writers —
  // hygiene workers, the lane scanner, the archiver, the generic Hub door —
  // stop producing NULL-provenance rows. Deliberately AFTER the dedup peek and
  // outside the hash inputs (see the field doc above): a dedup hit returns the
  // FIRST attempt's correlation id, which is the correct grouping.
  const correlationId = input.correlationId ?? randomUUID();

  // SESSION FLOOR: a pending proposal filed with no session is bound to one.
  // `derived`, so the project ladder below skips it and placement is what it
  // was. `filed` is the row as written; the supersede and room-moment reads
  // keep asking `input`, so a bound row replaces nothing and claims no post.
  // Nothing is opened here: with no Pod care session yet the row is marked,
  // and bound after its commit (`proposal-session-binder`).
  const found = input.sessionId
    ? null
    : await bindProposalSession(input, executor);
  const bound = found && "sessionId" in found ? found : null;
  const filed: InsertPendingProposalInput = bound
    ? { ...input, sessionId: bound.sessionId, sessionSource: "derived" }
    : input;

  // PROJECT LENS FLOOR: a proposal that belongs to a session belongs to that
  // session's project — derived through the SHARED `deriveProposalProjectId`
  // (above) so the AUTO_APPROVED receipt door computes it identically.
  const projectId = await deriveProposalProjectId(
    {
      projectId: input.projectId,
      sessionId: filed.sessionId,
      sessionSource: filed.sessionSource,
      threadId: input.threadId,
      focusProjectId: input.focusProjectId,
      explicitOnly: proposalProjectExplicitOnly(input.data),
    },
    executor
  );

  // APPROVE-TIME MARKER (A1). Approval re-runs the ladder from the stored
  // `sessionId`, after the request scope is gone — so a derived session is
  // PERSISTED (read back by `storedSessionSource`). Stamped AFTER the dedup hash
  // (computed from `input.data`), so it never splits identical proposals.
  const markedData = isDerivedSession(filed.sessionId, filed.sessionSource)
    ? {
        ...input.data,
        [SESSION_SOURCE_MARKER_KEY]: "derived" as const,
        ...(bound ? { [SESSION_BOUND_BY_MARKER_KEY]: bound.cause } : {}),
      }
    : input.data;
  // Only a person's reopen says "kept": a filing that carried it would never
  // be ended by a sweep.
  const storedData = { ...markedData };
  delete (storedData as Record<string, unknown>)[PROPOSAL_KEPT_KEY];
  // Whose account the request runs with is the filing door's reading, never
  // the caller's: it decides who alone may read and approve the request.
  delete (storedData as Record<string, unknown>)[ACTS_WITH_ACCOUNT_OF_KEY];
  if (input.actsWithAccountOf !== undefined) {
    (storedData as Record<string, unknown>)[ACTS_WITH_ACCOUNT_OF_KEY] =
      input.actsWithAccountOf;
  }
  // Only this door says a row is still to bind.
  delete (storedData as Record<string, unknown>)[SESSION_BIND_PENDING_KEY];
  if (found && "pending" in found) {
    (storedData as Record<string, unknown>)[SESSION_BIND_PENDING_KEY] =
      found.pending;
  }

  // THE MOMENT IT WAS FILED: an external agent (Claude Code over
  // MCP) files with no `sourceMessageId` — no MCP door passes one — so the
  // apps had no point in the room to reopen. Its latest post in the session's
  // room is that moment. Only when the caller named none (the chat path names
  // the triggering message), one indexed read.
  const sourceMessageId =
    input.sourceMessageId ||
    // Shape check BEFORE the uuid-typed read: a 22P02 would abort a caller's
    // transaction.
    (input.agentUserId && input.sessionId && isUuid(input.sessionId)
      ? await latestAgentRoomPost(input.agentUserId, input.sessionId, executor)
      : null);

  const insertRow = async (ex: typeof db | DbTx) => {
    const [proposal] = await ex
      .insert(proposals)
      .values({
        workspaceId: input.workspaceId,
        targetType: input.targetType,
        targetId: input.targetId,
        proposalType: input.proposalType,
        data: storedData,
        status: ProposalStatus.PENDING,
        createdBy: input.createdBy,
        // C2 lifecycle-hygiene fix: no default TTL. A defaulted expiresAt used
        // to silently drop a proposal out of the actionable queue after
        // PROPOSAL_TTL_DAYS with no status change, no sweep, and no
        // notification — data that looked gone but was still counted by
        // `synap_orient`'s pending-review summary (a lying count). expiresAt
        // is now NULL unless a caller has a genuine reason to pass one.
        ...(input.expiresAt !== undefined
          ? { expiresAt: input.expiresAt }
          : {}),
        ...(dedupHash ? { dedupHash } : {}),
        ...(input.proposedByUserId
          ? { proposedByUserId: input.proposedByUserId }
          : {}),
        ...(input.subjectUserId ? { subjectUserId: input.subjectUserId } : {}),
        ...(input.agentUserId ? { agentUserId: input.agentUserId } : {}),
        ...(input.threadId ? { threadId: input.threadId } : {}),
        ...(input.commandRunId ? { commandRunId: input.commandRunId } : {}),
        ...(sourceMessageId ? { sourceMessageId } : {}),
        correlationId,
        ...(input.requestedEventId
          ? { requestedEventId: input.requestedEventId }
          : {}),
        ...(filed.sessionId ? { sessionId: filed.sessionId } : {}),
        ...(projectId ? { projectId } : {}),
        ...(input.stepRunId ? { stepRunId: input.stepRunId } : {}),
        ...(input.nodeId ? { nodeId: input.nodeId } : {}),
        ...(input.governanceReason
          ? { governanceReason: input.governanceReason }
          : {}),
        // APP ATTRIBUTION — the app's public_id whose key filed this proposal.
        ...(input.appId ? { appId: input.appId } : {}),
        // KEY ATTRIBUTION (0346) — the key this request authenticated with.
        ...callingKeyAttribution(),
      })
      .returning();
    return proposal!;
  };

  // The row and its `proposal.created` commit together (`proposal-fact-door`).
  // A dedup hit returned above, so it owes nothing.
  const insertOwed = async (ex: typeof db | DbTx) => {
    const proposal = await insertRow(ex);
    await oweProposalCreated(ex, proposal, input.factUserId);
    return proposal;
  };

  try {
    if (supersedesEarlierVersions(input)) {
      // One savepoint for the row and the versions it replaces: both land or
      // neither does, and a unique-violation rolls back only this, so the
      // recovery peek below still runs inside a caller's transaction.
      // `db.transaction` opens one; a caller's `tx.transaction` a savepoint —
      // the same call at runtime. Narrowed to one member because TS cannot
      // call a union of two generic signatures.
      return await (executor as typeof db).transaction(async (tx) => {
        const proposal = await insertOwed(tx);
        const superseded = await supersedeEarlierVersions(tx, proposal);
        return { proposal, deduped: false, superseded };
      });
    }
    return {
      proposal: hasProposalFactDoor()
        ? await (executor as typeof db).transaction(insertOwed)
        : await insertRow(executor),
      deduped: false,
      superseded: [],
    };
  } catch (err) {
    // Race enforcement: a concurrent identical write won the partial unique
    // index first (Postgres unique-violation, SQLSTATE 23505). Re-run the peek
    // and return the winner instead of surfacing the raw constraint error. The
    // peek is GLOBAL (dedup_hash only), so this recovers BOTH a same-agent race
    // and a different-agent identical write — whichever committed first is
    // returned as the dedup hit, never leaked as a 500 / false denial.
    if (input.agentUserId && isUniqueViolation(err)) {
      const existing = await findExistingPendingDuplicate(probe, executor);
      if (existing)
        return { proposal: existing, deduped: true, superseded: [] };
    }
    throw err;
  }
}

/**
 * Withdraw the agent's older PENDING versions of `latest` — same agent, same
 * session, same target, same proposal type, and every change of theirs carried
 * by `latest` ({@link coversEarlierVersion}) — stamping what replaced them, and
 * action their notifications so the bell drops them with the queue. Runs in
 * the insert's transaction, after the new row exists. The new row's own hash
 * differs from theirs by construction: an identical one was returned as a
 * dedup hit before any insert.
 */
async function supersedeEarlierVersions(
  tx: DbTx,
  latest: typeof proposals.$inferSelect
): Promise<SupersededVersion[]> {
  if (!latest.agentUserId || !latest.sessionId) return [];
  const candidates = await tx
    .select({
      id: proposals.id,
      targetType: proposals.targetType,
      proposalType: proposals.proposalType,
      subjectUserId: proposals.subjectUserId,
      workspaceId: proposals.workspaceId,
      createdBy: proposals.createdBy,
      data: proposals.data,
    })
    .from(proposals)
    .where(
      and(
        eq(proposals.status, ProposalStatus.PENDING),
        eq(proposals.agentUserId, latest.agentUserId),
        eq(proposals.sessionId, latest.sessionId),
        eq(proposals.targetType, latest.targetType),
        eq(proposals.targetId, latest.targetId),
        eq(proposals.proposalType, latest.proposalType),
        ne(proposals.id, latest.id)
      )
    );
  const newer = (latest.data ?? {}) as Record<string, unknown>;
  // A personal one is replaced only by the same person's newer version.
  const person = personOfRequest(latest);
  const covered = candidates
    .filter(
      (c) =>
        person !== null &&
        personOfRequest(c) === person &&
        coversEarlierVersion(newer, (c.data ?? {}) as Record<string, unknown>)
    )
    .map((c) => c.id);
  if (covered.length === 0) return [];
  const stamp = JSON.stringify({ [SUPERSEDED_BY_KEY]: latest.id });
  // `reviewedAt` like the person's withdraw: the row was decided, now.
  const at = new Date();
  const replaced = await transitionProposal(tx, {
    to: ProposalStatus.WITHDRAWN,
    ended: { reason: "superseded", supersededBy: latest.id },
    set: {
      reviewedAt: at,
      updatedAt: at,
      data: drizzleSql`COALESCE(${proposals.data}, '{}'::jsonb) || ${stamp}::jsonb`,
    },
    where: and(
      inArray(proposals.id, covered),
      eq(proposals.status, ProposalStatus.PENDING)
    ),
  }).returning({
    id: proposals.id,
    workspaceId: proposals.workspaceId,
    data: proposals.data,
  });
  if (replaced.length > 0) {
    await actionProposalNotifications(
      replaced.map((r) => r.id),
      tx
    );
  }
  return replaced;
}

/**
 * A proposal's notification rows leave the bell — the statement the api's
 * `markProposalNotificationsActioned` runs (fire-and-forget, on its own
 * connection), here on the supersede's transaction so the withdrawn rows and
 * their bell entries go together. This package cannot import the api helper.
 */
export async function actionProposalNotifications(
  proposalIds: readonly string[],
  executor: typeof db | DbTx = db
): Promise<void> {
  if (proposalIds.length === 0) return;
  await executor
    .update(notifications)
    .set({ status: "actioned", readAt: new Date() })
    .where(
      and(
        eq(notifications.sourceType, "proposal"),
        inArray(notifications.sourceId, [...proposalIds])
      )
    );
}

/** The agent's newest live post in the room of `sessionId`, or null. */
async function latestAgentRoomPost(
  agentUserId: string,
  sessionId: string,
  executor: typeof db | DbTx
): Promise<string | null> {
  const [row] = await executor
    .select({ id: messages.id })
    .from(messages)
    .innerJoin(focusSessions, eq(focusSessions.channelId, messages.channelId))
    .where(
      and(
        eq(focusSessions.id, sessionId),
        eq(messages.authorType, MessageAuthorType.AI_AGENT),
        eq(messages.routedTeammateId, agentUserId),
        isNull(messages.deletedAt)
      )
    )
    .orderBy(desc(messages.timestamp))
    .limit(1);
  return row?.id ?? null;
}
