/**
 * REQUEST WRITE CONTEXT — the ONE request-scoped AsyncLocalStorage in
 * @synap/database. Facts known only at a request's entry door (auth, the MCP
 * adapter), read by floors several layers below that never see the request.
 *
 * ONE store, SEPARATE concerns: each concern owns its field, its entry
 * function and its accessor. Entries MERGE into the current store
 * (`{ ...current, ...patch }`), so nesting composes — an MCP request made with
 * a HUB_TEST key AND a derived session carries both fields.
 *
 * WHY AsyncLocalStorage and not a parameter: the floors (`ProfileRepository
 * .create`, `EntityRepository.create`, session inserts, the project ladder) are
 * where every door converges, and a flag threaded through ~30 doors is a flag
 * one door forgets.
 *
 * WHAT IT DOES NOT COVER: work that leaves the request's async context — a
 * pg-boss job enqueued by the write runs without it; a proposal approved later
 * by a human is a human write.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import {
  RUN_VERDICTS,
  RUNNER_STATES,
  type RunLauncher,
  type RunnerState,
  type RunVerdict,
} from "@synap-core/types/units";
import { isUuid } from "@synap-core/types/property-render";
import { sql, type SQL } from "drizzle-orm";
import { PROBE_KEY_SCOPE } from "../schema/api-keys.js";
import { entities } from "../schema/entities.js";
import { PROFILE_ORIGIN_PROBE } from "../schema/profiles.js";
import {
  isNarrowedScope,
  type GrantScope,
} from "@synap/governance-policy/grants";
import {
  parseModelProvider,
  normalizeClient,
  parseReportedModel,
  type ModelProviderSlug,
} from "@synap-core/types/agents";

export interface RequestWriteContext {
  /** D8 — the request's key is an explicitly declared probe key. */
  readonly probe?: boolean;
  /** D6 — the key principal is an agent (its user id). */
  readonly actingAgentUserId?: string;
  /** D4 — the agent a pod-signed IS delegation names for its turn (`act.sub`). */
  readonly delegatedTurnAgent?: DelegatedTurnAgent;
  /** The channel a pod-signed IS delegation was signed for (its turn's conversation). */
  readonly turnChannelId?: string;
  /** The OUTSIDE AI that started this IS turn (`caller_agent`, decision 4). */
  readonly turnCallerAgentUserId?: string;
  /** A1 — the session id the MCP door derived (guessed, not named). */
  readonly derivedSessionId?: string;
  /** The session the caller NAMED at the door (MCP `sessionId`, Hub `X-Session-Id`). */
  readonly namedSessionId?: string;
  /**
   * B4 — set when that derived session is the client's AUTO-OPENED receipt:
   * its project. The gate re-keys a write whose project differs (a receipt is
   * per (client, project)); a session the client started is never re-keyed.
   */
  readonly derivedReceiptProjectId?: string | null;
  /** That derived session is the one of the RUN this call comes from: known, not guessed. */
  readonly derivedRunSession?: boolean;
  /**
   * The space of the caller's CONNECTION (the MCP URL's `?workspaceId=`), when
   * the door filled it into a call that named none: a focus, not a choice.
   */
  readonly connectionSpaceId?: string;
  /** C1 — which CLIENT is calling (the key it authenticated with). */
  readonly clientKey?: string;
  /** C1 — where the calling conversation runs (a local agent's cwd). */
  readonly conversationCwd?: string;
  /** C1 — which OS process of that conversation is calling (0373). */
  readonly process?: ProcessIdentity;
  /** 0384 — what that conversation says it is doing, and when the pod heard it. */
  readonly runnerState?: RunnerStateReport;
  /** 0389 — the model and provider the calling client says it runs on. */
  readonly reportedModel?: ReportedModel;
  /** 0497 — what a worker's run says about itself (session, live runs, end). */
  readonly runReport?: RunReport;
  /** W1 — what the calling key may touch (absent = a key with no grant). */
  readonly grant?: KeyGrant;
  /** Who `personGrant` was built for (set even when it is absent). */
  readonly personGrantOf?: string;
  /** The entry the grant is held in: replaced when a role changes in the request. */
  readonly personGrantHeld?: HeldPersonGrant;
  /** Team roles (0597) — the fields the request's PERSON never sees (absent = none). */
  readonly viewerMask?: ViewerMask;
  /** Set once an answer's exit masks it: a nested door's answer is not masked twice. */
  readonly maskExit?: true;
  /** B4 — the sessions this request's writes were FILED under (see below). */
  readonly writeSessions?: WriteSessionLedger;
  /** B7 — the `api_keys.id` the request authenticated with. */
  readonly apiKeyId?: string;
  /** The key whose grant bounds a delegated AI turn (see below). */
  readonly boundingKey?: BoundingKey;
  /** W-B1 — the held-writes pack a person approved, whose writes now replay. */
  readonly heldWritesApprovedBy?: string;
  /** 0466 — an automation run is executing: no person is present. */
  readonly insideAutomationRun?: true;
  /** 0466 — a person approved a switch, not a flow: nothing is approved. */
  readonly approvesNoDefinition?: true;
  /** The act a person approved, while its door is replayed (see below). */
  readonly approvedAct?: ApprovedAct;
  /** The approved request being applied (see `runAsApprovedRequest`). */
  readonly approvedRequest?: ApprovedRequest;
  /** 0364 — the usage middleware's slot, filled by the key-auth doors below. */
  readonly usage?: UsageSlot;
  /** D3 — the failed proposal this request's filing replaces (see below). */
  readonly supersedes?: SupersedesSlot;
  /** What the calling client names itself (`X-Synap-Client`, see below). */
  readonly clientName?: string;
  /** The notices a write's transaction holds until it commits (see below). */
  readonly heldNotices?: HeldNotices;
}

/**
 * What the usage middleware (`apps/api/src/middleware/usage-telemetry.ts`)
 * learns from the request's key-auth door. The middleware runs OUTSIDE the
 * door's scope and reads the slot after the response, so the slot is a
 * mutable object the door's entries write into: `runWithCallingKey` sets
 * `apiKeyId`, `runWithClientKey` sets `clientKey`.
 */
export interface UsageSlot {
  apiKeyId?: string;
  clientKey?: string;
}

/** Run `fn` with `slot` open for the key-auth doors to fill. */
export function runWithUsageSlot<T>(slot: UsageSlot, fn: () => T): T {
  return runWithPatch({ usage: slot }, fn);
}

const storage = new AsyncLocalStorage<RequestWriteContext>();

/** Run `fn` with `patch` merged over the current store (nesting composes). */
function runWithPatch<T>(patch: RequestWriteContext, fn: () => T): T {
  return storage.run({ ...storage.getStore(), ...patch }, fn);
}

/**
 * Run `fn` as an automation run (0466): whatever it calls — a builtin verb
 * that edits or switches on an automation, a router door replayed as the
 * owner — runs for the owner with NO person present, so it can never stand
 * for a person's approval (`isInsideAutomationRun`).
 */
export function runInsideAutomationRun<T>(fn: () => T): T {
  // An automation answers to its own owner rule, not to a request.
  return runWithPatch(
    { insideAutomationRun: true, approvedRequest: undefined },
    fn
  );
}

/** True while an automation run executes (see `runInsideAutomationRun`). */
export function isInsideAutomationRun(): boolean {
  return storage.getStore()?.insideAutomationRun === true;
}

/**
 * Run `fn` as the replay of an approval that approves NO automation
 * definition (0466): an `automation/activate` card is a switch, so the flow
 * an agent's activation carries is applied but never stands for the
 * person's approval (`approvesNoDefinition`).
 */
export function runApprovingNoDefinition<T>(fn: () => T): T {
  return runWithPatch({ approvesNoDefinition: true }, fn);
}

/** True when no person's approval of a definition may be recorded here. */
export function approvesNoDefinition(): boolean {
  const store = storage.getStore();
  return (
    store?.insideAutomationRun === true || store?.approvesNoDefinition === true
  );
}

/** One act on one record in one space, as it was approved. */
export interface ApprovedAct {
  subjectType: string;
  action: string;
  targetId: string;
  workspaceId: string;
}

/**
 * Run `fn` as the replay of an act somebody who may decide it has approved.
 * Entered only by the approval (`services/proposals/approved-act.ts`), never
 * from a request's input.
 */
export function runWithApprovedAct<T>(act: ApprovedAct, fn: () => T): T {
  return runWithPatch({ approvedAct: act }, fn);
}

/** Is this exactly the act being replayed from its approval? */
export function isApprovedAct(act: {
  subjectType: string;
  action: string;
  targetId: unknown;
  workspaceId: string;
}): boolean {
  const approved = storage.getStore()?.approvedAct;
  return (
    !!approved &&
    approved.subjectType === act.subjectType &&
    approved.action === act.action &&
    approved.targetId === act.targetId &&
    approved.workspaceId === act.workspaceId
  );
}

// ═══ Concern: AN APPROVED REQUEST'S ACCOUNTS ══════════════════════════════════
//
// A request has ONE person. Applying it uses a person's own account only when
// it is that person's and that person approved it. Held where an account is
// resolved: the broker connection, the code host token, the saved key, the
// messaging account. A run that applies no request is not concerned.

/** The approved request a run applies. */
export interface ApprovedRequest {
  readonly approvedBy: string;
  /** Whose request it is; `null` when no person is recorded. */
  readonly personId: string | null;
  /** The agent that filed it, if one did. */
  readonly agentUserId?: string | null;
  /** The space it is in. */
  readonly workspaceId: string | null;
  /** False when the space leaves its approval to others. Only words a refusal. */
  readonly personMayApprove?: boolean | null;
}

/** Entered only by the approval itself (`completeProposalApproval`). */
export function runAsApprovedRequest<T>(
  request: ApprovedRequest,
  fn: () => T
): T {
  return runWithPatch({ approvedRequest: request }, fn);
}

/** The approved request being applied, if any. */
export function getApprovedRequest(): ApprovedRequest | undefined {
  return storage.getStore()?.approvedRequest;
}

/** What a run is told when it may not use somebody's account. */
export const ACCOUNT_OF_ANOTHER_MESSAGE =
  "This request uses somebody's own account: only they can approve it.";

/** The same, where the request's person may not approve it. */
export const NOBODY_MAY_APPROVE_MESSAGE =
  "This request uses somebody's own account, and they may not approve requests in this space, so nobody can approve it here. They can do it themselves.";

/** The same, for a request that records no person. */
export const REQUEST_OF_NOBODY_MESSAGE =
  "This request does not say whose it is, so it cannot use anybody's account. Ask again.";

/** The sentence for the approved request being applied. */
export function accountRefusalMessage(): string {
  const request = getApprovedRequest();
  if (request?.personId === null) return REQUEST_OF_NOBODY_MESSAGE;
  return request?.personMayApprove === false
    ? NOBODY_MAY_APPROVE_MESSAGE
    : ACCOUNT_OF_ANOTHER_MESSAGE;
}

export class AccountOfAnotherError extends Error {
  constructor() {
    super(accountRefusalMessage());
    this.name = "AccountOfAnotherError";
  }
}

/**
 * May this run NOT use `accountOwnerId`'s own account? Only an approved
 * request is held to it: the account must be its person's, and that person
 * must be the approver.
 */
export function refusesAccountOf(accountOwnerId: string): boolean {
  const request = getApprovedRequest();
  if (!request) return false;
  return (
    request.personId !== accountOwnerId || request.approvedBy !== accountOwnerId
  );
}

/**
 * Run `fn` OUTSIDE any request's context: no grant, no calling key, no acting
 * agent. For work a request starts but that answers for OTHER people — the
 * realtime audience of a status move reads each reader's own floor, which the
 * mover's key grant must not narrow (`api/services/status/status-floor.ts`).
 */
export function runOutsideRequestContext<T>(fn: () => T): T {
  return storage.exit(fn);
}

// ═══ Concern: PROBE WRITES (D8) ═══════════════════════════════════════════════
//
// A write made with a probe key is MARKED at the write floor, EXCLUDED from
// listings, and still readable by id.

const PROBE_MARKER_KEY = "probe" as const;

/**
 * THE classification: a key is a probe only when its stored scopes carry the
 * explicit `probe` scope, set by whoever mints the key. Never derived from the
 * key prefix — the minter picks the TEST prefix for any hubId containing
 * "dev"/"test" and for non-production pods, which would hide real writes.
 */
export function isProbeApiKey(
  key: { scope?: readonly string[] | null } | null | undefined
): boolean {
  return key?.scope?.includes(PROBE_KEY_SCOPE) === true;
}

/**
 * Run `fn` with probe marking ON when `isProbe` is true; otherwise run it
 * untouched (no scope entered, so a normal key's writes are byte-identical).
 */
export function runWithProbeWrites<T>(isProbe: boolean, fn: () => T): T {
  return isProbe ? runWithPatch({ probe: true }, fn) : fn();
}

/** True while inside a test-key request's async context. */
export function isProbeWriteContext(): boolean {
  return storage.getStore()?.probe === true;
}

/** `bag` + `probe: true` inside a probe context, else `bag` unchanged. */
export function stampProbeMarker<T extends Record<string, unknown>>(bag: T): T {
  return isProbeWriteContext() ? { ...bag, [PROBE_MARKER_KEY]: true } : bag;
}

/**
 * Drops probe profiles from a listing. Applied at the ONE read floor every
 * profile listing door shares (`ProfileRepository.getAccessibleProfiles`), next
 * to `excludeReservedProfiles`. By-id reads (`getById`) never pass through it.
 */
export function excludeProbeProfiles<T extends { origin?: string | null }>(
  rows: readonly T[]
): T[] {
  return rows.filter((p) => p.origin !== PROFILE_ORIGIN_PROBE);
}

/** SQL predicate for listing doors: entities NOT written by a probe key. */
export function notProbeEntityWhere(): SQL {
  return sql`COALESCE((${entities.systemData}->>'probe')::boolean, false) = false`;
}

// ═══ Concern: ACTING AGENT PRINCIPAL (D6) ═════════════════════════════════════
//
// Entered at the three key-auth doors when the key principal is an agent. The
// `ProfileRepository.create` floor refuses to mint a kind or role under it, so
// no door can forget D6. An approved proposal is materialised by the human who
// approves it, through a door that never enters this scope.

/** Machine-readable reason on the refusal. */
export const AGENT_KIND_REQUIRES_PROPOSAL =
  "AGENT_KIND_REQUIRES_PROPOSAL" as const;

export class AgentKindRequiresProposalError extends Error {
  readonly code = AGENT_KIND_REQUIRES_PROPOSAL;
  constructor(readonly slug: string) {
    super(
      `An agent cannot create the kind/role '${slug}' directly. Define it with ` +
        `synap_define_kind or synap_define_role (REST: POST /api/hub/profiles) — ` +
        `it is filed as a proposal — and retry once a person approves it.`
    );
    this.name = "AgentKindRequiresProposalError";
  }
}

/** Run `fn` with the acting agent recorded; a non-agent key enters no scope. */
export function runWithActingAgent<T>(
  agentUserId: string | undefined,
  fn: () => T
): T {
  return agentUserId
    ? runWithPatch({ actingAgentUserId: agentUserId }, fn)
    : fn();
}

/** The agent principal acting in this request, if any. */
export function getActingAgentUserId(): string | undefined {
  return storage.getStore()?.actingAgentUserId;
}

// ═══ Concern: DELEGATED TURN AGENT (D4) ═══════════════════════════════════════
//
// The agent THIS POD chose for an AI-service turn, read from the pod-signed
// delegation's `act.sub` (`authenticateIsDelegation`). It is NOT the acting
// agent above (entering it there would move every IS write onto another
// governance lane); it is only the proof that the IS may NAME this agent as
// the persona of its writes (`resolveActorId`). The pod picks that agent
// itself (`resolveIntelligenceService` → a house agent of the operator), so a
// house agent, which holds no key of its own, needs no act-as key either.

export interface DelegatedTurnAgent {
  /** The delegation's `sub`: who the turn runs as. */
  readonly operatorUserId: string;
  /** The delegation's `act.sub`: the agent the pod signed for the turn. */
  readonly agentUserId: string;
}

/** Run `fn` with the pod-signed turn agent recorded; no agent enters no scope. */
export function runWithDelegatedTurnAgent<T>(
  turn: { operatorUserId: string; agentUserId: string | null | undefined },
  fn: () => T
): T {
  return turn.agentUserId
    ? runWithPatch(
        {
          delegatedTurnAgent: {
            operatorUserId: turn.operatorUserId,
            agentUserId: turn.agentUserId,
          },
        },
        fn
      )
    : fn();
}

/** The agent the pod signed for this AI-service turn, if any. */
export function getDelegatedTurnAgent(): DelegatedTurnAgent | undefined {
  return storage.getStore()?.delegatedTurnAgent;
}

// ═══ Concern: TURN CONVERSATION ═══════════════════════════════════════════════
//
// The channel a pod-signed AI-service delegation was minted for (`channel_id`,
// `mintIsDelegationToken`): the conversation the turn answers in. A BOUNDED
// turn's grant names what the AI may read OF THE POD (`entity.*.read`, …),
// never the conversation it is answering, so the channel grant clause read
// that conversation as invisible (`Thread not found`, 2 Dec 2026). The read
// floor admits this ONE channel beside the grant (`grantReadPredicate`,
// `access/grant-read.ts`); the person's own channel floor still applies.
// Entered only by `authenticateIsDelegation`, never by an API key's door.

/** Run `fn` with the turn's own channel recorded; none enters no scope. */
export function runWithTurnChannel<T>(
  channelId: string | null | undefined,
  fn: () => T
): T {
  return channelId ? runWithPatch({ turnChannelId: channelId }, fn) : fn();
}

/** The channel this request's AI-service turn was signed for, if any. */
export function getTurnChannelId(): string | undefined {
  return storage.getStore()?.turnChannelId;
}

// ═══ Concern: TURN CALLER (decision 4) ════════════════════════════════════════
//
// The OUTSIDE AI that started this AI-service turn (an agent key on the Hub
// `/chat/turns` door), read from the pod-signed delegation's `caller_agent`.
// Governance inside the turn judges Synap AI; the write gate reads this to
// apply the outside AI's own write mode too, the stricter of the two
// (`outside-agent-write-mode.ts`). Entered only by `authenticateIsDelegation`.

/** Run `fn` with the turn's outside AI recorded; none enters no scope. */
export function runWithTurnCallerAgent<T>(
  agentUserId: string | null | undefined,
  fn: () => T
): T {
  return agentUserId
    ? runWithPatch({ turnCallerAgentUserId: agentUserId }, fn)
    : fn();
}

/** The outside AI that started this request's AI-service turn, if any. */
export function getTurnCallerAgentUserId(): string | undefined {
  return storage.getStore()?.turnCallerAgentUserId;
}

// ═══ Concern: KEY GRANT (W1) ══════════════════════════════════════════════════
//
// The grant bounding the calling API key. Read by the write gate
// (`checkPermissionOrPropose`) and the read floor (`scopedDb`). A key with no
// grant enters no scope; a revoked/expired grant arrives as deny-all.

/**
 * What ONE key may touch: the UNION of its active grant scopes. A request is
 * permitted when ANY scope permits it on its own — scopes never combine, so an
 * app approved for "create People in Sales" and "read Notes in Finance" holds
 * two scopes and can NOT create People in Finance (one flattened scope would
 * have been the cross product). Never empty: a revoked/expired grant arrives as
 * one deny-all scope (`permissions: []`).
 */
export interface KeyGrant {
  readonly scopes: readonly GrantScope[];
  /**
   * The APPLICATION this credential acts as (`grants.client_id` = the app's
   * `public_id`), or null for a bare key. Attribution, and never a widening:
   * the one place it is enforced TIGHTENS — an app's run of an outward verb
   * always proposes (`@synap/capability-gate`, decision 4A).
   */
  readonly clientId: string | null;
}

/** A key grant of exactly one scope. */
export function grantOfScope(
  scope: GrantScope,
  clientId: string | null = null
): KeyGrant {
  return { scopes: [scope], clientId };
}

/**
 * True only when EVERY scope is the explicit full-access `*` with NO space,
 * project or object limit — one narrower scope keeps the key fenced (fail
 * closed). A `*` pinned to a workspace used to count as full access here
 * (permissions only), which let it skip the whole scoped-key fence (S1).
 */
export function isFullAccessGrant(grant: KeyGrant): boolean {
  return (
    grant.scopes.length > 0 &&
    grant.scopes.every(
      (s) => s.permissions.includes("*") && !isNarrowedScope(s)
    )
  );
}

/** Run `fn` with the calling key's grant recorded; no grant enters no scope. */
export function runWithGrant<T>(
  grant: KeyGrant | null | undefined,
  fn: () => T
): T {
  return grant ? runWithPatch({ grant }, fn) : fn();
}

/**
 * Run `fn` with NO key grant in force, the rest of the request context kept
 * (acting agent, calling key...). For a VERDICT about the person, never for a
 * read whose rows are returned: the review ladder's session rung asks whether
 * the PERSON may read the proposal's session (founder, 9 Nov 2026), while the
 * key's own reach stays bounded by its decide fence and by every read door.
 */
export function runWithoutGrant<T>(fn: () => T): T {
  return getRequestGrant() ? runWithPatch({ grant: undefined }, fn) : fn();
}

/** The grant bounding the calling key, if any. */
export function getRequestGrant(): KeyGrant | undefined {
  return storage.getStore()?.grant;
}

// ═══ Concern: PERSON GRANT (team roles, 0597) ═════════════════════════════════
//
// What the request's PERSON reads, from the team roles they hold (design: pod
// document 0c7c93e2, step 3). Built ONCE at the request's entry door
// (`api/access/person-grant.ts`) and read only by the read clause
// (`grantReadPredicate`), which ANDs it with any key grant: an agent reads
// key grant ∩ its person's person grant ∩ the floor. It narrows READS only:
// the write gate and the door fences read the key grant alone.
//
// ABSENT when every role the person holds is a system row (Owner, Admin,
// Editor, Viewer, Member): no behaviour change for a pod without team roles.

/**
 * A person's reads as a grant: one scope per place a role is held at (a space
 * role → that space; the pod role → the pod place and every space without a
 * seat of its own; a project role → that project), each with the role's
 * permissions (a system row: `*`, it narrows nothing). `podPermissions` answer
 * for a table with no place column (preferences, personalities…): the role
 * held at the pod decides there.
 */
export interface PersonGrant {
  /** The person the grant was built for (`membershipHolderIds` resolved). */
  readonly personId: string;
  readonly grant: KeyGrant;
  readonly podPermissions: readonly string[];
  /**
   * Set when `podPermissions` is not a role chosen on their pod seat but the
   * narrowest of the roles chosen on their space seats: the names of those
   * roles. What they own or were given by name in no space stays readable.
   */
  readonly podFollowsSeats?: readonly string[];
  /** With `podFollowsSeats`: what a record in NO space reads with. */
  readonly noSpacePermissions?: readonly string[];
  /** The spaces where they hold a seat; the pod's role answers in any other. */
  readonly seatedSpaceIds?: readonly string[];
  /**
   * Their GUEST seats on projects, apart: one answers only for a row in a place
   * where they hold no other seat, never in front of a space's or the pod's.
   */
  readonly guestScopes?: readonly GrantScope[];
  /** The spaces they own: no role limits them on what sits there. */
  readonly ownedSpaceIds?: readonly string[];
}

/**
 * Run `fn` with the person's grant recorded. `null` (only system roles) still
 * records WHO was asked, so a nested door for the same person reads no twice.
 */
export function runWithPersonGrant<T>(
  personId: string,
  personGrant: PersonGrant | null,
  fn: () => T
): T {
  return runWithPatch(
    {
      personGrantOf: personId,
      personGrantHeld: {
        personId,
        grant: personGrant ?? undefined,
        outer: storage.getStore()?.personGrantHeld,
      },
    },
    fn
  );
}

/** One entry's grant: whose it is, and the entry it was made in. */
interface HeldPersonGrant {
  readonly personId: string;
  grant: PersonGrant | undefined;
  readonly outer: HeldPersonGrant | undefined;
}

/** The person grant in force, if any. */
export function getRequestPersonGrant(): PersonGrant | undefined {
  return storage.getStore()?.personGrantHeld?.grant;
}

/**
 * The entries in force, nearest first: whose grant each holds. A role that
 * changed in the request replaces them (`renewPersonGrants`), so what is read
 * after it follows the new role.
 */
export function heldPersonGrants(): HeldPersonGrant[] {
  const out: HeldPersonGrant[] = [];
  for (let held = storage.getStore()?.personGrantHeld; held; held = held.outer)
    out.push(held);
  return out;
}

/**
 * ONE read of a person's roles for one request: the procedures of a batch
 * share the request object and so the read. Keyed by that object and the
 * person: nothing outlives the request and nothing crosses people. A failed
 * read is dropped, so it is asked again.
 *
 * `rolesEpoch` counts role changes made by THIS process (`renewPersonGrants`):
 * an entry read before one is read again, so a role changed in a batch counts
 * for what comes after it. A change made by another process is seen at the next
 * request, which is all a per-request read ever promised. Nothing longer lived
 * than a request may use this: a live message asks anew for each message.
 */
const readInRequest = new WeakMap<
  object,
  Map<string, { epoch: number; read: Promise<unknown> }>
>();
let rolesEpoch = 0;

export function personRolesChanged(): void {
  rolesEpoch += 1;
}

export function sharedInRequest<T>(
  request: object,
  personId: string,
  read: () => Promise<T>
): Promise<T> {
  let people = readInRequest.get(request);
  if (!people) readInRequest.set(request, (people = new Map()));
  const held = people.get(personId);
  if (held && held.epoch === rolesEpoch) return held.read as Promise<T>;
  const entry = { epoch: rolesEpoch, read: read() };
  people.set(personId, entry);
  entry.read.catch(() => {
    if (people.get(personId) === entry) people.delete(personId);
  });
  return entry.read as Promise<T>;
}

/** The person the request's person grant was already built for, if any. */
export function personGrantBuiltFor(): string | undefined {
  return storage.getStore()?.personGrantOf;
}

// ═══ Concern: HIDDEN FIELDS (team roles, 0597, step 5) ════════════════════════
//
// The fields a person's team roles never let them see (`grant_roles.cannot_see`,
// `<kind>.<field>`), per place, the nearest seat winning. Built ONCE beside the
// person grant (`withPersonGrantOf`), read by the one masking door
// (`maskFields`, `utils/hidden-fields.ts`) at every answer's exit, and by the
// refusals (filter, sort, group, sum, write on a hidden field). ABSENT when no
// role the person holds hides anything: no behaviour change.

/** What a person never sees, by the place a record sits at. */
export interface ViewerMask {
  readonly personId: string;
  /** Hidden at the pod seat: records in no space, and spaces with no seat of their own. */
  readonly pod: ReadonlySet<string>;
  /** Every space the person holds a seat of their own in, and what it hides (maybe nothing). */
  readonly spaces: ReadonlyMap<string, ReadonlySet<string>>;
  /** Every project seat, and what it hides (maybe nothing). */
  readonly projects: ReadonlyMap<string, ReadonlySet<string>>;
  /** Every `kind.field` any of their seats hides: the refusals' set. */
  readonly any: ReadonlySet<string>;
}

/** Run `fn` with the person's viewer mask recorded (null: nothing hidden). */
export function runWithViewerMask<T>(
  viewerMask: ViewerMask | null,
  fn: () => T
): T {
  return runWithPatch({ viewerMask: viewerMask ?? undefined }, fn);
}

/** The viewer mask in force, if any. */
export function getRequestViewerMask(): ViewerMask | undefined {
  return storage.getStore()?.viewerMask;
}

/**
 * Run `fn` as an answer's EXIT: true when this is the outermost exit (it masks
 * the answer), false inside one already entered (a door called from within a
 * door, whose answer the outer exit masks: an inner read stays whole, so a
 * read-merge-write never drops a hidden value).
 */
export function runAsMaskExit<T>(fn: (outermost: boolean) => T): T {
  if (storage.getStore()?.maskExit) return fn(false);
  return runWithPatch({ maskExit: true }, () => fn(true));
}

// ═══ Concern: CALLING KEY (B7) ════════════════════════════════════════════════
//
// WHICH key filed a write. Every Claude Code conversation on one computer
// shares one agent user, so the agent user alone cannot tell two computers'
// work apart; the key can (one agent key per computer, `instance_id`). Entered
// at the two key-auth doors (MCP, Hub REST) for EVERY key — the IS's shared
// internal key too: recording it is true, it simply names no computer. Read
// by the proposal insert doors (`callingKeyAttribution`) and by the B3
// "organising its own fresh work" predicate.

/** Run `fn` with the calling key recorded; no key enters no scope. */
export function runWithCallingKey<T>(
  apiKeyId: string | null | undefined,
  fn: () => T
): T {
  if (!apiKeyId) return fn();
  const slot = storage.getStore()?.usage;
  if (slot) slot.apiKeyId = apiKeyId;
  return runWithPatch({ apiKeyId }, fn);
}

/** The `api_keys.id` this request authenticated with, if a key-auth door set one. */
export function getRequestApiKeyId(): string | undefined {
  return storage.getStore()?.apiKeyId;
}

/**
 * `{ apiKeyId }` to spread onto a `proposals` insert — the ONE way a proposal
 * row records its calling key (column 0346). `{}` outside a key request (a
 * person in the app, a background job), so the column stays NULL there.
 * Every proposal insert door spreads it; a tripwire
 * (`proposal-insert-key-attribution.tripwire.test.ts`) fails on one that
 * does not.
 */
export function callingKeyAttribution(): { apiKeyId?: string } {
  const apiKeyId = getRequestApiKeyId();
  return apiKeyId ? { apiKeyId } : {};
}

// ═══ Concern: BOUNDING KEY (delegated turns) ═════════════════════════════════
//
// A pod-signed AI-service turn authenticates with no key, yet ONE key's grant
// bounds it: the one the person set on their Synap AI. A refusal inside the turn
// files its access request on THAT key. Deliberately NOT the calling key above,
// which drives attribution and own-work checks: nothing but the refusal and the
// permission question reads this.

export interface BoundingKey {
  /** `api_keys.id` of the key that holds the grant. */
  readonly keyId: string;
  /**
   * What that grant holds. An outside AI's turn is bounded by TWO grants: a
   * permission this one holds was refused by the other, and is never asked here.
   */
  readonly permissions: readonly string[];
}

/** Run `fn` with the turn's bounding key recorded; none enters no scope. */
export function runWithBoundingKey<T>(
  boundingKey: BoundingKey | null | undefined,
  fn: () => T
): T {
  return boundingKey ? runWithPatch({ boundingKey }, fn) : fn();
}

/** Run `fn` with no bounding key: a dry run records no refusal. */
export function runWithoutBoundingKey<T>(fn: () => T): T {
  return getBoundingKey() ? runWithPatch({ boundingKey: undefined }, fn) : fn();
}

/** The key whose grant bounds this delegated turn, if any. */
export function getBoundingKey(): BoundingKey | undefined {
  return storage.getStore()?.boundingKey;
}

/**
 * Whose access a question or a refusal of this request is about: the calling
 * key, else the key bounding a delegated turn.
 */
export function getAskingApiKeyId(): string | undefined {
  return getRequestApiKeyId() ?? getBoundingKey()?.keyId;
}

// ═══ Concern: DERIVED SESSION (A1) ════════════════════════════════════════════
//
// The MCP adapter GUESSES a session when the caller names none (the newest open
// work session). The guess still GROUPS the write, but must never place it into
// a project — `belongs_to_project` widens access. The adapter enters this scope
// ONLY for a derived attribution.

/**
 * HOW a write's `sessionId` was arrived at.
 * - `"explicit"`: the caller NAMED it (an ownership-checked handle, a proposal's
 *   own session, a parent session, or the ONE open session this MCP client
 *   started itself). It may place the write into its project.
 * - `"derived"`: a door PICKED it — the MCP adapter's newest-session guess, or a
 *   session the permission gate minted/reused. It groups the write, and
 *   contributes NOTHING to project placement.
 * Omitted = decided by {@link isDerivedSession}.
 */
export type SessionSource = "explicit" | "derived";

/**
 * Run `fn` with `sessionId` recorded as the request's GUESSED session. Pass
 * `receipt` when it is the client's auto-opened receipt (its project), so the
 * gate can file a write of another project under that project's receipt.
 */
export function runWithDerivedSession<T>(
  sessionId: string,
  fn: () => T,
  receipt?: { projectId: string | null },
  /** It is the session of the run this call comes from. */
  run = false
): T {
  return runWithPatch(
    {
      derivedSessionId: sessionId,
      derivedReceiptProjectId: receipt ? receipt.projectId : undefined,
      derivedRunSession: run,
    },
    fn
  );
}

/** Is this the session of the run the call comes from (never a guess)? */
export function isRunSession(sessionId: string | null | undefined): boolean {
  const store = storage.getStore();
  return (
    !!sessionId &&
    store?.derivedSessionId === sessionId &&
    store.derivedRunSession === true
  );
}

/** Run `fn` with the space the door filled in from the connection. */
export function runWithConnectionSpace<T>(spaceId: string, fn: () => T): T {
  return runWithPatch({ connectionSpaceId: spaceId }, fn);
}

/** That space, when the call itself named none. */
export function getConnectionSpaceId(): string | undefined {
  return storage.getStore()?.connectionSpaceId;
}

/**
 * The project of the request's derived RECEIPT when `sessionId` is that
 * receipt and the door derived it (not named); `undefined` otherwise — a named
 * session, a started one, or a different id are never re-keyed.
 */
export function derivedReceiptProjectFor(
  sessionId: string | null | undefined
): string | null | undefined {
  const store = storage.getStore();
  if (!sessionId || store?.derivedSessionId !== sessionId) return undefined;
  return store.derivedReceiptProjectId;
}

/** The session id the MCP door derived for this request, if any. */
export function getDerivedSessionId(): string | undefined {
  return storage.getStore()?.derivedSessionId;
}

// ═══ Concern: NAMED SESSION (plan a640c5bb) ═══════════════════════════════
//
// The session the caller NAMED (MCP `sessionId` arg, Hub `X-Session-Id`),
// ownership-checked at the door and entered here ONCE. The governance gate reads
// it when its own `sessionId` argument is absent: most write doors never forward
// `ctx.sessionId` to the gate, which then filed the write into the client's
// newest session, not the one named (ticket 4bc6b9f4). A door that files a
// write elsewhere on purpose passes its own `sessionId`, which still wins.

/** Run `fn` with `sessionId` recorded as the session the caller named. */
export function runWithNamedSession<T>(sessionId: string, fn: () => T): T {
  return runWithPatch({ namedSessionId: sessionId }, fn);
}

/** The session the caller named at the door for this request, if any. */
export function getNamedSessionId(): string | undefined {
  return storage.getStore()?.namedSessionId;
}

/**
 * THE rule for whether a write's session is derived. An explicit
 * `sessionSource` always wins; otherwise the session is derived exactly when it
 * IS the id the MCP door guessed for this request. Keyed on the exact id, so a
 * different session named inside the same request is untouched.
 */
export function isDerivedSession(
  sessionId: string | null | undefined,
  sessionSource: SessionSource | undefined
): boolean {
  if (sessionSource !== undefined) return sessionSource === "derived";
  return !!sessionId && sessionId === getDerivedSessionId();
}

// ═══ Concern: CALLING CLIENT (C1) — the CONVERSATION, not the key ════════════
//
// Session-first attribution groups a client's writes into ITS session — never
// into the newest session another client (or the person) opened. "Client" is
// the CONVERSATION: every Claude Code tab on this machine authenticates with
// the SAME `synap init` agent key, so a key-only client poured N concurrent
// conversations into one session and one shared project focus (live: session
// 670f401a, 2026-09-28). Entered at the key-auth doors; read by the session
// resolver, the receipt packager and the focus door several layers below.
//
// The IS (`is_internal` key, or the pod-signed delegation) is ONE client for
// every channel, so its key alone is never a client: that would pour all of
// the IS's conversations into one session. A channel turn groups by its
// channel (`actingChannelId`, `channel:<id>`). A NON-channel IS run (a skill,
// an automation step, a scan) names itself with `X-Synap-Conversation:
// is:<runId>` (W-A4) and is its own client, `is:<id>|conv:is:<runId>` —
// never the `agent:<id>` fallback every keyless IS write used to pool on.

/** Separator between the key and the conversation inside a client key. */
const CONVERSATION_SEP = "|conv:";

/**
 * Separator between a client and the per-call RUN a door minted for a request
 * that named no conversation (D1, founder 2026-10-23: one receipt session per
 * run; a routine never borrows another run's session). Deliberately NOT
 * `|conv:call:`: a call is one run, but nothing a later request can name, so
 * it is never a runner (`parseRunnerClientKey`) and never reopenable
 * (`conversationOfClientKey`). Its continuity is the `sessionId` handle the
 * write reply hands back (`attribution.filed.handle`).
 */
const CALL_SEP = "|call:";

/** A fresh per-call run of `client` (`key:<id>`, `agent:<id>`). */
export function perCallClientKey(client: string): string {
  return `${client}${CALL_SEP}${randomUUID()}`;
}

/**
 * Whether a client key is a per-call run (`…|call:<uuid>`): ONE run, so it
 * scopes like a conversation, but it carries no conversation a later request
 * shares — so nothing per-conversation (focus, the unclaimed-session guess)
 * may key on it.
 */
export function isPerCallClientKey(clientKey: string): boolean {
  return clientKey.includes(CALL_SEP);
}

/**
 * A client-supplied conversation id, or undefined when unusable. The MCP
 * transport id is visible ASCII (0x21–0x7E) by spec; the cap keeps a hostile
 * value out of JSONB keys and lock names.
 */
export function normalizeConversationId(
  raw: string | null | undefined
): string | undefined {
  const v = raw?.trim();
  return v && v.length <= 128 && /^[\x21-\x7E]+$/.test(v) ? v : undefined;
}

/**
 * THE client-identity resolver — every key-auth door (MCP, Hub REST) calls it.
 * Precedence:
 *   1. `is_internal` key (the IS) ⇒ `is:<id>|conv:<run>` when the IS named a
 *      run (W-A4, see above), else undefined (it groups by channel). Never a
 *      per-call run, and never `key:` — that prefix means an EXTERNAL client
 *      (`playbook-run-reaper`, `own-fresh-work`, `parseRunnerClientKey`).
 *   2. a conversation id ⇒ `key:<id>|conv:<conversationId>` — CONVERSATION
 *      scope. The client's OWN id when it names one (`X-Synap-Conversation`,
 *      e.g. `claude-code:<uuid>` from the CLI and its stdio MCP bridge — see
 *      `CONVERSATION_HEADER`; or `_meta["live.synap/conversation"]`), else on
 *      MCP the Streamable-HTTP `Mcp-Session-Id` the pod mints at `initialize`
 *      and the client echoes on every request (`requestConversationId`).
 *   3. otherwise ⇒ `key:<id>|call:<uuid>` — a per-call RUN minted here (D1):
 *      this request is its own run, with its own receipt. Two routines on one
 *      key in the same minute (live 2026-10-23) never share a session. It used
 *      to be `key:<id>` (option A), which pooled every such run on the key.
 * MCP and Hub REST share the value, so one conversation is one client on both.
 */
export function clientKeyForApiKey(
  key: { id: string; keyType?: string | null },
  conversationId?: string | null
): string | undefined {
  const conv = normalizeConversationId(conversationId);
  if (key.keyType === "is_internal")
    return conv ? `is:${key.id}${CONVERSATION_SEP}${conv}` : undefined;
  return conv
    ? `key:${key.id}${CONVERSATION_SEP}${conv}`
    : perCallClientKey(`key:${key.id}`);
}

/**
 * Whether a client key identifies ONE conversation or run (`…|conv:…`, a
 * per-call run `…|call:…`, or an IS `channel:` — a channel is a conversation)
 * or only a KEY/agent shared by every run on it (`agent:<id>`, the jobs'
 * fallback, and legacy `key:<id>` rows). Key scope is option A.
 */
export function clientKeyScope(clientKey: string): "conversation" | "key" {
  return clientKey.includes(CONVERSATION_SEP) ||
    isPerCallClientKey(clientKey) ||
    clientKey.startsWith("channel:")
    ? "conversation"
    : "key";
}

/**
 * The headers a LOCAL agent's client sends to name its own conversation — the
 * one a person can reopen (`claude --resume <id>`), unlike the `Mcp-Session-Id`
 * the pod mints. Value `<harness>:<id>`, e.g. `claude-code:<uuid>`; read by
 * BOTH key-auth doors (MCP, Hub REST) as the conversation half of the client
 * key, so every session that stamps `metadata.clientKey` carries it. Sent by
 * the CLI and its stdio MCP bridge from `CLAUDE_CODE_SESSION_ID`. A hosted
 * chat app (claude.ai, ChatGPT) sends neither: it never exposes its own id.
 */
export const CONVERSATION_HEADER = "x-synap-conversation";
/** Where that conversation runs (its working directory). Display only. */
export const CONVERSATION_CWD_HEADER = "x-synap-conversation-cwd";

/**
 * The same two facts as MCP request metadata (`params._meta`), reverse-DNS
 * vendor keys (`io.modelcontextprotocol/` is reserved). Set by our own stdio
 * bridge on every forwarded request, and by any client that cannot set
 * headers. MCP 2026-07-28 removes `Mcp-Session-Id`; these survive it.
 */
export const CONVERSATION_META_KEY = "live.synap/conversation";
export const CONVERSATION_CWD_META_KEY = "live.synap/conversationCwd";

/**
 * The conversation id for a request, first usable of:
 *   1. the client's OWN id in the `X-Synap-Conversation` header — set by our
 *      own transport code, so it wins when both are sent and differ;
 *   2. `_meta["live.synap/conversation"]` on the MCP request;
 *   3. the transport id (MCP `Mcp-Session-Id`, until 2026-07-28).
 * None ⇒ undefined, and `clientKeyForApiKey` mints a per-call run.
 */
export function requestConversationId(
  namedByClient: string | null | undefined,
  namedInMeta?: string | null,
  transportId?: string | null
): string | undefined {
  return (
    normalizeConversationId(namedByClient) ??
    normalizeConversationId(namedInMeta) ??
    normalizeConversationId(transportId)
  );
}

/** A client-supplied cwd, or undefined when unusable (display only, capped). */
export function normalizeConversationCwd(
  raw: string | null | undefined
): string | undefined {
  const v = raw?.trim();
  // eslint-disable-next-line no-control-regex
  return v && v.length <= 1024 && !/[\x00-\x1F\x7F]/.test(v) ? v : undefined;
}

/**
 * Which OS process of a conversation is calling: `<host>:<pid>:<startedAtMs>`.
 * Two live copies of ONE conversation (the same Claude Code session resumed
 * twice) share a client key; this is what tells them apart (0373). Header
 * `X-Synap-Process`, or `_meta["live.synap/process"]`. Telemetry: it never
 * enters the client key, so no session, focus or resume derivation changes.
 */
export const PROCESS_HEADER = "x-synap-process";
export const PROCESS_META_KEY = "live.synap/process";

export interface ProcessIdentity {
  /** The normalised wire value (host lower-cased) — the runner's identity. */
  key: string;
  host: string;
  pid: number;
  /** When the process started. Two copies of a pid on one host differ by it. */
  startedAt: Date;
}

const PROCESS_RE = /^([A-Za-z0-9._-]{1,255}):(\d{1,10}):(\d{10,14})$/;

/** A client-supplied process identity, or undefined when unusable. */
export function parseProcessIdentity(
  raw: string | null | undefined
): ProcessIdentity | undefined {
  const m = PROCESS_RE.exec(raw?.trim() ?? "");
  if (!m) return undefined;
  const startedAt = new Date(Number(m[3]));
  if (Number.isNaN(startedAt.getTime())) return undefined;
  const host = m[1]!.toLowerCase();
  return {
    key: `${host}:${Number(m[2])}:${m[3]}`,
    host,
    pid: Number(m[2]),
    startedAt,
  };
}

/**
 * What a runner (a conversation's process) says it is doing (0384), sent by
 * any harness adapter on any key-auth call: header `X-Synap-Runner-State`, or
 * `_meta["live.synap/runnerState"]` for an MCP client that cannot set headers.
 * `ended` is for a harness that knows its conversation stopped; one that just
 * stops calling leaves the runner live window instead. Telemetry: recorded on
 * that runner's `session_runners` rows, never on the client key.
 */
export const RUNNER_STATE_HEADER = "x-synap-runner-state";
export const RUNNER_STATE_META_KEY = "live.synap/runnerState";
// The words and their one order live in `@synap-core/types/units`
// (`runner-state.ts`): busy, idle, needs_permission, needs_answer, ended.
export { RUNNER_STATES, type RunnerState };

export interface RunnerStateReport {
  state: RunnerState;
  /** When the pod read the report — the order between two reports. */
  reportedAt: Date;
}

/** A client-supplied runner state, or undefined when it names none we know. */
export function parseRunnerState(
  raw: string | null | undefined
): RunnerState | undefined {
  const v = raw?.trim().toLowerCase();
  return RUNNER_STATES.find((s) => s === v);
}

/**
 * Run `fn` with the calling client recorded; `undefined` enters no scope. The
 * cwd, the process and the runner state ride only with a client key: they
 * describe that client's conversation.
 */
export function runWithClientKey<T>(
  clientKey: string | undefined,
  fn: () => T,
  conversationCwd?: string | null,
  processIdentity?: string | null,
  runnerState?: string | null
): T {
  if (!clientKey) return fn();
  const slot = storage.getStore()?.usage;
  if (slot) slot.clientKey = clientKey;
  const cwd = normalizeConversationCwd(conversationCwd);
  const process = parseProcessIdentity(processIdentity);
  const state = parseRunnerState(runnerState);
  return runWithPatch(
    {
      clientKey,
      ...(cwd ? { conversationCwd: cwd } : {}),
      ...(process ? { process } : {}),
      ...(state ? { runnerState: { state, reportedAt: new Date() } } : {}),
    },
    fn
  );
}

/** The calling client's key for this request, if a key-auth door set one. */
export function getRequestClientKey(): string | undefined {
  return storage.getStore()?.clientKey;
}

/** The calling conversation's cwd, when its client named one. */
export function getRequestConversationCwd(): string | undefined {
  return storage.getStore()?.conversationCwd;
}

/** The calling OS process, when its client named one (0373). */
export function getRequestProcess(): ProcessIdentity | undefined {
  return storage.getStore()?.process;
}

/** What the calling runner says it is doing, when its client named it (0384). */
export function getRequestRunnerState(): RunnerStateReport | undefined {
  return storage.getStore()?.runnerState;
}

/**
 * `{ conversationCwd }` to stamp on a session bound to `clientKey` — only when
 * that key IS this request's client (the cwd describes the caller's
 * conversation, never a client key a caller passed in for someone else).
 */
export function conversationCwdPatch(clientKey: string | null | undefined): {
  conversationCwd?: string;
} {
  const store = storage.getStore();
  return clientKey && store?.clientKey === clientKey && store.conversationCwd
    ? { conversationCwd: store.conversationCwd }
    : {};
}

// ═══ Concern: REPORTED MODEL (0389) ═══════════════════════════════════════════
//
// The model a run uses and the provider serving it (decision 5e7c77dc): facts
// the client CLAIMS on any key-auth call, never identity. Header
// `X-Synap-Model` / `X-Synap-Model-Provider`, or `_meta["live.synap/model"]` /
// `_meta["live.synap/modelProvider"]` for an MCP client that cannot set
// headers. Parsed by the ONE rule in `@synap-core/types/agents`
// (`model-providers.ts`): a junk model is dropped, an unlisted provider reads
// `other`, nothing sent reads unknown. Stamped on every event the request
// appends (`EventRepository.append`, {@link reportedModelColumns}) and on the
// calling runner's `session_runners` row.

export const MODEL_HEADER = "x-synap-model";
export const MODEL_PROVIDER_HEADER = "x-synap-model-provider";
export const MODEL_META_KEY = "live.synap/model";
export const MODEL_PROVIDER_META_KEY = "live.synap/modelProvider";

export interface ReportedModel {
  model?: string;
  provider?: ModelProviderSlug;
}

/** Run `fn` with what the client reported; nothing usable enters no scope. */
export function runWithReportedModel<T>(
  rawModel: string | null | undefined,
  rawProvider: string | null | undefined,
  fn: () => T
): T {
  const model = parseReportedModel(rawModel);
  const provider = parseModelProvider(rawProvider);
  if (!model && !provider) return fn();
  return runWithPatch(
    {
      reportedModel: {
        ...(model ? { model } : {}),
        ...(provider ? { provider } : {}),
      },
    },
    fn
  );
}

/** What the calling client says it runs on, when it said anything. */
export function getRequestReportedModel(): ReportedModel | undefined {
  return storage.getStore()?.reportedModel;
}

/**
 * The `model` / `provider` columns an event is stored with. An event that
 * carries its own (a Hub agent run, a metered capability run, whose provider
 * is the capability's) keeps its own pair whole; any other takes what the
 * request's client reported; else both stay null.
 */
export function reportedModelColumns(own: {
  model?: string | null;
  provider?: string | null;
}): { model: string | null; provider: string | null } {
  if (own.model || own.provider) {
    return { model: own.model ?? null, provider: own.provider ?? null };
  }
  const reported = getRequestReportedModel();
  return {
    model: reported?.model ?? null,
    provider: reported?.provider ?? null,
  };
}

// ═══ Concern: RUN REPORT (0497) ══════════════════════════════════════════════
//
// What a worker's run says about itself on any key-auth call, parsed HERE once
// for both doors (MCP and Hub REST). Header names are case-insensitive (the
// doors read them through Hono). Telemetry: recorded on the run's
// `session_runners` rows (`services/focus-sessions/session-runners.ts`) and
// read by the served stamp (`worker-served.ts`); it never enters the client key.
//
//   X-Synap-Session      the focus session the run works (its MCP config)
//   X-Synap-Running      the worker's poll: every live run's X-Synap-Process
//   X-Synap-Run-Exit     the run's exit code, or its signal name (with `ended`)
//   X-Synap-Run-Verdict  done | blocked | failed (with `ended`)
//   X-Synap-Run-Reason   why, with the verdict: percent-encoded UTF-8, one
//                        line, at most 300 characters once decoded (0537)
//   X-Synap-Runner       `<program>/<version>`: which program launched it
//   X-Synap-Runner-Mode  `once`: a one-shot worker, which never stamps the
//                        agent's served time

export const SESSION_HEADER = "x-synap-session";
export const RUNNING_HEADER = "x-synap-running";
export const RUN_EXIT_HEADER = "x-synap-run-exit";
export const RUN_VERDICT_HEADER = "x-synap-run-verdict";
export const RUN_REASON_HEADER = "x-synap-run-reason";
export const RUNNER_PROGRAM_HEADER = "x-synap-runner";
export const RUNNER_MODE_HEADER = "x-synap-runner-mode";

/** The most processes one poll may name (a worker runs a handful at most). */
export const RUNNING_MAX = 32;

/** The program half of `X-Synap-Runner`, as a launcher (`RUN_LAUNCHERS`). */
const LAUNCHER_OF: Readonly<Record<string, RunLauncher>> = {
  "synap-worker": "worker",
  "synap-waker": "waker",
  "synap-bridge": "bridge",
};

/** The longest run reason kept, in characters (the CLI sends at most this). */
export const RUN_REASON_MAX = 300;

/**
 * A run's reason as the pod keeps it: the header value percent-decoded (UTF-8),
 * control characters and runs of whitespace made one space, cut to
 * {@link RUN_REASON_MAX} characters (whole code points). `undefined` for an
 * empty value or one that does not decode (a lone `%`, bytes that are not UTF-8).
 */
export function parseRunReason(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return undefined;
  }
  const line = decoded
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1F\x7F-\x9F\u2028\u2029]+/g, " ")
    // Invisible marks that could reorder or hide what a person reads (bidi
    // overrides and isolates, zero-width space, direction marks, BOM). The
    // joiners U+200C/U+200D stay: scripts and emoji sequences need them.
    .replace(/[\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const cut = Array.from(line).slice(0, RUN_REASON_MAX).join("").trim();
  return cut || undefined;
}

/** An exit code (`0`, `137`, `-1`) or a signal name (`SIGTERM`). */
const EXIT_RE = /^(?:-?\d{1,5}|SIG[A-Z0-9]{2,12})$/;

export interface RunReport {
  /** The session the run works (`X-Synap-Session`), a uuid. */
  sessionId?: string;
  /** The live runs a worker's poll names (`X-Synap-Running`), normalised process keys. */
  running?: string[];
  /** How the run's process ended (`X-Synap-Run-Exit`). */
  exitCode?: string;
  /** The run's verdict (`X-Synap-Run-Verdict`). */
  verdict?: RunVerdict;
  /** Why, with the verdict (`X-Synap-Run-Reason`, 0537): kept only with a verdict. */
  reason?: string;
  /** The program that launched it (`X-Synap-Runner`). */
  launchedBy?: RunLauncher;
  /** A one-shot worker (`X-Synap-Runner-Mode: once`). */
  once?: boolean;
}

/**
 * The run report in a request's headers, or undefined when it says nothing
 * usable. `read` returns one header's value (any case of its name). A value
 * that does not parse is dropped, never stored.
 */
export function parseRunReport(
  read: (name: string) => string | null | undefined
): RunReport | undefined {
  const clean = (name: string) => {
    const v = read(name)?.trim();
    // eslint-disable-next-line no-control-regex
    return v && v.length <= 2048 && !/[\x00-\x1F\x7F]/.test(v) ? v : "";
  };
  const session = clean(SESSION_HEADER);
  const running = [
    ...new Set(
      clean(RUNNING_HEADER)
        .split(",")
        .map((p) => parseProcessIdentity(p)?.key)
        .filter((k): k is string => !!k)
    ),
  ].slice(0, RUNNING_MAX);
  const exit = clean(RUN_EXIT_HEADER);
  const verdict = RUN_VERDICTS.find(
    (v) => v === clean(RUN_VERDICT_HEADER).toLowerCase()
  );
  const reason = verdict ? parseRunReason(clean(RUN_REASON_HEADER)) : undefined;
  const program = clean(RUNNER_PROGRAM_HEADER).split("/")[0] ?? "";
  const launchedBy = Object.hasOwn(LAUNCHER_OF, program)
    ? LAUNCHER_OF[program]
    : undefined;
  const once = clean(RUNNER_MODE_HEADER).toLowerCase() === "once";
  const report: RunReport = {
    ...(isUuid(session) ? { sessionId: session.toLowerCase() } : {}),
    ...(running.length > 0 ? { running } : {}),
    ...(EXIT_RE.test(exit) ? { exitCode: exit } : {}),
    ...(verdict ? { verdict } : {}),
    ...(reason ? { reason } : {}),
    ...(launchedBy ? { launchedBy } : {}),
    ...(once ? { once: true } : {}),
  };
  return Object.keys(report).length > 0 ? report : undefined;
}

/** Run `fn` with the request's run report; nothing usable enters no scope. */
export function runWithRunReport<T>(
  read: (name: string) => string | null | undefined,
  fn: () => T
): T {
  const runReport = parseRunReport(read);
  return runReport ? runWithPatch({ runReport }, fn) : fn();
}

/** What the calling run says about itself, when it said anything (0497). */
export function getRequestRunReport(): RunReport | undefined {
  return storage.getStore()?.runReport;
}

// ═══ Concern: WHERE THE WRITES LANDED (B4 2026-10-21) ═════════════════════════
//
// The MCP door answers every write with the session it was filed under (id +
// name), and a topic hint when it differs from the write's project. The door
// cannot know that up front: a receipt is chosen per write at the governance
// gate, by (client, project). So the gate RECORDS each filing here and the door
// reads the ledger after the handler ran — the reply names what actually
// landed, never a guess made before it.

/** One filing: the session a write was filed under, and the write's project. */
export interface WriteSessionFiling {
  readonly sessionId: string;
  /** The write's own project (explicit, else the conversation's focus); null = none. */
  readonly projectId: string | null;
}

/**
 * One PENDING proposal this request filed (or was handed back as the identical
 * one already pending), and the session its row names. Read by the MCP door to
 * hand the agent ONE review link for its pending set (`reviewSetUrl`).
 */
export interface FiledProposal {
  readonly id: string;
  readonly sessionId: string | null;
}

/** Mutable on purpose: one ledger per request, appended to by the gate. */
export interface WriteSessionLedger {
  readonly filings: WriteSessionFiling[];
  /** The pending proposals this request filed, in filing order, each once. */
  readonly proposals: FiledProposal[];
}

/** Run `fn` with an empty ledger the gate fills; read it with {@link getWriteSessionFilings}. */
export function runWithWriteSessionLedger<T>(fn: () => T): {
  ledger: WriteSessionLedger;
  result: T;
} {
  const ledger: WriteSessionLedger = { filings: [], proposals: [] };
  const result = runWithPatch({ writeSessions: ledger }, fn);
  return { ledger, result };
}

/**
 * Record that a write was filed under `sessionId`. A no-op outside a ledger
 * scope (every door but MCP), and each (session, project) pair once.
 */
export function recordWriteSessionFiling(
  sessionId: string | null | undefined,
  projectId: string | null | undefined
): void {
  const ledger = storage.getStore()?.writeSessions;
  if (!ledger || !sessionId) return;
  const project = projectId ?? null;
  if (
    ledger.filings.some(
      (f) => f.sessionId === sessionId && f.projectId === project
    )
  ) {
    return;
  }
  ledger.filings.push({ sessionId, projectId: project });
}

/**
 * Record that this request filed the pending proposal `id` (the insert door,
 * `insertPendingProposal`, calls it for a new row and for a dedup hit alike).
 * A no-op outside a ledger scope (every door but MCP), and each id once.
 */
export function recordFiledProposal(
  id: string,
  sessionId: string | null | undefined
): void {
  const ledger = storage.getStore()?.writeSessions;
  if (!ledger || ledger.proposals.some((p) => p.id === id)) return;
  ledger.proposals.push({ id, sessionId: sessionId ?? null });
}

// ═══ Concern: A FILING THAT REPLACES A FAILED PROPOSAL (plan 8032a127 D3) ════
//
// An agent that cannot repair a failed proposal (it did not author it: Ask AI
// wakes another agent) files the corrected request instead, and names the
// failed one (`supersedes`) so the person's queue keeps ONE request: the
// failed one ends `withdrawn` + `supersededBy` in the insert's transaction
// (`insertPendingProposal`). The door that knows the name (the MCP adapter)
// is far above the insert, and the request reaches it through any of ~10
// filing doors, so it travels here. Mutable on purpose: the FIRST pending row
// the request files claims it, and the door reads afterwards what happened:
// replaced, refused (the row was another request: nothing filed), or filed
// without ending it (`leftFailedNote` tells the two "not replaced" apart).

/** The failed proposal a request's filing replaces, and the row that did. */
export interface SupersedesSlot {
  readonly proposalId: string;
  /** The proposal that replaced it; null while the request filed none. */
  replacedBy: string | null;
  /** The first proposal the request filed under the slot, ended it or not. */
  filed: string | null;
  /** Why the insert door refused a filing under it (nothing was filed). */
  refused: string | null;
}

/** Run `fn` with a filing that replaces `proposalId`; read the slot after. */
export function runWithSupersedes<T>(
  proposalId: string,
  fn: () => T
): { slot: SupersedesSlot; result: T } {
  const slot: SupersedesSlot = {
    proposalId,
    replacedBy: null,
    filed: null,
    refused: null,
  };
  const result = runWithPatch({ supersedes: slot }, fn);
  return { slot, result };
}

/** The open slot of this request, unless a filing already claimed it. */
export function getOpenSupersedes(): SupersedesSlot | undefined {
  const slot = storage.getStore()?.supersedes;
  return slot && slot.replacedBy === null ? slot : undefined;
}

// ═══ Concern: HELD WRITES APPROVED (W-B1) ═════════════════════════════════════
//
// Past its daily write ceiling an agent's writes are HELD on one pack per UTC
// day. Approving the pack replays each kept write through its own door as the
// agent; the person has answered the ceiling for exactly those writes, so
// rung 2.56 must not hold them again. Every other rung still decides.

/** Run `fn` as the replay of the approved held-writes pack `proposalId`. */
export function runWithHeldWritesApproved<T>(
  proposalId: string,
  fn: () => T
): T {
  return runWithPatch({ heldWritesApprovedBy: proposalId }, fn);
}

/** The approved held-writes pack this write replays, if any. */
export function getHeldWritesApprovedBy(): string | undefined {
  return storage.getStore()?.heldWritesApprovedBy;
}

// ═══ Concern: NOTICES HELD UNTIL COMMIT ═══════════════════════════════════════
//
// A repository announces its write on the event bus (`emitCompleted`: the
// `events` row and the realtime, SSE and peer-sync hooks) and a role attach
// delivers the facts it owed (`insertOwingAttach`), each on its OWN
// connection. Inside a caller's transaction that is a notice for a row
// that may still roll back: a phantom. A door that runs repositories inside
// its transaction (a connection sync owes each write's event in it) opens this
// scope around the transaction: the notices are queued, dropped when the
// transaction throws, and delivered in order by `release` once it committed.
// Outside the scope a notice goes out at once, as before.

/** Mutable on purpose: the notices queued, in order, by the scope's writes. */
export interface HeldNotices {
  readonly queue: Array<() => Promise<unknown>>;
}

/**
 * Run the transaction `write` with its notices held; on success, `release`
 * delivers them (call it after the commit). A throw drops them and rethrows.
 */
export async function holdNoticesUntilCommit<T>(
  write: () => Promise<T>
): Promise<{ result: T; release: () => Promise<void> }> {
  const held: HeldNotices = { queue: [] };
  const result = await runWithPatch({ heldNotices: held }, write);
  return {
    result,
    release: async () => {
      // Each notice is delivered even when an earlier one fails; the first
      // failure is then thrown, as a notice sent at once would have been.
      let failure: { err: unknown } | null = null;
      for (const notice of held.queue.splice(0)) {
        try {
          await notice();
        } catch (err) {
          failure ??= { err };
        }
      }
      if (failure) throw failure.err;
    },
  };
}

/** Is a write's transaction holding its notices until the commit? */
export function holdsNotices(): boolean {
  return storage.getStore()?.heldNotices !== undefined;
}

/** Send `notice` now, or queue it while a write's transaction holds notices. */
export async function sendOrHoldNotice(
  notice: () => Promise<unknown>
): Promise<void> {
  const held = storage.getStore()?.heldNotices;
  if (held) held.queue.push(notice);
  else await notice();
}

// ═══ Concern: CLIENT NAME (K2 W3b) ═══════════════════════════════════════
//
// What the client says it is (`X-Synap-Client`), entered by the MCP door.
// `synap_standing` labels its served stamp with it. Self-declared: it names a
// delivery channel and nothing else, never an access decision.

/** Run `fn` with the client's own name recorded; an unusable value enters none. */
export function runWithClientName<T>(
  raw: string | null | undefined,
  fn: () => T
): T {
  const clientName = normalizeClient(raw);
  return clientName ? runWithPatch({ clientName }, fn) : fn();
}

/** The calling client's `<name>/<version>`, when it names itself. */
export function getRequestClientName(): string | undefined {
  return storage.getStore()?.clientName;
}
