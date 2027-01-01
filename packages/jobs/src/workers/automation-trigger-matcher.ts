/**
 * Automation Trigger Matcher Worker
 *
 * Matches incoming events against active automation triggers.
 * Creates automation_runs when a match is found and enqueues execution.
 *
 * Circular trigger prevention. The event carries its chain as THE cause
 * record (`cause`: a reaction's move, another automation's write), or, for
 * one release, the older `automationContext` of a job queued before R2
 * (`chainCauseOf`). The decisions are the ONE dispatcher's
 * (`decideDispatch`, `utils/reactions.ts`), shared with the reactions worker:
 * 1. If the next link would go deeper than MAX_AUTOMATION_CHAIN_DEPTH, skip
 *    all matching (the same gate a reaction's move takes)
 * 2. If the automation ID is already in its self-cycle list, skip
 * 3. If nothing caused the event, the chain starts here (a person's or an
 *    agent's own act)
 * Every run is started through the one starter (`utils/automation-start.ts`).
 */

import { createHash } from "node:crypto";
import {
  db,
  eq,
  and,
  or,
  inArray,
  drizzleSql,
  automations,
  entities,
  focusSessions,
  projectTracks,
  playbookAutomations,
  playbooks,
  skills,
  workspaceMembers,
  workspaces,
  BELONGS_TO_PROJECT,
  podVisibleWorkspaceWhere,
  sampleProjectIdsOfEntity,
  actorsOfSamePerson,
  personOfOwner,
  personsOfOwners,
  personalRequestOwner,
  podWideAutomationAnswersTo,
  membershipHolderIds,
  observationTrustClass,
  automationOwnerHasSpaceAccess,
  pauseAutomationOwnerLeftSpace,
} from "@synap/database";
import type { AutomationTriggerConfig } from "@synap/database";
import { matchMessageShape, type MessageEnvelope } from "@synap/database";
import {
  canUserSeeChannel,
  channelsEverybodyReads,
  everybodyReadsClause,
  peopleReadingSpace,
  readableObjectIds,
  type ReadFloorType,
} from "@synap/database/channel-visibility";
import { tellLeftOut } from "../utils/left-out-conversations.js";
import { MESSAGE_ALIAS_PATTERNS } from "@synap-core/types";
import { evaluateTriggerFilterValue } from "@synap-core/types/automations/filter-operators";
import {
  DEFAULT_AUTOMATION_READ_SCOPE,
  readAutomationAudience,
  readAutomationReadScope,
  readTriggerRecordClause,
  readWebhookFilter,
  webhookActionOf,
  webhookDeliveryMatches,
  type AutomationReadScope,
} from "@synap-core/types/automations";
import {
  chainCauseOf,
  type AutomationChainCause,
  type TransitionCause,
} from "@synap-core/types/lifecycle";
import {
  DEPENDENCY_LINK_TYPE,
  RELATION_DEPENDENCY_TYPES,
  dependencyLinkAsRelation,
} from "@synap-core/types/connections";
// Re-export to preserve this module's public surface (tests + downstream imports)
// after MessageEnvelope + matchMessageShape moved to `@synap/database`.
export type { MessageEnvelope };
import { createLogger } from "@synap-core/core";
import { getBoss } from "@synap/events";
// The catalog subpath, not the door: the opt-in rule is catalog data, so a
// test that stubs `@synap/events` still gets the real rule.
import {
  WEBHOOK_OPT_IN_ONLY_TYPES,
  isObservationFactType,
  patternReachesOptInTypes,
} from "@synap/events/event-types";
import { chainAllowsNextLink, decideDispatch } from "../utils/reactions.js";
import { fireAutomationRun } from "../utils/automation-fire.js";
import { sessionChainCause } from "../utils/run-session-chain.js";
import { deriveEventSubjectEntityId } from "../utils/run-subject.js";
import { declaredStageKeys } from "../utils/stage-declared.js";
import {
  messageInputWithoutRecord,
  workInputWithoutWords,
} from "../utils/withheld-record.js";
import {
  readRecordsUnder,
  recordClausesMet,
  type OnClauseRefused,
  type RecordClauseCompiler,
  type RecordCondition,
} from "../utils/record-clause.js";
import { syncProcessOnEvent } from "../utils/process-sync.js";
import { isUuid } from "@synap-core/types/property-render";
import { STARTER_AUTOMATION_ROLE } from "@synap-core/types/processes";
import {
  runEntityVisibilityWhere,
  runReaders,
  type ReadersAsked,
} from "./entity-query-scope.js";

const logger = createLogger({ module: "automation-trigger-matcher" });

/**
 * The join rows of the automations COMPOSED into a playbook's runs (they also
 * fire on its sessions' events): every row but a `starter`. A starter only
 * STARTS the playbook (its own flow runs it); widening it to the run's events
 * would let it fire, and start the playbook again, from inside a run.
 */
export function composedIntoPlaybookWhere(playbookId: string) {
  return and(
    eq(playbookAutomations.playbookId, playbookId),
    drizzleSql`${playbookAutomations.role} is distinct from ${STARTER_AUTOMATION_ROLE}`
  );
}

/**
 * MIRROR of `FOCUS_SESSION_CLOSED_EVENT_TYPE`, whose SSOT is
 * `@synap/api` → `services/focus-sessions/close-event.ts` (the emitter side).
 *
 * It is copied rather than imported because `@synap/api` depends on
 * `@synap/jobs` — importing back would close a dependency cycle (the same
 * reason `getAccessibleWorkspaceFloor` below replicates its predicate).
 *
 * It cannot DRIFT: `packages/api/src/__tripwires__/focus-session-close-event-one-name.test.ts`
 * parses both files and fails CI the moment the two strings differ. Change the
 * SSOT, not this line.
 */
export const FOCUS_SESSION_CLOSED_EVENT_TYPE = "focus_session.closed.completed";

/** Claim namespace for exactly-once event→automation fire (D5): the run-creation door's. */
export { AUTOMATION_EVENT_CLAIM_NAMESPACE } from "../utils/automation-fire.js";

/**
 * ── RULE EXPIRY, ENFORCED AT THE FIRING SIDE ───────────────────────────────
 *
 * A rule (`skills` row, `category:"rule"`) may carry
 * `metadata.rule.expiresAt`. Until now that instant was honoured by the three
 * READ doors only (`visibleSkillsWhere` ANDs `ruleNotExpiredWhere()`), so an
 * expired rule stopped reaching agents as prose while the automation it
 * compiled kept firing forever. Expiry is this product's chosen mitigation for
 * a standing permission being wrong; silencing the advice and leaving the
 * action running is the wrong half of it.
 *
 * ENFORCEMENT ≠ VISIBILITY. Nothing here deletes, archives or hides anything:
 * an expired rule and its automation stay fully listed, editable and renewable.
 * They simply stop ACTING.
 *
 * ── MIRRORED PREDICATE (deliberate, pinned) ────────────────────────────────
 * The SSOT is `isRuleExpired` + `readExpiresAt` in
 * `@synap/api` → `services/rules/expiry.ts`. It is MIRRORED rather than
 * imported for the same reason `FOCUS_SESSION_CLOSED_EVENT_TYPE` above is:
 * `@synap/api` depends on `@synap/jobs`, so importing back closes a cycle.
 * `packages/api/src/__tripwires__/rule-expiry-stops-firing.test.ts` parses both
 * files and fails CI if this file stops enforcing or the canonical form
 * changes. Change the SSOT, not this function.
 *
 * The comparison is the SSOT's exactly: the stored value is normalised to
 * `Date#toISOString()` at the write door, over which lexicographic order IS
 * chronological order, and `<=` means an expiry instant that has arrived has
 * passed. Absent or unreadable ⇒ NO EXPIRY, never "expired".
 */
export function isRuleSkillExpired(skillMetadata: unknown, now: Date): boolean {
  const rule = (skillMetadata as Record<string, unknown> | null | undefined)?.[
    "rule"
  ];
  const raw = (rule as Record<string, unknown> | undefined)?.["expiresAt"];
  if (typeof raw !== "string" || raw.length === 0) return false;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return false;
  return d.toISOString() <= now.toISOString();
}

/**
 * ONE batched lookup: of the rule ids named by these automations' metadata,
 * which have expired? Empty set (and zero queries) when no candidate is
 * rule-backed. A rule row that is GONE is not "expired" — absent means no
 * expiry here exactly as it does in the SSOT.
 */
export async function loadExpiredRuleIds(
  automationMetadatas: unknown[],
  now: Date = new Date()
): Promise<Set<string>> {
  const ruleIds = Array.from(
    new Set(
      automationMetadatas
        .map(ruleIdOfAutomation)
        .filter((id): id is string => id !== undefined)
    )
  );
  if (ruleIds.length === 0) return new Set();
  const rows = await db
    .select({ id: skills.id, metadata: skills.metadata })
    .from(skills)
    .where(inArray(skills.id, ruleIds));
  const expired = new Set<string>();
  for (const row of rows) {
    if (isRuleSkillExpired(row.metadata, now)) expired.add(row.id);
  }
  return expired;
}

/** The rule this automation was compiled from, if any. */
export function ruleIdOfAutomation(
  automationMetadata: unknown
): string | undefined {
  const id = (
    automationMetadata as Record<string, unknown> | null | undefined
  )?.["ruleId"];
  return typeof id === "string" && id.length > 0 ? id : undefined;
}

/**
 * Prefer a stable id from the event payload when present (messageId from
 * Discord/Unipile inbound, explicit eventId, subject-ish ids). Falls back to a
 * deterministic hash of eventType+subjectId+data so redeliveries without a
 * native id still collapse.
 */
export function resolveAutomationEventFingerprintId(input: {
  eventType: string;
  subjectId: string;
  data?: Record<string, unknown>;
  /**
   * A DURABLE event's id (`event_outbox`, durable-events plan E2): the
   * fact's own id, shared by every emit of the fact, so it IS the
   * fingerprint and wins over every candidate below. Only an emit marked
   * `durable` passes it: a plain emit's top-level `eventId` is one log row's
   * id, provenance that must never change dedupe.
   */
  durableEventId?: string | null;
  /**
   * An OBSERVATION's fact key (`observationFactKey`): every copy of one fact
   * (a supersede, another person's copy) names the same fact, whatever its
   * source, sha, workspace or session, so it IS the fingerprint. Below a
   * durable id, above every payload candidate.
   */
  factKey?: string | null;
  /**
   * The observation's trust. Its CLASS joins the fingerprint of a keyed fact:
   * an automation fires once on the `asserted` copy and once more when the
   * acting copy supersedes it (a flow branches on `{{trigger.payload.trust}}`).
   * Acting (or none stamped) keeps the bare key, so history is unchanged.
   */
  trust?: string | null;
}): string {
  if (
    typeof input.durableEventId === "string" &&
    input.durableEventId.trim().length > 0
  ) {
    return `event:${input.durableEventId.trim()}`;
  }
  if (typeof input.factKey === "string" && input.factKey.trim().length > 0) {
    const key = input.factKey.trim();
    return observationTrustClass(input.trust) === "asserted"
      ? `fact:${key}|asserted`
      : `fact:${key}`;
  }
  const data = input.data ?? {};
  const candidates: unknown[] = [
    data.eventId,
    data.messageId,
    data.id,
    // A lifecycle MOVE (`entity.transition`): one id per move
    // (`StatusTransition.transitionId`), so a stage worker is idempotent per
    // (thing, transition event) — a redelivery collapses, and the same A→S
    // move made twice is two moves. Named, not left to the hash below.
    data.transitionId,
    // An inbound webhook's own delivery id (`X-GitHub-Delivery`,
    // `X-Synap-Delivery-Id`): the sender's name for ONE occurrence, so a
    // redelivery collapses even when the body changed (the control plane's
    // ops events re-send under the same id: `task.opsKey` = deliveryId,
    // finding d0fbdc0e), and two distinct deliveries with byte-identical
    // bodies stay two. Scoped by the subscription: ids are per sender.
    data.subscriptionId && typeof data.deliveryId === "string"
      ? `${String(data.subscriptionId)}:delivery:${data.deliveryId}`
      : null,
    // Webhook redelivery often repeats the same body under the same subscription.
    // Any body, `null` included: an inbound event must never fall through to
    // the whole-`data` hash below, which would read its per-delivery
    // `inboundDeliveryId` (the stored row's id) and make every copy unique.
    data.subscriptionId && "payload" in data
      ? `${String(data.subscriptionId)}:${stableJsonHash(data.payload ?? null)}`
      : null,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim().length > 0) return c.trim();
  }
  return stableJsonHash({
    eventType: input.eventType,
    subjectId: input.subjectId,
    data,
  });
}

export function buildAutomationEventClaimKey(input: {
  automationId: string;
  eventType: string;
  subjectEntityId?: string | null;
  eventFingerprintId: string;
}): string {
  const subject = input.subjectEntityId?.trim() || "none";
  return `${input.automationId}:${input.eventType}:${subject}:${input.eventFingerprintId}`;
}

function stableJsonHash(value: unknown): string {
  return createHash("sha256")
    .update(stableStringify(value))
    .digest("hex")
    .slice(0, 32);
}

/** Deterministic JSON for fingerprint hashing (sorted object keys). */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

interface TriggerMatchPayload {
  eventType: string;
  subjectId: string;
  userId: string;
  /**
   * Workspace the event happened in. `null` for a pod-wide inbound (a shared /
   * external channel with `workspaceId = NULL`): the matcher then fans matching
   * out across the acting user's accessible workspace floor instead of a single
   * workspace. Wave-3 made this optional, so it is honestly nullable here.
   */
  workspaceId: string | null;
  data?: Record<string, unknown>;
  /**
   * The chain the event belongs to, as THE cause record: the reaction or the
   * automation run whose write it is (R2). Absent: nothing caused it.
   */
  cause?: TransitionCause;
  /**
   * The older wire form of `cause`: READ for one release (jobs queued before
   * R2), never written. Removed by the R2 follow-up.
   */
  automationContext?: AutomationChainCause;
  /**
   * Focus session that produced this event. When set, the matcher resolves the
   * session's playbook and ALSO selects automations linked to that playbook, so
   * playbook-scoped automations fire for entities produced by their session.
   */
  sessionId?: string | null;
  /**
   * THE `events` ROW that this trigger is about — the immutable audit record,
   * not the rebuilt envelope in `data`. Stamped onto every run this event opens
   * (`automation_runs.trigger_event_id`, 0256) and carried into the spawned
   * session so "why does this session exist" resolves to a FACT rather than to
   * a JSONB blob.
   *
   * Optional because three of the queue's origins genuinely have no event row
   * (cron, manual, inbound webhook) — NULL there is the honest answer, not a
   * loss.
   *
   * ⚠️ A TOP-LEVEL field, deliberately NOT `data.eventId`. `data.eventId` is the
   * FIRST candidate `resolveAutomationEventFingerprintId` reads, so putting a
   * per-event unique id there would give every event a unique fingerprint and
   * silently disable the D5 exactly-once claim that the `stableJsonHash`
   * fallback provides. Provenance must not change dedupe.
   */
  eventId?: string | null;
  /**
   * `eventId` names a DURABLE event (an `event_outbox` row, durable-events
   * plan E2): the fact's id, shared by every emit of the fact. The claim then
   * fingerprints the event by it, so a rule fires once per fact whichever
   * emit arrives first. Unset: `eventId` is provenance only.
   */
  durable?: boolean;
  /**
   * An observation's fact key: the claim fingerprint when set (see
   * `resolveAutomationEventFingerprintId`), so a rule fires once per fact
   * however many copies are recorded.
   */
  factKey?: string | null;
  /**
   * An observation's trust (`system`, `keyed`, `asserted`): handed to the run
   * on the trigger payload (`{{trigger.payload.trust}}`), beside `data`, never in it.
   */
  trust?: string | null;
  /**
   * CONFUSED-DEPUTY GUARD (the causal-chain producer). The userId of the actor
   * that PRODUCED the triggering event — the agent (or human) whose write/observation
   * fired this match. Threaded UNCHANGED into every fired automation's
   * `automation-execute` job so the executor can govern the THEN-actions against
   * the PRODUCER, not just the automation owner. Without it, an agent-authored
   * trigger firing a HUMAN-owned automation would auto-execute the THEN-action
   * ungoverned (the owner resolves `not-agent` → granted) — a human-owned
   * automation laundering an agent's write into an ungoverned effect. The gate
   * (`checkAutomationWriteOrPropose`) confirms agent-ness before escalating, so a
   * plain human producer here is a no-op (it resolves `not-agent` and the owner
   * path is unchanged). Absent for manual/cron runs (they never pass through the
   * matcher) → owner-only governance, exactly as today.
   */
  producerAgentUserId?: string | null;
  /**
   * WHERE the event came from, when that changes who reacts (see
   * `SideEffectPayload.origin`): `"sync"` (a bulk mirror) or `"merge"` (a role
   * moved onto a merge's survivor). Event automations skip both unless opted
   * in — {@link AUTOMATION_ORIGIN_OPT_INS}.
   */
  origin?: "sync" | "merge";
  /**
   * The subject is pod-wide although `workspaceId` names a space: a shared
   * role (a facet with no workspace) attached from inside that space
   * (`SideEffectPayload.podWideSubject`). Matched in `workspaceId` (the lens,
   * as before) AND across the actor's accessible floor, like a pod-wide event;
   * each match runs in its own space (the lens for a pod-wide automation).
   */
  podWideSubject?: boolean;
}

/**
 * THE ONE skip list: every event origin an automation does NOT fire on by
 * default, each with the trigger-config flag that opts a rule back in. A new
 * origin is a new row here — never a second skip check. `satisfies` makes an
 * origin added to the payload type without a row a type error.
 */
export const AUTOMATION_ORIGIN_OPT_INS = {
  /** A bulk mirror of an external source — 200 contacts must not start 200 runs. */
  sync: "includeSyncOrigin",
  /** A role MOVED onto a merge's survivor is not a new role (no re-qualifying). */
  merge: "includeMergeOrigin",
} as const satisfies Record<
  NonNullable<TriggerMatchPayload["origin"]>,
  keyof AutomationTriggerConfig
>;

/**
 * An event from a skipped origin does NOT fire an event automation unless that
 * automation opted in ({@link AUTOMATION_ORIGIN_OPT_INS}). Search-index and
 * embedding are reactors, not automations, so they are untouched by this.
 * Pure — exported for the test.
 */
export function shouldSkipOrigin(
  origin: TriggerMatchPayload["origin"],
  config:
    | Pick<
        AutomationTriggerConfig,
        (typeof AUTOMATION_ORIGIN_OPT_INS)[keyof typeof AUTOMATION_ORIGIN_OPT_INS]
      >
    | null
    | undefined
): boolean {
  if (!origin) return false;
  const optIn = AUTOMATION_ORIGIN_OPT_INS[origin];
  return optIn ? config?.[optIn] !== true : false;
}

/**
 * The two PHYSICAL message events the `message.received` synthetic alias covers.
 *   `external_message.received.completed` — owed by inbound-recorder.
 *   `channel_message.created.completed`   — an in-pod channel message.
 * `channel-automation-binding.ts` (@synap/api) keeps a HAND-MIRRORED copy of
 * this list (`CHANNEL_EVENT_TYPES`) so the Signal channel-Stack surface counts
 * the same automations — keep the two in lockstep.
 */
export const MESSAGE_ALIAS_EVENT_TYPES = [
  "external_message.received.completed",
  "channel_message.created.completed",
] as const;

/**
 * The physical event the `message.sent` alias also covers (channels wave,
 * lane D): a message the person sent to someone outside the pod, through
 * their channel (`external_message.sent`, emitted by the send door, and by
 * the inbound recorder for a message sent from the person's own devices).
 * The literal `message.sent` log rows still match as before.
 */
export const MESSAGE_SENT_ALIAS_EVENT_TYPES = [
  "external_message.sent.completed",
] as const;

/**
 * The synthetic aliases an automation can use to fire for BOTH physical message
 * events without binding to one transport. `message.received` is the documented
 * form; `message.*` / `message.received.*` are accepted for grammar symmetry
 * with the trailing-wildcard patterns elsewhere. This is a MATCH-ALIAS only —
 * the physical events still exist and `external_message.*` / `channel_message.*`
 * automations are untouched.
 */
function matchesMessageAlias(eventType: string, pattern: string): boolean {
  // `message.sent` / `message.sent.*` match the literal `message.sent` event
  // rows (via matchPattern's exact/generic walk) and the OUTBOUND physical
  // event `external_message.sent.completed` — never the RECEIVED/created pair
  // (MESSAGE_ALIAS_EVENT_TYPES): a "sent" trigger must not fire on an INBOUND
  // `external_message.received.completed`. The `message.received` /
  // `message.*` aliases keep their historical "any physical message event"
  // bridge unchanged.
  if (pattern === "message.sent" || pattern === "message.sent.*") {
    return (MESSAGE_SENT_ALIAS_EVENT_TYPES as readonly string[]).includes(
      eventType
    );
  }
  if (!(MESSAGE_ALIAS_PATTERNS as readonly string[]).includes(pattern)) {
    return false;
  }
  return (MESSAGE_ALIAS_EVENT_TYPES as readonly string[]).includes(eventType);
}

/**
 * Match an event pattern against a trigger pattern.
 * Supports exact match and trailing wildcard:
 *   "entities.create.completed" matches "entities.create.completed"
 *   "entities.create.*" matches "entities.create.completed"
 *   "entities.*" matches "entities.create.completed"
 * Plus the synthetic `message.received` alias (see `matchesMessageAlias`), which
 * fires for BOTH physical message events — additive, physical patterns unchanged.
 */
export function matchPattern(eventType: string, pattern?: string): boolean {
  if (!pattern) return false;
  if (pattern === eventType) return true;
  // An OPT-IN-ONLY type (what a person wrote or was asked: the catalog's
  // `webhookOptIn`, decision 712468b1) reaches a wider pattern only when that
  // pattern names an opt-in-only family (`external_message.*`, the
  // `message.received` alias), never through `focus_session.*` or `*`
  // (follow-up F1).
  if (
    WEBHOOK_OPT_IN_ONLY_TYPES.has(eventType) &&
    !patternReachesOptInTypes(pattern, coversByPattern)
  ) {
    return false;
  }
  return coversByPattern(eventType, pattern);
}

/** {@link matchPattern} without the opt-in rule: what a pattern covers. */
function coversByPattern(eventType: string, pattern: string): boolean {
  if (pattern === eventType) return true;

  // Synthetic message alias — an ADDITIVE opt-in, checked before the literal
  // dotted-wildcard walk (which could never match "message.*" against
  // "external_message..." anyway, so there is no collision).
  if (matchesMessageAlias(eventType, pattern)) return true;

  const patternParts = pattern.split(".");
  const eventParts = eventType.split(".");

  for (let i = 0; i < patternParts.length; i++) {
    if (patternParts[i] === "*") return true; // Wildcard matches rest
    if (patternParts[i] !== eventParts[i]) return false;
  }

  return patternParts.length === eventParts.length;
}

/**
 * Check if event data matches trigger filters.
 *
 * FACTS OF THE EVENT ONLY: what just happened ("the priority just changed"),
 * which no record can answer afterwards. What the RECORD is belongs to the
 * trigger's `record` clause, read by the shared filters
 * ({@link loadRecordClauseMatches}); a new condition on a record goes there,
 * never here. (A creation's fact carries no field values, so a stored `filters`
 * key it lacks is still read off the record: {@link loadCreationJudgingData}.)
 *
 * A filter value is EITHER a plain literal (compared with `===`, exactly as
 * this function has always behaved) OR an operator object
 * (`{ $in: [...] }`, `{ $eq: … }`, `{ $gt: … }`, …). Both forms are evaluated by
 * `evaluateTriggerFilterValue`, whose operator vocabulary is the SAME constant
 * the create door validates against (`@synap-core/types/automations/filter-operators`),
 * so an automation the door
 * accepts is always one this matcher can evaluate.
 *
 * HISTORY: until 2026-08-16 this was a bare `actual !== expected`, while every
 * live event-automation on the pod had been authored with operator objects
 * (learned from the executor's query node, which has always accepted them). The
 * comparison was therefore always true → `return false` → the automation was
 * permanently unreachable while reporting `status: active`.
 *
 * Exported for the unit test that pins both halves of that contract.
 */
export function matchFilters(
  data: Record<string, unknown> | undefined,
  filters: Record<string, unknown> | undefined
): boolean {
  if (!filters || Object.keys(filters).length === 0) return true;
  if (!data) return false;

  for (const [key, expectedValue] of Object.entries(filters)) {
    // Support dot-notation for nested access: "entity.metadata.priority"
    const actualValue = getNestedValue(data, key);
    if (!evaluateTriggerFilterValue(actualValue, expectedValue)) return false;
  }
  return true;
}

/**
 * Read a filter key out of an event payload.
 *
 * ⚠️ A LITERAL KEY WINS OVER A NESTED PATH, and that order is load-bearing.
 *
 * `entities/mutate.ts:352-356` writes the per-field change markers as FLAT keys
 * at the top level of `data`:
 *
 *   `...Object.fromEntries(keys.map((k) => [`changed.${k}`, true]))`
 *
 * so the payload literally contains `{"changed.status": true}` — there is no
 * `data.changed` object. This function used to split on `.` unconditionally,
 * look for `data["changed"]["status"]`, find `undefined`, and fail the filter
 * closed. Meanwhile `changed.<fieldName>` is ADVERTISED as a filter key by the
 * event catalog (`packages/events/src/event-types.ts`) and was offered by the
 * pickers. A rule filtered on it therefore reported itself live and could never
 * match — an inert filter rendered as a live one, the same class as the three
 * WHERE operators that compiled to `undefined`.
 *
 * The literal-first order is also the safe one: a dotted key that really is a
 * nested path has no top-level literal to shadow it, so nested lookup is
 * unchanged for every other key.
 */
export function getNestedValue(
  obj: Record<string, unknown>,
  path: string
): unknown {
  if (Object.prototype.hasOwnProperty.call(obj, path)) {
    return obj[path];
  }
  const parts = path.split(".");
  let current: unknown = obj;
  for (const part of parts) {
    if (current == null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

/**
 * Normalized, provider-agnostic view of a message event, derived ONCE at match
 * time from EITHER `external_message.received.completed` OR
 * `channel_message.created.completed`. Shape predicates and downstream
 * `{{trigger.message.*}}` context both read this ONE shape, so a
 * `message.received` automation never has to know which transport fired it.
 *
 * Fields are honest to the source payload: `channel_message.created` carries
 * only `{ channelId, messageRole }` today, so its envelope has no content /
 * participant / attachments — a shape predicate over those simply won't match a
 * channel_message (never fabricated).
 */
/** Whether an event type is one of the physical message events. */
function isMessageEvent(eventType: string): boolean {
  return (
    eventType.startsWith("external_message.") ||
    eventType.startsWith("channel_message.")
  );
}

/**
 * Map EITHER physical message payload into ONE `MessageEnvelope`. Returns
 * undefined for a non-message event. Reads only fields the emitter actually
 * puts on the event `data` (owed by inbound-recorder for external;
 * channels.ts for channel_message) — anything absent stays undefined.
 *
 * EXPORTED (with `matchTriggerSpecificFilters` below) so the rule DRY RUN
 * (`@synap/api` `services/rules/dry-run.ts`) replays stored history through the
 * matcher's OWN predicates instead of forking a second copy. Not unused here —
 * do not un-export.
 */
export function deriveMessageEnvelope(
  eventType: string,
  data: Record<string, unknown> | undefined
): MessageEnvelope | undefined {
  if (!isMessageEvent(eventType)) return undefined;
  const d = data ?? {};

  const str = (v: unknown): string | undefined =>
    typeof v === "string" && v.length > 0 ? v : undefined;

  const rawAttachments = Array.isArray(d.attachments) ? d.attachments : [];
  const attachments = rawAttachments
    .filter(
      (a): a is Record<string, unknown> => a != null && typeof a === "object"
    )
    .map((a) => ({ type: str(a.type), url: str(a.url) }));

  return {
    channelId: str(d.channelId),
    // Not on today's payloads, but read defensively so a richer emitter (or a
    // bridge-stamped event) is honored without another matcher change.
    channelType: str(d.channelType),
    bridgeId: str(d.bridgeId),
    provider: str(d.provider),
    participant: str(d.participantName) ?? str(d.participant),
    content: str(d.content),
    attachments,
    entityId: str(d.entityId),
  };
}

/**
 * Check trigger-type-specific filter fields stored directly on triggerConfig.
 *
 * The frontend TriggerSettings stores per-trigger filters as top-level fields on
 * triggerConfig (e.g. triggerConfig.channelId, triggerConfig.provider). These are
 * separate from the generic `triggerConfig.filters` key-value map.
 *
 * Returns true if the event passes all configured specific filters (or if none apply).
 * Exported for the rule dry run — see `deriveMessageEnvelope` above.
 */
export function matchTriggerSpecificFilters(
  eventType: string,
  eventData: Record<string, unknown> | undefined,
  config: AutomationTriggerConfig,
  envelope?: MessageEnvelope
): boolean {
  // ── message shape predicate (composes WITH channelId below) ─────────────
  // Applies to BOTH physical message events (so it also covers a
  // `message.received`-alias automation, which fires for either). A non-message
  // event never carries a shape today; gating on `isMessageEvent` keeps this
  // strictly additive. `channelId` binding + `shape` are ANDed — both must pass.
  if (config.shape && isMessageEvent(eventType)) {
    if (!matchMessageShape(config.shape, envelope)) return false;
  }

  // ── channel_message trigger ─────────────────────────────────────────────
  if (eventType.startsWith("channel_message.")) {
    // Filter by specific channel
    if (config.channelId && eventData?.channelId !== config.channelId) {
      return false;
    }
    // Filter by message role ("user" | "assistant" | "any")
    if (
      config.messageRole &&
      config.messageRole !== "any" &&
      eventData?.messageRole !== config.messageRole
    ) {
      return false;
    }
  }

  // ── external_message trigger ────────────────────────────────────────────
  // SYMMETRIC with channel_message above. `external_message.received` carries
  // `data.channelId` (owed by inbound-recorder), but without this
  // branch a `triggerConfig.channelId` was IGNORED for external messages — so an
  // extraction automation could not be bound to ONE inbound channel and fired
  // for every channel in the lens. Absent `channelId` still matches everything,
  // so every existing workspace-wide external_message automation is unchanged.
  if (eventType.startsWith("external_message.")) {
    if (config.channelId && eventData?.channelId !== config.channelId) {
      return false;
    }
    // Deliberately channelId-ONLY. A `provider` filter would be symmetric too,
    // but `triggerConfig.provider` is the connector_sync field and some existing
    // external_message automations carry it as leftover config — honoring it
    // here would silently STOP them from firing. Binding by channel is the gap
    // this fixes; provider filtering stays available via `triggerConfig.filters`.
  }

  // ── connector_sync trigger ──────────────────────────────────────────────
  if (eventType.startsWith("connector_sync.")) {
    // Filter by connector provider (e.g. "google", "github")
    if (config.provider && eventData?.provider !== config.provider) {
      return false;
    }
    // Filter by sync outcome ("success" | "error" | "any")
    if (
      config.syncStatus &&
      config.syncStatus !== "any" &&
      eventData?.syncStatus !== config.syncStatus
    ) {
      return false;
    }
  }

  // ── relation_change trigger ─────────────────────────────────────────────
  if (
    eventType.startsWith("relation.create.") ||
    eventType.startsWith("relation.delete.")
  ) {
    // Filter by relation type slug
    if (
      config.relationType &&
      eventData?.relationType !== config.relationType
    ) {
      return false;
    }
    // Filter by change direction ("create" | "delete" | "any")
    if (config.changeType && config.changeType !== "any") {
      const action = eventType.includes(".create.") ? "create" : "delete";
      if (action !== config.changeType) {
        return false;
      }
    }
  }

  // ── entity_facet trigger (Kind + Facets, Wave 1B/1C) ────────────────────
  // Mirrors the relation_change branch above. TWO verb vocabularies reach
  // this branch: the facet API doors name semantic actions
  // ("entity_facet.attach" / ".update" / ".detach" — api
  // routers/entities/helpers.ts) while FacetRepository's BaseRepository events
  // use generic verbs ("entity_facet.create.completed" etc.). Both map below.
  if (eventType.startsWith("entity_facet.")) {
    // Filter by the attached role-profile.
    if (
      config.facetProfileSlug &&
      eventData?.profileSlug !== config.facetProfileSlug
    ) {
      return false;
    }
    if (
      config.facetProfileId &&
      eventData?.profileId !== config.facetProfileId
    ) {
      return false;
    }
    // Filter by change direction ("attach" | "detach" | "status_changed" | "any")
    if (config.facetChangeType && config.facetChangeType !== "any") {
      const changeType =
        eventType.startsWith("entity_facet.create.") ||
        eventType.startsWith("entity_facet.attach")
          ? "attach"
          : eventType.startsWith("entity_facet.delete.") ||
              eventType.startsWith("entity_facet.detach")
            ? "detach"
            : eventType.startsWith("entity_facet.update")
              ? "status_changed"
              : undefined;
      if (changeType !== config.facetChangeType) {
        return false;
      }
    }
    // Filter by the facet's status.
    if (config.facetStatus && eventData?.status !== config.facetStatus) {
      return false;
    }
  }

  // ── proposal_event trigger ──────────────────────────────────────────────
  if (eventType.startsWith("proposal.")) {
    // Filter by specific proposal event type ("created" | "approved" | "rejected" | "any")
    if (config.proposalEventType && config.proposalEventType !== "any") {
      if (eventData?.proposalStatus !== config.proposalEventType) {
        return false;
      }
    }
  }

  // ── capture trigger ─────────────────────────────────────────────────────
  if (eventType.startsWith("capture.")) {
    // Filter by profile slug (e.g. only fire when a "person" was captured)
    if (config.profileSlug && config.profileSlug !== "any") {
      const slugs = eventData?.profileSlugs as string[] | undefined;
      if (!slugs?.includes(config.profileSlug as string)) {
        return false;
      }
    }
  }

  // ── proactive trigger ───────────────────────────────────────────────────
  if (eventType.startsWith("proactive.")) {
    // Filter by proactive message type ("morning_briefing" | "weekly_digest" | "insight" | "any")
    if (config.proactiveType && config.proactiveType !== "any") {
      if (eventData?.proactiveType !== config.proactiveType) {
        return false;
      }
    }
  }

  // ── focus_session stage trigger ──────────────────────────────────────────
  if (eventType.startsWith("focus_session.stage_changed.")) {
    // Filter by the stage the session advanced INTO (PlaybookStage.key).
    if (config.toStage && eventData?.toStage !== config.toStage) {
      return false;
    }
  }

  // ── focus_session close trigger ─────────────────────────────────────────
  // Explicit, so a close is a RECOGNIZED event type here rather than one that
  // reaches the final `return true` by never having been considered.
  if (eventType === FOCUS_SESSION_CLOSED_EVENT_TYPE) {
    // A close is not a stage transition. `toStage` was the only focus_session
    // filter that existed before this event, and the branch above inspects it
    // for `stage_changed.` types ONLY — so an automation authored as
    // `focus_session.*` + `toStage` would match every close as well and fire on
    // something it was never configured for.
    if (config.toStage) {
      return false;
    }

    // Narrowing a close by playbook / origin / workspace needs no field here:
    // the payload carries `playbookId`, `origin` and `workspaceId` at the top
    // level, and `matchFilters` — which runs before this function for EVERY
    // event — evaluates `triggerConfig.filters` against them with the full
    // operator grammar. Top-level config fields for the same three values would
    // fork that door. With no filter configured every close automation matches,
    // which is the intended semantics; it is stated here rather than inherited
    // from the fall-through below.
  }

  // ── feed trigger ─────────────────────────────────────────────────────────
  if (eventType.startsWith("feed.")) {
    // Filter by archetype (e.g. "leads", "trends") — "any" or absent = all archetypes
    if (config.feedArchetype && config.feedArchetype !== "any") {
      if (eventData?.feedArchetype !== config.feedArchetype) {
        return false;
      }
    }
    // Filter by minimum relevance score (0-1)
    if (typeof config.feedMinRelevanceScore === "number") {
      const score = eventData?.relevanceScore as number | undefined;
      if (score === undefined || score < config.feedMinRelevanceScore) {
        return false;
      }
    }
  }

  return true;
}

/**
 * ── RULE SCOPE: ENTITY + PROJECT (founder decisions R1/R2, 2026-09-14) ─────
 *
 * A rule authored "on" an entity or a project carries that lens as
 * `triggerConfig.entityId` / `triggerConfig.projectId`. Until now nothing here
 * read either key, so such a rule fired for every matching event while every
 * list showed it as scoped.
 *
 * Both keys are ADDITIVE and ANDed with every other filter: an absent key still
 * matches everything, so no stored automation without them changes behaviour.
 * A present key only ever NARROWS.
 *
 * `RULE_SCOPE_EVENT_PREFIXES` is the per-key list of event families whose
 * payload can answer the question, from a census of the emitters:
 *   - entity subject — `entity.*` (`subjectId` IS the entity), `entity_facet.*`
 *     (`data.entityId` = the parent; the facet doors and FacetRepository's row
 *     both carry it), `external_message.*` (`data.entityId` = the channel's
 *     bound entity, when it has one — inbound-recorder.ts).
 *   - project — every entity family above (via `belongs_to_project`), plus
 *     `channel_message.*` / `external_message.*` (the channel's `project_id`),
 *     `focus_session.*` (`subjectId` = the session, `project_id`) and
 *     `proposal.*` (`subjectId` = the proposal, `project_id`).
 * A scope key on any OTHER family fails CLOSED: the rule does not fire. A
 * relation or capture payload that happens to carry some `entityId` is not a
 * census'd subject, and "fires for the wrong thing" is the defect this closes.
 *
 * MIRRORED, never imported, by two consumers that must not load this worker:
 * `@synap-core/automation-intent` `ENFORCEABLE_SCOPE_PREFIXES` (the authoring
 * writer — pinned by `channel-binding-lockstep.test.ts`) and `@synap/api`
 * `services/rules/scope.ts` (the governed rule door — pinned by
 * `scope.tripwire.test.ts`). Both parse THIS literal; change it here first.
 */
export const RULE_SCOPE_EVENT_PREFIXES = {
  entityId: ["entity.", "entity_facet.", "external_message."],
  projectId: [
    "entity.",
    "entity_facet.",
    "external_message.",
    "channel_message.",
    "focus_session.",
    "proposal.",
  ],
} as const;

/**
 * What an event is ABOUT, for scope matching — derived once per event.
 *
 * `projectIds` is `null` when membership could not be READ (or was never read,
 * because no candidate is project-scoped). `null` never matches a project
 * scope: a failed read is not "belongs to no project" and it is certainly not
 * "belongs to this one".
 */
export interface EventScopeFacts {
  entityId: string | undefined;
  projectIds: ReadonlySet<string> | null;
  /**
   * SAMPLE (demo) data (FB1020 B5): the sample projects the event's entity is
   * demo data OF (`sampleProjectIdsOfEntity` — in a sample project and in no
   * real one). Non-empty ⇒ only a rule scoped to one of these projects may
   * fire: a demo deal never fires the real "Win a deal" activator, while a
   * rule built for the demo still works in a live demo. Absent/empty = a real
   * event, unchanged.
   */
  sampleProjectIds?: ReadonlySet<string>;
}

function inRuleScopeFamily(
  key: keyof typeof RULE_SCOPE_EVENT_PREFIXES,
  eventType: string
): boolean {
  return RULE_SCOPE_EVENT_PREFIXES[key].some((p) => eventType.startsWith(p));
}

/**
 * The scope gate. PURE — also replayed by `@synap/api` services/rules/dry-run.ts.
 */
export function matchRuleScopeFilters(
  eventType: string,
  config: AutomationTriggerConfig,
  facts: EventScopeFacts
): boolean {
  // Demo data fires only demo-scoped rules — checked first, for every family.
  if (facts.sampleProjectIds && facts.sampleProjectIds.size > 0) {
    if (!config.projectId || !facts.sampleProjectIds.has(config.projectId)) {
      return false;
    }
  }
  if (config.entityId) {
    if (!inRuleScopeFamily("entityId", eventType)) return false;
    if (facts.entityId !== config.entityId) return false;
  }
  if (config.projectId) {
    if (!inRuleScopeFamily("projectId", eventType)) return false;
    if (facts.projectIds === null || !facts.projectIds.has(config.projectId)) {
      return false;
    }
  }
  return true;
}

/**
 * The entity an event is about, FOR SCOPE. Reuses the run-subject door
 * (`deriveEventSubjectEntityId`) with one deliberate difference: that door
 * returns nothing for a delete, because a run about a deleted entity has no
 * channel to post into. Scope has no such concern — "when THIS deal is deleted"
 * is a legitimate rule, and failing closed on it would ship an entity-scoped
 * delete rule that can never fire.
 */
export function deriveEventScopeEntityId(input: {
  eventType: string;
  subjectId?: string | null;
  data?: Record<string, unknown> | null;
}): string | undefined {
  return deriveEventSubjectEntityId(input, { includeDeleted: true });
}

/**
 * The projects an event is ON. ONE call per event (the caller caches it for
 * every candidate), and only when some candidate is project-scoped.
 *
 * Membership is the `belongs_to_project` relation (source = entity, target =
 * `projects.id`) — the edge `projectLensWhere` (`@synap/api`
 * utils/project-scope.ts) semi-joins and `linkEntityToProject` is the one
 * writer of. That predicate cannot be imported here (`@synap/api` depends on
 * `@synap/jobs`, the same cycle `getAccessibleWorkspaceFloor` below documents),
 * so its equality is replicated against the same table and constant.
 *
 * A thrown read returns `null` — the scoped rule does not fire — and is logged.
 * A missing row is not a failure: it contributes nothing.
 */
/**
 * THE trigger decision — "does this automation's trigger match this event?" —
 * as ONE pure function over facts already derived for the event.
 *
 * The live loop below and the capture-suggestion path (`@synap/api`
 * `services/routing/match-rules-for-entity.ts`) both call it, so "a rule that
 * would fire on this capture" and "a rule that fires" can never disagree. It
 * replaced a second, hand-written predicate (`automations.matchForEntity`'s
 * SQL `eventPattern = ANY(ARRAY[...])` + `filters.profileSlug` equality) that
 * could see neither operator filters, nor rule scope, nor message shape.
 *
 * Order and members are exactly the gates the loop applied inline: sync-origin
 * opt-in, pattern, generic filters, trigger-specific filters, rule scope. The
 * cycle guard and the daily cap are NOT here — they are facts about the run
 * chain and the run ledger, not about the event.
 */
export function automationTriggerMatches(input: TriggerMatchInput): boolean {
  return matchingTriggerView(input) !== null;
}

export interface TriggerMatchInput {
  eventType: string;
  data: Record<string, unknown> | undefined;
  config: AutomationTriggerConfig;
  messageEnvelope: MessageEnvelope | undefined;
  scopeFacts: EventScopeFacts;
  origin?: TriggerMatchPayload["origin"];
  /**
   * The record met this trigger's `record` clause ({@link
   * loadRecordClauseMatches}). A trigger with a clause matches only on `true`:
   * a caller that did not read the record never answers "it matches".
   */
  recordMet?: boolean;
}

/** The event as one automation sees it — the real event, or a legacy view of it. */
export interface TriggerEventView {
  eventType: string;
  data: Record<string, unknown> | undefined;
}

/**
 * LEGACY DEPENDENCY RULES — a `link` event read in the relation vocabulary.
 *
 * Entity relations `blocks` / `depends_on` moved onto ONE edge, links
 * `blocked_by` (backend 4eacdeaf + migration 0301), and the relation create
 * door now reroutes those slugs to the link door. So `relation.create.completed`
 * with `relationType: "blocks"` is never emitted again, and every stored rule
 * filtered on it would silently stop firing while reporting itself `active`.
 *
 * Why a READ-TIME view and not a rewrite of the stored rules: the rule's
 * meaning ("when X blocks Y") is exactly expressible as a projection of the
 * link event, and its THEN-steps template against the relation payload
 * (`{{trigger.data.fromEntityId}}`, `relationType`). Rewriting the stored
 * pattern to `link.create.completed` would keep the trigger and break those
 * templates; rewriting user-owned rows also needs a governed write per row.
 * Projecting here keeps both halves working with no data change, and runs
 * through the SAME gates (pattern, generic filters, trigger-specific filters,
 * scope) as any event — this function only proposes the views.
 *
 * Narrow on purpose:
 *   • only `link.(create|delete).completed` with `linkType: blocked_by`;
 *   • only entity↔entity edges (a relation could only ever join entities, so a
 *     session/track dependency has no relation reading);
 *   • only a rule that FILTERS on the relation type (`relationType` at the top
 *     level or in `filters`). An unfiltered "any relation" rule is not widened
 *     onto the dependency edge — that would be a new behaviour, not a kept one.
 * One view per legacy slug (`X blocked_by Y` reads as `Y blocks X` AND as
 * `X depends_on Y`); the real filters decide which, if any, matches.
 */
export function legacyDependencyRelationViews(
  eventType: string,
  data: Record<string, unknown> | undefined,
  config: AutomationTriggerConfig
): TriggerEventView[] {
  const m = /^link\.(create|delete)\.completed$/.exec(eventType);
  if (!m || !data) return [];
  if (!config.eventPattern?.startsWith("relation.")) return [];
  const filters = config.filters as Record<string, unknown> | undefined;
  const filtersOnType =
    config.relationType != null || filters?.relationType !== undefined;
  if (!filtersOnType) return [];
  if (data.linkType !== DEPENDENCY_LINK_TYPE) return [];
  if (data.fromType !== "entity" || data.toType !== "entity") return [];
  const { fromId, toId } = data;
  if (typeof fromId !== "string" || typeof toId !== "string") return [];
  return RELATION_DEPENDENCY_TYPES.map((relationType) => {
    const { sourceId, targetId } = dependencyLinkAsRelation(
      relationType,
      fromId,
      toId
    );
    return {
      eventType: `relation.${m[1]}.completed`,
      // The relation door's automation payload (`routers/relations.ts`
      // the facts' data), alongside the link's own keys.
      data: {
        ...data,
        relationType,
        fromEntityId: sourceId,
        toEntityId: targetId,
      },
    };
  });
}

/**
 * {@link automationTriggerMatches}, returning WHICH reading of the event
 * matched — the real one, or a {@link legacyDependencyRelationViews} view — so
 * the live loop hands the run the payload its rule was written against.
 * `null` = no match.
 */
export function matchingTriggerView(
  input: TriggerMatchInput
): TriggerEventView | null {
  const candidates: TriggerEventView[] = [
    { eventType: input.eventType, data: input.data },
    ...legacyDependencyRelationViews(input.eventType, input.data, input.config),
  ];
  for (const view of candidates) {
    if (rawTriggerMatches({ ...input, ...view })) return view;
  }
  return null;
}

/**
 * THE trigger payload an event-matched run is handed (`automation_runs.
 * trigger_payload`, what `{{trigger.*}}` reads). One builder for the live loop
 * and the automation dry run (`@synap/api` services/rules/dry-run.ts), so a
 * preview's steps resolve the same templates the run will.
 */
export function eventTriggerPayload(input: {
  /** The reading the rule matched ({@link matchingTriggerView}). */
  view: TriggerEventView;
  subjectId: string;
  userId: string;
  messageEnvelope: MessageEnvelope | undefined;
  timestamp: string;
  /** An observation's trust, when the event is one (`TriggerMatchPayload.trust`). */
  trust?: string | null;
}): Record<string, unknown> {
  return {
    // The reading the rule matched: the real event, or the legacy relation
    // view of a dependency link (see `legacyDependencyRelationViews`), so
    // `{{trigger.data.*}}` resolves against the payload the rule was written
    // for.
    eventType: input.view.eventType,
    subjectId: input.subjectId,
    data: input.view.data ?? {},
    userId: input.userId,
    timestamp: input.timestamp,
    ...(input.trust ? { trust: input.trust } : {}),
    // Provider-agnostic normalized message for `{{trigger.message.*}}`. Only
    // present for a message event; additive alongside `data`, which stays
    // byte-identical so existing `{{trigger.data.*}}` mappings work.
    ...(input.messageEnvelope ? { message: input.messageEnvelope } : {}),
  };
}

function rawTriggerMatches(input: TriggerMatchInput): boolean {
  const { eventType, data, config, messageEnvelope, scopeFacts } = input;
  if (shouldSkipOrigin(input.origin, config)) return false;
  if (!matchPattern(eventType, config.eventPattern)) return false;
  if (!matchFilters(data, config.filters)) return false;
  if (!matchTriggerSpecificFilters(eventType, data, config, messageEnvelope))
    return false;
  if (!matchRuleScopeFilters(eventType, config, scopeFacts)) return false;
  return !hasRecordClause(config) || input.recordMet === true;
}

/** What an automation's run reads; one the doors would refuse is the default. */
function readScopeOf(triggerConfig: unknown): AutomationReadScope {
  const scope = readAutomationReadScope(triggerConfig);
  return scope.ok ? scope.value : DEFAULT_AUTOMATION_READ_SCOPE;
}

/** Does this trigger also ask about the record (`triggerConfig.record`)? */
export function hasRecordClause(triggerConfig: unknown): boolean {
  return (triggerConfig as { record?: unknown } | null)?.record != null;
}

/**
 * WHICH AUTOMATIONS' `record` CLAUSE DOES EACH EVENT'S RECORD MEET, now: one
 * set of automation ids per event, in order. Hand it the automations
 * everything else already matched ({@link matchingTriggerView} with
 * `recordMet: true`); the answer is the `recordMet` of each. One record read in
 * all; none when no automation has a clause. An event with no record (a
 * deletion included) meets none. A failed read THROWS, like {@link
 * loadCreationJudgingData}. Shared by the live loop, the dry runs and the
 * route suggestions.
 */
export async function loadRecordClauseMatches(input: {
  events: ReadonlyArray<{
    eventType: string;
    subjectId: string;
    data: Record<string, unknown> | undefined;
  }>;
  /** The events' space; a run in none takes the automation's. */
  workspaceId: string | null;
  automations: ReadonlyArray<{
    id: string;
    createdBy: string;
    workspaceId: string | null;
    triggerConfig: unknown;
  }>;
  /** The list door's compiler; absent: the one registered at boot. */
  compile?: RecordClauseCompiler;
  /** Told of a clause that cannot be read (a newer version's, a retired kind). */
  onRefused: OnClauseRefused;
}): Promise<ReadonlySet<string>[]> {
  const recordIds = input.events.map((e) => deriveEventSubjectEntityId(e));
  const asks = input.automations.flatMap((a) => {
    const read = readTriggerRecordClause(a.triggerConfig);
    if (!read.ok) {
      input.onRefused(a.id, read.error);
      return [];
    }
    if (!read.clause) return [];
    return [
      {
        id: a.id,
        clause: read.clause,
        createdBy: a.createdBy,
        workspaceId: input.workspaceId ?? a.workspaceId,
        readScope: readScopeOf(a.triggerConfig),
      },
    ];
  });
  const met = await recordClausesMet({
    recordIds: recordIds.filter((id) => id !== undefined),
    asks,
    compile: input.compile,
    onRefused: input.onRefused,
  });
  return recordIds.map((id) => (id && met.get(id)) || new Set<string>());
}

/**
 * A stored `record` clause that cannot be read is neither "no match" nor "every
 * record": the automation is turned OFF, its reason on its row and its people
 * told, as a breaker does (`turnAutomationOff`). ONCE: it moves from `active`
 * only, and an automation that is off is no candidate for the next event.
 * Resuming it clears the reason. Never stops the others.
 */
async function turnOffUnreadable(
  refused: ReadonlyMap<string, string>
): Promise<void> {
  for (const [automationId, reason] of refused) {
    logger.error({ automationId, reason }, "Record clause cannot be read");
    try {
      const { turnAutomationOff } = await import("./automation-breaker.js");
      await turnAutomationOff({
        automationId,
        errorMessage: `Turned off automatically: its condition on the record cannot be read. ${reason}`,
      });
    } catch (err) {
      logger.error({ err, automationId }, "Could not turn the automation off");
    }
  }
}

/**
 * WHAT A CREATION IS JUDGED ON. The `entity.create` fact carries no field
 * values (its payload also leaves the pod on outbound webhooks), so a filter
 * on one (`priority`) reads the record: `{ ...properties, ...data }`, the
 * fact's own keys winning. The answer holds that per automation which needs it
 * AND whose person may read the record from the run's space
 * (`runEntityVisibilityWhere`: a record kept for its owner can be announced in
 * a space's lens, and another person's rule must not match on its fields).
 * An automation absent from the answer is judged on `data` alone.
 *
 * One record read per event, plus the owners' persons; none when no candidate
 * needs it. A failed read THROWS. Shared by the live loop and the dry run.
 */
export async function loadCreationJudgingData(input: {
  eventType: string;
  subjectId: string;
  data: Record<string, unknown> | undefined;
  /** The event's space; a run in none takes the automation's. */
  workspaceId: string | null;
  origin?: TriggerMatchPayload["origin"];
  automations: ReadonlyArray<{
    id: string;
    createdBy: string;
    workspaceId: string | null;
    triggerConfig: unknown;
  }>;
}): Promise<Map<string, Record<string, unknown>>> {
  const judged = new Map<string, Record<string, unknown>>();
  const { eventType, subjectId } = input;
  if (eventType !== "entity.create.completed" || !isUuid(subjectId)) {
    return judged;
  }
  const data = input.data ?? {};
  const needing = input.automations.filter((a) => {
    const config = (a.triggerConfig ?? {}) as AutomationTriggerConfig;
    const filters = Object.entries(config.filters ?? {});
    const carried = filters.filter(
      ([key]) => getNestedValue(data, key) !== undefined
    );
    return (
      carried.length < filters.length &&
      !shouldSkipOrigin(input.origin, config) &&
      matchPattern(eventType, config.eventPattern) &&
      matchFilters(data, Object.fromEntries(carried))
    );
  });
  if (needing.length === 0) return judged;

  const persons = await personsOfOwners(
    db,
    needing.map((a) => a.createdBy)
  );
  // One visibility column per distinct (person, run space).
  const floors = new Map<string, RecordCondition>();
  const floorKeys = needing.map((a) => {
    const owner = persons.get(a.createdBy) ?? a.createdBy;
    const space = input.workspaceId ?? a.workspaceId;
    const key = `${owner}|${space ?? ""}`;
    if (!floors.has(key)) {
      floors.set(key, {
        id: key,
        where: runEntityVisibilityWhere(space, owner),
      });
    }
    return key;
  });
  const records = await readRecordsUnder([subjectId], [...floors.values()], {
    withProperties: true,
  });
  // The one record asked for (the database may spell its id in another case).
  const [record] = records.values();
  if (!record) return judged;
  const merged = { ...record.properties, ...data };
  needing.forEach((a, i) => {
    if (record.met.has(floorKeys[i]!)) judged.set(a.id, merged);
  });
  return judged;
}

/**
 * The sample projects an event's ENTITY is demo data of (FB1020 B5) — read
 * through the ONE definition the listing rule uses (`sampleProjectIdsOfEntity`,
 * @synap/database utils/listable-entity.ts). Only for the entity families
 * (`entity.*`, `entity_facet.*`); every other event is real.
 *
 * A failed read is logged and treated as REAL (empty): the alternative —
 * silencing every automation on a transient read failure — would drop real
 * work without a trace, which is the worse failure.
 */
export async function resolveEventSampleProjectIds(
  eventType: string,
  entityId: string | undefined
): Promise<ReadonlySet<string> | undefined> {
  if (!entityId || !isUuid(entityId)) return undefined;
  if (
    !eventType.startsWith("entity.") &&
    !eventType.startsWith("entity_facet.")
  )
    return undefined;
  try {
    const ids = await sampleProjectIdsOfEntity(db, entityId);
    return ids.size > 0 ? ids : undefined;
  } catch (err) {
    logger.warn(
      { err, eventType, entityId },
      "Sample-project read failed — treating the event as real data"
    );
    return undefined;
  }
}

/**
 * What a personal request's events may start: its own person's all-spaces
 * automations, and a space's when that person is the only one who reads the
 * space, so what it writes is theirs alone (`personalRequestOwner`).
 */
export async function onlyItsPersonsAutomations<
  T extends { createdBy: string; workspaceId: string | null },
>(candidates: T[], eventType: string, subjectId: string): Promise<T[]> {
  if (!eventType.startsWith("proposal.") || !isUuid(subjectId))
    return candidates;
  if (candidates.length === 0) return candidates;
  const row = await db.query.proposals.findFirst({
    where: (p, { eq }) => eq(p.id, subjectId),
    columns: {
      targetType: true,
      proposalType: true,
      subjectUserId: true,
      workspaceId: true,
      createdBy: true,
      data: true,
    },
  });
  const owner = row ? personalRequestOwner(row) : undefined;
  if (owner === undefined) return candidates;
  const persons = await personsOfOwners(
    db,
    candidates.map((a) => a.createdBy)
  );
  const person = owner && (await personOfOwner(db, owner));
  if (!person) return [];
  const theirsAlone = new Map<string, boolean>();
  for (const { workspaceId } of candidates) {
    if (!workspaceId || theirsAlone.has(workspaceId)) continue;
    const readers = await peopleReadingSpace(db, workspaceId);
    theirsAlone.set(
      workspaceId,
      readers.every((reader) => reader === person)
    );
  }
  return candidates.filter((a) =>
    a.workspaceId
      ? theirsAlone.get(a.workspaceId)
      : persons.get(a.createdBy) === person
  );
}

export async function resolveEventProjectIds(input: {
  eventType: string;
  subjectId: string;
  data: Record<string, unknown> | undefined;
  entityId: string | undefined;
}): Promise<ReadonlySet<string> | null> {
  const { eventType, subjectId, data, entityId } = input;
  const ids = new Set<string>();
  if (!inRuleScopeFamily("projectId", eventType)) return ids;
  try {
    if (entityId) {
      const rows = await db.query.relations.findMany({
        where: (r, { and, eq }) =>
          and(eq(r.sourceEntityId, entityId), eq(r.type, BELONGS_TO_PROJECT)),
        columns: { targetEntityId: true },
      });
      for (const row of rows) {
        if (row.targetEntityId) ids.add(row.targetEntityId);
      }
    }
    const channelId = data?.channelId;
    if (
      (eventType.startsWith("channel_message.") ||
        eventType.startsWith("external_message.")) &&
      isUuid(channelId)
    ) {
      const channel = await db.query.channels.findFirst({
        where: (c, { eq }) => eq(c.id, channelId),
        columns: { projectId: true },
      });
      if (channel?.projectId) ids.add(channel.projectId);
    }
    if (eventType.startsWith("focus_session.") && isUuid(subjectId)) {
      const session = await db.query.focusSessions.findFirst({
        where: (f, { eq }) => eq(f.id, subjectId),
        columns: { projectId: true },
      });
      if (session?.projectId) ids.add(session.projectId);
    }
    if (eventType.startsWith("proposal.") && isUuid(subjectId)) {
      const proposal = await db.query.proposals.findFirst({
        where: (p, { eq }) => eq(p.id, subjectId),
        columns: { projectId: true },
      });
      if (proposal?.projectId) ids.add(proposal.projectId);
    }
    return ids;
  } catch (err) {
    logger.warn(
      { err, eventType, subjectId },
      "Project membership read failed — project-scoped rules will NOT fire for this event"
    );
    return null;
  }
}

/**
 * Workspace-ID floor for a pod-wide (null-workspace) inbound: the acting user's
 * accessible workspaces — explicit memberships (an agent's are its person's,
 * `membershipHolderIds`) PLUS pod-visible / pod-joinable source workspaces. Mirrors `getUserAccessibleWorkspaceIds`
 * (@synap/api → hub-protocol/rest/_shared), which is NOT importable from
 * @synap/jobs without a circular @synap/api ← @synap/jobs dependency, so the
 * canonical predicate is replicated here against the same tables.
 */
async function getAccessibleWorkspaceFloor(userId: string): Promise<string[]> {
  const memberRows = await db
    .select({ workspaceId: workspaceMembers.workspaceId })
    .from(workspaceMembers)
    .where(inArray(workspaceMembers.userId, membershipHolderIds(userId)));
  const ids = new Set(memberRows.map((r) => r.workspaceId));

  const podReadable = await db
    .select({ workspaceId: workspaces.id })
    .from(workspaces)
    // The ONE pod-visible door (Sites W2): a guest owner reads no pod-visible
    // workspace, so an automation can never widen past its owner's floor.
    .where(podVisibleWorkspaceWhere(userId));
  for (const row of podReadable) ids.add(row.workspaceId);

  return Array.from(ids);
}

/**
 * The automations an outside message may start: those whose person reads the
 * conversation it came in (`canUserSeeChannel`, the one channel floor). The
 * event carries the message, so it goes to who reads it (founder decision
 * eff3f76e, 2026-12-26).
 * The person whose message it is needs no read. An event that names no channel,
 * or an automation nobody owns, starts nothing of anybody else's. A failed read
 * throws: the job is retried, never fired on a guess.
 */
export async function dropNotReadingTheConversation<
  T extends { id: string; createdBy: string },
>(
  candidates: T[],
  eventActorIds: readonly string[],
  channelId: unknown
): Promise<T[]> {
  const actors = new Set(eventActorIds);
  const foreign = candidates.filter((a) => !actors.has(a.createdBy));
  if (foreign.length === 0) return candidates;

  const persons = await personsOfOwners(
    db,
    foreign.map((a) => a.createdBy)
  );
  const reads = new Map<string, boolean>();
  for (const person of new Set(persons.values())) {
    if (!person || typeof channelId !== "string") continue;
    reads.set(person, await canUserSeeChannel(db, channelId, person));
  }
  return candidates.filter((a) => {
    if (actors.has(a.createdBy)) return true;
    const person = persons.get(a.createdBy);
    if (person && reads.get(person)) return true;
    logger.info(
      { automationId: a.id },
      "Skipping automation — the person it runs for does not read this conversation"
    );
    return false;
  });
}

/** The events the conversation rules judge (`dropNotReadingTheConversation`). */
export function conversationRulesApply(eventType: string): boolean {
  return eventType.startsWith("external_message.");
}

/**
 * The conversation a message event names, when the conversation rules judge
 * it: who reads it (`dropNotReadingTheConversation`) and whether everybody
 * where the run happens does (`dropUnsharedConversation`), decision eff3f76e.
 * Such an event is theirs to decide, not the record it is filed on. Undefined
 * when they judge nothing (not a message, or one naming no conversation): the
 * record check then applies. A conversation that is gone is still judged: no
 * one reads it, so nobody else's automation starts.
 */
export function conversationJudged(
  eventType: string,
  data: Record<string, unknown> | undefined
): string | undefined {
  if (!conversationRulesApply(eventType)) return undefined;
  const channelId = data?.channelId;
  return typeof channelId === "string" && channelId.length > 0
    ? channelId
    : undefined;
}

/**
 * The automations an event about a RECORD may start: those whose person may
 * read that record, by the entity read floor every reader of the pod applies
 * (`readableObjectIds`, the `entities` rule the API registers). A record kept
 * for its person, in no space, can be announced in the space it was written
 * from, or reach every space of its person (a role attach, a pod-wide
 * subject); another member's automation there must not start on it.
 *
 * The record is `deriveEventScopeEntityId`'s: the entity the event is about,
 * deletes included. A session's event is judged the same way on its session
 * (`type`), by the session read rule. No such entity: nothing to judge, all kept. The person
 * whose event it is needs no read, as for a conversation
 * (`dropNotReadingTheConversation`). An automation whose person no longer
 * has a seat in its space (`automationOwnerHasSpaceAccess`) is paused here
 * with the reason its person sees (`pauseAutomationOwnerLeftSpace`, the
 * executor's own pause), and starts no run: a run would hold the event's
 * fields. Never stopped in silence. An automation nobody owns, or a record
 * that is no longer there, starts nothing of anybody else's. A failed read, or
 * a process that never registered the rule, throws: the job is retried, never
 * fired on a guess nor dropped.
 */
export async function dropNotReadingTheRecord<
  T extends { id: string; createdBy: string; workspaceId: string | null },
>(
  candidates: T[],
  eventActorIds: readonly string[],
  recordId: string | undefined,
  type: ReadFloorType = "entity"
): Promise<T[]> {
  if (!recordId || !isUuid(recordId)) return candidates;
  const actors = new Set(eventActorIds);
  const foreign = candidates.filter((a) => !actors.has(a.createdBy));
  if (foreign.length === 0) return candidates;

  const seated = new Map<string, boolean>();
  for (const a of foreign) {
    const key = `${a.createdBy}|${a.workspaceId ?? ""}`;
    if (seated.has(key)) continue;
    seated.set(
      key,
      await automationOwnerHasSpaceAccess(db, {
        ownerId: a.createdBy,
        workspaceId: a.workspaceId,
      })
    );
  }
  const persons = await personsOfOwners(
    db,
    foreign.map((a) => a.createdBy)
  );
  const reads = new Map<string, boolean>();
  for (const person of new Set(persons.values())) {
    if (!person) continue;
    const readable = await readableObjectIds(db, type, person, [recordId]);
    reads.set(person, readable.has(recordId));
  }
  for (const a of foreign) {
    if (seated.get(`${a.createdBy}|${a.workspaceId ?? ""}`)) continue;
    logger.warn(
      { automationId: a.id, workspaceId: a.workspaceId },
      "Automation paused: the person it runs for is no longer a member of its space"
    );
    await pauseAutomationOwnerLeftSpace(db, a.id);
  }
  return candidates.filter((a) => {
    if (actors.has(a.createdBy)) return true;
    if (!seated.get(`${a.createdBy}|${a.workspaceId ?? ""}`)) return false;
    const person = persons.get(a.createdBy);
    if (person && reads.get(person)) return true;
    logger.info(
      { automationId: a.id },
      "Skipping automation — the person it runs for does not read what the event is about"
    );
    return false;
  });
}

/**
 * Which of those automations would have a run read by somebody who does not
 * read `id`: everybody who reads what a run writes is asked (`runReaders`, who
 * the run's own reads ask: the space's people, and the pod's members for one
 * that reads the whole pod). A run in no space, or where its person is alone,
 * is read by its person only. A failed read throws, as above.
 */
async function notReadByItsRunsReaders(
  candidates: ReadonlyArray<{
    id: string;
    createdBy: string;
    triggerConfig: unknown;
    workspaceId: string | null;
  }>,
  type: "entity" | "focus_session" | "track",
  id: string,
  run: {
    spaceOf: (automationWorkspaceId: string | null) => string | null;
    /** One event asks who reads a space once. */
    asked: ReadersAsked;
    /** Judged as runs of this scope; absent, each by its own. */
    readScope?: AutomationReadScope;
  }
): Promise<ReadonlySet<string>> {
  // Every one keys on a uuid `id`, the only column read here.
  const table = {
    entity: entities,
    focus_session: focusSessions,
    track: projectTracks,
  }[type] as typeof entities;
  // One read per distinct (space, owner, read scope).
  const reads = new Map<string, boolean>();
  const unread = new Set<string>();
  for (const automation of candidates) {
    const workspaceId = run.spaceOf(automation.workspaceId);
    const readScope = run.readScope ?? readScopeOf(automation.triggerConfig);
    const key = `${workspaceId ?? ""}|${automation.createdBy}|${readScope}`;
    if (!reads.has(key)) {
      const people = await runReaders({
        workspaceId,
        ownerId: automation.createdBy,
        readScope,
        asked: run.asked,
      });
      const found = people
        ? await db
            .select({ id: table.id })
            .from(table)
            .where(
              and(
                eq(table.id, id),
                everybodyReadsClause(type, table.id, people)
              )
            )
        : null;
      reads.set(key, found === null || found.length > 0);
    }
    if (!reads.get(key)) unread.add(automation.id);
  }
  return unread;
}

/**
 * The session or goal an event is about, whose readers decide it: a session's
 * own events, and those of its outputs and its runs; a goal's.
 */
export function workJudged(
  eventType: string,
  subjectId: string,
  data: Record<string, unknown> | undefined
): { type: "focus_session" | "track"; id: string } | undefined {
  const family = eventType.split(".")[0];
  const type = family === "track" ? "track" : "focus_session";
  const id =
    family === "track" || family === "focus_session"
      ? subjectId
      : family === "slot" || family === "playbook_run"
        ? data?.sessionId
        : undefined;
  return isUuid(id) ? { type, id } : undefined;
}

/**
 * The steps an event's playbook declares, as the people of `space` know them:
 * a playbook of another space tells them nothing. None when it names none.
 */
async function playbookStepsOf(
  playbookId: unknown
): Promise<(space: string | null) => string[]> {
  if (!isUuid(playbookId)) return () => [];
  const [playbook] = await db
    .select({ workspaceId: playbooks.workspaceId, stages: playbooks.stages })
    .from(playbooks)
    .where(eq(playbooks.id, playbookId));
  if (!playbook) return () => [];
  const steps = declaredStageKeys(
    playbook.stages as Parameters<typeof declaredStageKeys>[0]
  );
  return (space) =>
    playbook.workspaceId === null || playbook.workspaceId === space
      ? steps
      : [];
}

/**
 * Of the automations a message starts, those whose run is handed the message
 * without the record it is filed on (`messageInputWithoutRecord`): its person
 * does not read that record (the person whose event it is reads their own), or
 * somebody who reads the run does not (`notReadByItsRunsReaders`, as for every
 * record's event). A failed read throws, before any run is made.
 */
async function notReadingTheMessagesRecord(
  automationsStarted: Parameters<typeof notReadByItsRunsReaders>[0],
  eventActorIds: readonly string[],
  event: {
    entityId: string | undefined;
    subjectId: string;
    data: Record<string, unknown> | undefined;
  },
  run: Parameters<typeof notReadByItsRunsReaders>[3]
): Promise<ReadonlySet<string>> {
  // Filed on something that is no entity: its subject names that thing.
  const recordId =
    event.entityId ??
    (event.subjectId !== event.data?.channelId ? event.subjectId : undefined);
  if (!recordId || automationsStarted.length === 0) return new Set();
  const withheld = new Set(
    isUuid(recordId)
      ? await notReadByItsRunsReaders(
          automationsStarted,
          "entity",
          recordId,
          run
        )
      : []
  );
  const foreign = automationsStarted.filter(
    (a) => !withheld.has(a.id) && !eventActorIds.includes(a.createdBy)
  );
  if (foreign.length === 0) return withheld;
  const persons = await personsOfOwners(
    db,
    foreign.map((a) => a.createdBy)
  );
  const readers = new Set<string>();
  for (const person of new Set(persons.values())) {
    if (!person || !isUuid(recordId)) continue;
    const readable = await readableObjectIds(db, "entity", person, [recordId]);
    if (readable.has(recordId)) readers.add(person);
  }
  for (const a of foreign) {
    if (!readers.has(persons.get(a.createdBy) ?? "")) withheld.add(a.id);
  }
  return withheld;
}

/**
 * An automation set to read the whole pod does not start on a record its own
 * space reads when somebody on the pod does not: its person is told, and only
 * they are (`tellLeftOut`). One the space itself does not all read is not said.
 */
async function tellStoppedByThePod(
  stopped: Parameters<typeof notReadByItsRunsReaders>[0],
  recordId: string,
  run: Parameters<typeof notReadByItsRunsReaders>[3]
): Promise<void> {
  const readsThePod = stopped.filter(
    (a) => readScopeOf(a.triggerConfig) === "pod"
  );
  if (readsThePod.length === 0) return;
  const notInTheSpace = await notReadByItsRunsReaders(
    readsThePod,
    "entity",
    recordId,
    { ...run, readScope: DEFAULT_AUTOMATION_READ_SCOPE }
  );
  for (const automation of readsThePod) {
    if (notInTheSpace.has(automation.id)) continue;
    await tellLeftOut({
      automationId: automation.id,
      ownerId: automation.createdBy,
      workspaceId: run.spaceOf(automation.workspaceId),
      what: "record_start",
    });
  }
}

/**
 * Of the automations whose person reads the conversation, those a message may
 * start in the space they would run in: everybody there reads it too
 * (`channelsEverybodyReads`), or its person is alone there. The person of one
 * that does not start is told, and only they are.
 */
export async function dropUnsharedConversation<
  T extends { id: string; createdBy: string; workspaceId: string | null },
>(
  candidates: T[],
  channelId: unknown,
  runsIn: (automation: T) => string | null
): Promise<T[]> {
  const kept: T[] = [];
  const persons = await personsOfOwners(
    db,
    candidates.map((a) => a.createdBy)
  );
  for (const automation of candidates) {
    const where = runsIn(automation);
    const everybody =
      typeof channelId === "string"
        ? await channelsEverybodyReads(db, [channelId], {
            workspaceId: where,
            knownReader:
              persons.get(automation.createdBy) ?? automation.createdBy,
          })
        : new Set<unknown>();
    if (everybody.has(channelId)) {
      kept.push(automation);
      continue;
    }
    logger.info(
      { automationId: automation.id, workspaceId: where },
      "Skipping automation — the conversation is not shared with everybody who would read its run"
    );
    await tellLeftOut({
      automationId: automation.id,
      ownerId: automation.createdBy,
      workspaceId: where,
      what: typeof channelId === "string" ? "start" : "unnamed",
    });
  }
  return kept;
}

/**
 * WHICH no-space events fan out to the automations of EVERY space in the
 * actor's floor. Any other event that belongs to no space starts only
 * automations that cover all spaces (`workspace_id IS NULL`): one that
 * belongs to a space must not start on it (founder, 2026-12-28).
 *
 * The fan-out set: an inbound message (a pod-wide Discord turn), a role
 * attach (a role is pod-wide when its record was captured outside a space,
 * and its `created` activator fires on it), a pod-wide subject, and an
 * observation (`dev.*`, `ci.*`), which has always reached every space.
 */
export function noSpaceEventReachesEverySpace(event: {
  eventType: string;
  podWideSubject?: boolean;
}): boolean {
  return (
    event.podWideSubject === true ||
    event.eventType.startsWith("external_message.") ||
    event.eventType === "entity_facet.attach.completed" ||
    isObservationFactType(event.eventType)
  );
}

/**
 * Drop each POD-WIDE candidate that must not run for this event.
 *
 * In a space: one that answers ONLY because its `triggerConfig.audience` is
 * `everyone` (its owner is not one of `eventActorIds`), when the automation's
 * person cannot see the space. Such a run executes in the event's space
 * (`fireAutomation`) and the executor's offboarding check passes trivially for
 * a pod-wide automation, so this is where "do not widen data access" holds.
 *
 * In NO space: every one whose owner is not one of `eventActorIds`, `everyone`
 * included. There is no space to check them against, and one member's no-space
 * things must never start another member's automation.
 *
 * Fails CLOSED: an owner that stands for no person (a system owner, an agent
 * nobody owns) has no floor to check and is dropped. Reads: one users read for
 * all such candidates, then one floor per distinct person (bounded by the
 * pod's members, never per automation).
 * Exported for the surfaces that replay the matcher (`channel-stack.ts`).
 */
export async function dropAudienceOutsideOwnerFloor<
  T extends {
    id: string;
    workspaceId: string | null;
    createdBy: string;
    triggerConfig: unknown;
  },
>(
  candidates: T[],
  eventActorIds: readonly string[],
  eventWorkspaceId: string | null
): Promise<T[]> {
  const actors = new Set(eventActorIds);
  if (eventWorkspaceId == null) {
    return candidates.filter(
      (a) => a.workspaceId != null || actors.has(a.createdBy)
    );
  }
  const foreign = candidates.filter((a) => {
    if (a.workspaceId != null || actors.has(a.createdBy)) return false;
    const audience = readAutomationAudience(a.triggerConfig);
    return audience.ok && audience.value === "everyone";
  });
  if (foreign.length === 0) return candidates;

  const persons = await personsOfOwners(
    db,
    foreign.map((a) => a.createdBy)
  );
  const seesSpace = new Map<string, boolean>();
  for (const person of new Set(persons.values())) {
    if (!person) continue;
    const floor = await getAccessibleWorkspaceFloor(person);
    seesSpace.set(person, floor.includes(eventWorkspaceId));
  }
  const refused = new Set(
    foreign
      .filter((a) => {
        const person = persons.get(a.createdBy);
        return !person || !seesSpace.get(person);
      })
      .map((a) => a.id)
  );
  if (refused.size === 0) return candidates;
  for (const id of refused) {
    logger.info(
      { automationId: id, workspaceId: eventWorkspaceId },
      "Skipping automation — audience 'everyone', but the person it runs for cannot see this space"
    );
  }
  return candidates.filter((a) => !refused.has(a.id));
}

/**
 * Main handler: match an event against all active automations in the workspace.
 */
export async function handleAutomationTriggerMatch(job: {
  data: TriggerMatchPayload;
}): Promise<void> {
  const {
    eventType,
    subjectId,
    userId,
    workspaceId,
    data,
    producerAgentUserId,
  } = job.data;

  // The triggering `events` row id, when the producer named one. Normalized to
  // undefined for anything that is not a plain non-empty string so a malformed
  // payload writes NULL (no claim) rather than a junk provenance pointer.
  const triggerEventId =
    typeof job.data.eventId === "string" && job.data.eventId.trim().length > 0
      ? job.data.eventId.trim()
      : undefined;
  // A durable event (`event_outbox`, plan E2): its id is the fact's, and the
  // claim fingerprint (`resolveAutomationEventFingerprintId`).
  const durable = job.data.durable === true;
  const factKey =
    typeof job.data.factKey === "string" && job.data.factKey.trim().length > 0
      ? job.data.factKey.trim()
      : null;

  // ── F2 depth floor across the agent boundary ───────────────────────────
  // An agent's Hub writes carry the focus session (sessionId) but NO
  // automationContext, so a cron→agent→write→automation chain would reset to
  // depth 0 and could loop unbounded — the depth cap is blind across
  // the agent boundary. When the event has a session and no explicit context,
  // re-derive the chain context stamped on that session at A2AI-trigger time
  // (executePlaybookRun) so the depth + cycle guards see the TRUE chain.
  // The chain as THE cause record (R2): the event's `cause` (or, one
  // release, its older `automationContext`), else the one stamped on the
  // event's session (`utils/run-session-chain.ts`: an automation run's own
  // session, a playbook session it opened, an agent woken into one).
  let cause = chainCauseOf(job.data);
  if (!cause && job.data.sessionId) {
    cause = await sessionChainCause(job.data.sessionId);
  }

  // ── Chain depth check ──────────────────────────────────────────────────
  // THE depth gate, the same one a reaction's move takes. Read here for the
  // whole event, before process sync, as it always was: a chain at the cap
  // syncs no process and lists no automation. `decideDispatch` reads the same
  // gate again per candidate below (its own contract, shared with the
  // reactions worker); here that second read never refuses.
  const currentDepth = cause?.depth ?? 0;
  if (!chainAllowsNextLink(cause)) {
    logger.warn(
      {
        eventType,
        workspaceId,
        chainDepth: currentDepth,
        chainId: cause?.chainId,
      },
      "Automation chain depth limit reached — skipping trigger matching"
    );
    return;
  }

  // A no-space event outside the fan-out set starts all-spaces automations
  // only, and does nothing else it did not already do.
  const allSpacesOnly =
    workspaceId == null &&
    !noSpaceEventReachesEverySpace({
      eventType,
      podWideSubject: job.data.podWideSubject,
    });

  // ── Process engine (no automation row involved) ────────────────────────
  // A subject entering a status moves its open runs to the matching stage; a
  // rejected stage gate returns its run to `onFail`. Both advance through the
  // ONE advance door. A follow never writes the status back and ignores stale
  // events (process-sync.ts LOOP GUARD) — that, not the depth floor, is what
  // bounds a status↔stage chain: a user-started run has no chain context.
  // Non-fatal: never blocks the matching below.
  // Not for `allSpacesOnly`: a follow advances a session that may belong to a
  // space, whose own automations would then start on a no-space thing.
  if (!allSpacesOnly) {
    try {
      await syncProcessOnEvent({
        eventType,
        subjectId,
        userId,
        workspaceId,
        data: data as Record<string, unknown> | undefined,
        producerAgentUserId: producerAgentUserId ?? null,
      });
    } catch (err) {
      logger.warn(
        { err, eventType, subjectId },
        "process sync failed (non-fatal)"
      );
    }
  }

  // ── Find matching automations ──────────────────────────────────────────
  // Pod-wide inbound: a null event workspace (a shared / external channel with
  // `workspaceId = NULL`) means "match across the acting user's accessible
  // workspace floor" — `eq(workspaceId, NULL)` matches nothing. A non-null event
  // workspace keeps the single-workspace scope. An empty floor yields
  // `inArray(..., [])` = false, i.e. no workspace-scoped matches.
  //
  // POD-WIDE AUTOMATIONS (`automations.workspace_id IS NULL`) are selected in
  // BOTH branches. Neither `eq(col, <id>)` nor `IN (<floor>)` can ever match a
  // NULL column, so without the explicit `isNull` branch a pod-wide automation
  // could never fire for any event — the same trap `userVisibleWhere`
  // (api/src/utils/user-visible-where.ts) avoids with its leading
  // `isNull(workspaceIdColumn)` branch, and the same rule playbooks apply in
  // `matchForEntity` ("a pod-wide (NULL-workspace) template-seeded playbook MUST
  // match for any workspace's entity"). A pod-wide automation is owner-implicit
  // config (routers/automations.ts create: "Pod-wide (no workspaceId) is
  // owner-implicit"), so its scope is the pod.
  //
  // Not a cross-workspace leak: `fireAutomation` runs each match in the EVENT's
  // workspace (`workspaceId ?? automationWorkspaceId`), and the executor scopes
  // every read to `workspaceId` ∪ pod-wide globals. A pod-wide automation firing
  // on workspace W's event therefore sees exactly what an automation defined in
  // W sees — it gains no access to any other workspace. On an event in no
  // space it runs in no space, and reads only things with no space.
  //
  // PERSON BOUND on the pod-wide branch (decision 782c862e, founder
  // 2026-11-16; finding 54095e11). A bare `isNull(workspace_id)` is bounded by
  // nothing: on a multi-member pod user A's pod-wide automation would fire on
  // user B's events, A's flow executing inside B's run. So a pod-wide
  // automation answers to its PERSON: the event's actor is resolved to the
  // person it acts for (an agent of P counts as P), and the automation's owner
  // is matched against that person and every agent they own. This used to be
  // `createdBy = userId`, which an agent-authored automation (createdBy = the
  // agent) could never meet: an event by its person, or a fact recorded by
  // another of its person's agents, carried a different id, and nothing fired.
  // An automation whose `triggerConfig.audience` is `everyone` answers to any
  // member's events instead; `dropAudienceOutsideOwnerFloor` below refuses
  // such a run in a space its person cannot see, so no data access widens.
  // The predicate is shared with every replay (`podWideAutomationAnswersTo`).
  const eventActorIds = await actorsOfSamePerson(db, userId);
  const podWideMatch = podWideAutomationAnswersTo(eventActorIds);

  // A POD-WIDE SUBJECT announced from a space (`podWideSubject`: a shared role
  // such as `client`, attached from the CRM) is matched in that space AND
  // across the actor's floor (an agent's: its person's spaces), as a pod-wide
  // event is. The lens stays in the set even when the actor's person is no
  // member of it, so every rule that fired before still fires; the floor adds
  // the other spaces that react to the role (Operations' « Onboard a
  // client »). Each match runs in its own space (`fireAutomation`), so no
  // space's rule reads another space.
  const podWideSubject = job.data.podWideSubject === true;
  const workspaceMatch = allSpacesOnly
    ? podWideMatch
    : workspaceId != null && !podWideSubject
      ? or(eq(automations.workspaceId, workspaceId), podWideMatch)
      : or(
          inArray(
            automations.workspaceId,
            Array.from(
              new Set([
                ...(workspaceId != null ? [workspaceId] : []),
                ...(await getAccessibleWorkspaceFloor(userId)),
              ])
            )
          ),
          podWideMatch
        );

  const activeAutomations = await db
    .select({
      id: automations.id,
      triggerConfig: automations.triggerConfig,
      workspaceId: automations.workspaceId,
      createdBy: automations.createdBy,
      // Carries `metadata.ruleId` for a rule-compiled automation — the key
      // `dropExpiredRuleAutomations` batches its expiry lookup on.
      metadata: automations.metadata,
    })
    .from(automations)
    .where(
      and(
        workspaceMatch,
        eq(automations.status, "active"),
        eq(automations.triggerType, "event")
      )
    );

  // ── Playbook-scoped automations (sessionId → playbook → composed automations) ──
  // When the event carries a sessionId, resolve its playbook and ALSO select
  // automations composed into that playbook. These fire IN ADDITION TO the
  // active workspace-scoped automations above — they supplement, not replace.
  //
  // Source of truth: `playbook_automations`, the ONE playbook → automation link
  // (0425; `services/playbooks/playbook-automation-links.ts`). The legacy
  // `links` (`automation --member_of--> playbook`) fallback is gone: 0179 and
  // 0425 backfilled every such edge into the join table, and since 0425 no
  // writer creates one (a link write of that shape lands as the join row).
  let playbookScopedAutomations: typeof activeAutomations = [];
  if (job.data.sessionId) {
    try {
      const sessionId = job.data.sessionId;
      const session = await db.query.focusSessions.findFirst({
        where: (fields, { eq }) => eq(fields.id, sessionId),
        columns: { playbookId: true },
      });
      const playbookId = session?.playbookId;
      if (playbookId) {
        const joinRows = await db
          .select({ automationId: playbookAutomations.automationId })
          .from(playbookAutomations)
          .where(composedIntoPlaybookWhere(playbookId));

        const playbookAutoIds = Array.from(
          new Set(joinRows.map((r) => r.automationId))
        );

        if (playbookAutoIds.length > 0) {
          playbookScopedAutomations = await db
            .select({
              id: automations.id,
              triggerConfig: automations.triggerConfig,
              workspaceId: automations.workspaceId,
              createdBy: automations.createdBy,
              // Carries `metadata.ruleId` for a rule-compiled automation — the key
              // `dropExpiredRuleAutomations` batches its expiry lookup on.
              metadata: automations.metadata,
            })
            .from(automations)
            .where(
              and(
                inArray(automations.id, playbookAutoIds),
                // Composition names no space: hold the no-space rule here too.
                allSpacesOnly ? podWideMatch : undefined,
                eq(automations.status, "active"),
                eq(automations.triggerType, "event")
              )
            );
        }
      }
    } catch (err) {
      // Best-effort: playbook-scoped automations are a supplement. If the
      // resolution fails, workspace-wide automations still fire.
      logger.warn(
        { err, sessionId: job.data.sessionId },
        "Failed to resolve playbook-scoped automations — proceeding with workspace-wide only"
      );
    }
  }

  // Dedupe the two automation sets by id — a workspace-wide automation that is
  // ALSO playbook-scoped, or an automation present in both the join table and
  // the legacy link fallback, must fire exactly once.
  const seenAutomationIds = new Set<string>();
  const allAutomations: typeof activeAutomations = [];
  for (const automation of [
    ...activeAutomations,
    ...playbookScopedAutomations,
  ]) {
    if (seenAutomationIds.has(automation.id)) continue;
    seenAutomationIds.add(automation.id);
    allAutomations.push(automation);
  }
  const mayStart = await onlyItsPersonsAutomations(
    [...allAutomations],
    eventType,
    subjectId
  );
  allAutomations.splice(0, allAutomations.length, ...mayStart);

  // ── Webhook-triggered automations ──────────────────────────────────────
  // An inbound webhook arrives here as `external_webhook.received.completed`,
  // emitted by the AUTHENTICATED ingress (routers/webhooks-inbound.ts
  // `/api/webhooks/inbound/:subscriptionId`), which has already HMAC-verified
  // the caller against the subscription's per-subscription secret. The event
  // carries `data = { subscriptionId, payload, event?, deliveryId? }`. It fires
  // automations with triggerType="webhook" whose
  // triggerConfig.webhookSubscriptionId equals the delivering subscription,
  // narrowed by its event filter (`webhookEvents` / `webhookActions`, applied
  // below before any run) — so these are selected
  // separately, but fired through the SAME run-creation door as event/cron/
  // manual runs (see `fireAutomation` below). Scoped by `workspaceMatch`
  // (identical to the event set) so a subscription can only fire automations in
  // its own workspace lens.
  const webhookSubscriptionId =
    eventType === "external_webhook.received.completed"
      ? (data?.subscriptionId as string | undefined)
      : undefined;
  let webhookAutomations: typeof activeAutomations = [];
  if (webhookSubscriptionId) {
    webhookAutomations = await db
      .select({
        id: automations.id,
        triggerConfig: automations.triggerConfig,
        workspaceId: automations.workspaceId,
        createdBy: automations.createdBy,
        // Carries `metadata.ruleId` for a rule-compiled automation — the key
        // `dropExpiredRuleAutomations` batches its expiry lookup on.
        metadata: automations.metadata,
      })
      .from(automations)
      .where(
        and(
          workspaceMatch,
          eq(automations.status, "active"),
          eq(automations.triggerType, "webhook"),
          drizzleSql`${automations.triggerConfig}->>'webhookSubscriptionId' = ${webhookSubscriptionId}`
        )
      );
  }

  // ── Drop automations whose RULE has expired ────────────────────────────
  // Applied to the CANDIDATE SET, before the match loop — deliberately not
  // inside the decision predicates, which stay pure (`services/rules/dry-run.ts`
  // replays real history through those same exported predicates and would break
  // the moment one of them did I/O).
  //
  // COST: at most ONE extra query per match cycle, and only when at least one
  // candidate actually carries `metadata.ruleId` — an event whose candidates are
  // all ordinary automations pays a `Map` build over a list already in memory
  // and nothing else. No per-candidate lookup, so no N+1. The alternative — a
  // correlated `NOT EXISTS` over `skills` welded into all three candidate
  // selects — would be paid on EVERY event including the overwhelming majority
  // with no rule-backed automation at all, and would have to re-derive the
  // expiry predicate in a second SQL dialect.
  //
  // The AUTHORITATIVE row is read every cycle rather than a copy stamped onto
  // the automation: a stamped expiry is a snapshot that goes stale the moment a
  // rule is renewed or shortened, and this repo's recurring defect is exactly a
  // marker asserting something nobody re-checked.
  const expiredRuleIds = await loadExpiredRuleIds(
    [...allAutomations, ...webhookAutomations].map((a) => a.metadata)
  );
  if (expiredRuleIds.size > 0) {
    const drop = (list: typeof allAutomations): typeof allAutomations =>
      list.filter((a) => {
        const ruleId = ruleIdOfAutomation(a.metadata);
        if (!ruleId || !expiredRuleIds.has(ruleId)) return true;
        logger.info(
          { automationId: a.id, ruleId, eventType },
          "Skipping automation — the rule that created it has expired (rule stays visible; it just stops acting)"
        );
        return false;
      });
    const keptEvent = drop(allAutomations);
    allAutomations.length = 0;
    allAutomations.push(...keptEvent);
    webhookAutomations = drop(webhookAutomations);
  }

  // ── `everyone` automations: only in a space their person can see ───────
  // A pod-wide automation admitted by audience `everyone` (not by its owner)
  // runs in the EVENT's workspace; when its person cannot see that space it
  // would read data its person cannot. Refused here, per event, never paused.
  if (allAutomations.length > 0 || webhookAutomations.length > 0) {
    // A copy: the helper hands back its input when it drops nothing, and the
    // in-place refill below would otherwise empty the very array it reads.
    const keptEvent = await dropAudienceOutsideOwnerFloor(
      [...allAutomations],
      eventActorIds,
      workspaceId ?? null
    );
    allAutomations.length = 0;
    allAutomations.push(...keptEvent);
    webhookAutomations = await dropAudienceOutsideOwnerFloor(
      webhookAutomations,
      eventActorIds,
      workspaceId ?? null
    );
  }

  // Pod-wide events (null event workspace) run each matched automation IN ITS
  // OWN workspace; for the non-null path this equals `workspaceId`, unchanged.
  // A pod-wide SUBJECT announced from a space runs each match in its own
  // space too, and a pod-wide automation in that lens (as before).
  // NULL = a no-space event and an all-spaces automation: the run is in no
  // space, like a scheduled all-spaces run.
  const runSpaceOf = (automationWorkspaceId: string | null): string | null =>
    podWideSubject
      ? (automationWorkspaceId ?? workspaceId)
      : (workspaceId ?? automationWorkspaceId);

  if (allAutomations.length === 0 && webhookAutomations.length === 0) return;

  // The entity this EVENT is about — the durable per-run lens `resolveRunChannel`
  // reads for `resultRouting: "per_entity"`. A property of the event, not of the
  // automation, so it is derived once and stamped on every run this event opens.
  // `undefined` for an event with no entity subject (a per_entity automation then
  // degrades to its per-type feed, which is the intended fallback).
  const subjectEntityId = deriveEventSubjectEntityId({
    eventType,
    subjectId,
    data,
  });

  // Normalized message view, derived ONCE from either physical message payload.
  // Read by shape predicates AND exposed to the fired automation as
  // `{{trigger.message.*}}`. `undefined` for a non-message event.
  const messageEnvelope = deriveMessageEnvelope(eventType, data);

  // Scope facts once per event; membership reads only if a candidate is project-scoped.
  const scopeEntityId = deriveEventScopeEntityId({
    eventType,
    subjectId,
    data,
  });
  const needsProjectMembership = allAutomations.some(
    (a) =>
      typeof (a.triggerConfig as AutomationTriggerConfig | null)?.projectId ===
      "string"
  );
  const scopeFacts: EventScopeFacts = {
    entityId: scopeEntityId,
    projectIds: needsProjectMembership
      ? await resolveEventProjectIds({
          eventType,
          subjectId,
          data,
          entityId: scopeEntityId,
        })
      : null,
    sampleProjectIds: await resolveEventSampleProjectIds(
      eventType,
      scopeEntityId
    ),
  };

  const boss = getBoss();

  // ── THE run-creation door ──────────────────────────────────────────────
  // Insert the automation_run row, enqueue automation-execute, bump stats.
  // Shared by BOTH the event-matched loop and the webhook-matched loop below,
  // so a webhook-triggered run is byte-identical to an event/cron/manual run:
  // same executor, same governance, run-as-owner via `triggeredBy` (the
  // subscription owner's userId for an inbound webhook, since it carries no
  // chain). Do NOT hand-roll a second insertion path.
  async function fireAutomation(
    automationId: string,
    automationWorkspaceId: string | null,
    triggerPayload: Record<string, unknown>,
    runSubjectEntityId: string | undefined,
    triggerConfig: unknown
  ): Promise<void> {
    const runWorkspaceId = runSpaceOf(automationWorkspaceId);

    // D5 event fingerprint: the exactly-once key of this event for this
    // automation (claimed by the one run-creation door, `fireAutomationRun`).
    const eventFingerprintId = resolveAutomationEventFingerprintId({
      eventType,
      subjectId,
      data,
      durableEventId: durable ? triggerEventId : null,
      factKey,
      trust: typeof job.data.trust === "string" ? job.data.trust : null,
    });
    const claimKey = buildAutomationEventClaimKey({
      automationId,
      eventType,
      subjectEntityId: runSubjectEntityId,
      eventFingerprintId,
    });

    await fireAutomationRun({
      boss,
      automationId,
      runWorkspaceId,
      triggerPayload,
      runSubjectEntityId,
      triggerConfig,
      claimKey,
      cause,
      // A run an automation's chain fired (its write, or a write in a
      // session it stamped) runs as its owner; any other cause (a
      // reaction's move, a later engine's) and no cause run as the event's
      // actor, as before R2 (a reaction's move had no chain then). Named
      // by the one engine that means "system", so a new cause kind falls
      // on the actor's side by default.
      triggeredBy: cause?.by === "automation" ? "system" : userId,
      triggerEventId,
      durable,
      producerAgentUserId: producerAgentUserId ?? null,
      logContext: { eventType },
    });
  }

  // A creation filtered on a field the fact does not carry reads the record.
  const creationData = await loadCreationJudgingData({
    eventType,
    subjectId,
    data,
    workspaceId: workspaceId ?? null,
    origin: job.data.origin,
    automations: allAutomations,
  });

  const viewFor = (
    automation: (typeof allAutomations)[number],
    recordMet: boolean
  ) => {
    const judged = creationData.get(automation.id);
    const view = matchingTriggerView({
      eventType,
      data: judged ?? data,
      config: automation.triggerConfig as AutomationTriggerConfig,
      messageEnvelope,
      scopeFacts,
      origin: job.data.origin,
      recordMet,
    });
    // The run is handed the fact as emitted, never the record's fields.
    return view && judged ? { ...view, data } : view;
  };
  // "...and the record matches", asked only of what everything else matched.
  // Before any run is made: a failed read throws and the whole job is retried.
  const unreadable = new Map<string, string>();
  const [recordMet = new Set<string>()] = await loadRecordClauseMatches({
    events: [{ eventType, subjectId, data }],
    workspaceId: workspaceId ?? null,
    automations: allAutomations.filter(
      (a) => hasRecordClause(a.triggerConfig) && viewFor(a, true) !== null
    ),
    onRefused: (id, reason) => void unreadable.set(id, reason),
  });
  await turnOffUnreadable(unreadable);

  // ── THE decisions: the one dispatcher (`decideDispatch`) ──────────────
  // Per automation, in order: chain depth, self-cycle, then THE trigger
  // decision (sync-origin, pattern, filters, trigger-specific filters, rule
  // scope: one pure function, shared with suggestions), read only once the
  // chain gates pass.
  const eventDecisions = decideDispatch({
    cause,
    automations: allAutomations.map((automation) => ({
      id: automation.id,
      automation,
      match: () => viewFor(automation, recordMet.has(automation.id)),
    })),
  });
  for (const skip of eventDecisions.skippedRuns) {
    if (skip.code === "cycle") {
      logger.info(
        { automationId: skip.candidate.id, eventType },
        "Skipping automation — already in chain (cycle prevention)"
      );
    }
  }

  // Who reads what the event is about: asked of the matched ones only, so an
  // event costs nothing for the others, and nobody is told of one that would
  // not have started.
  let eventRuns = eventDecisions.runs;
  const keepRuns = (kept: ReadonlyArray<{ id: string }>) => {
    const ids = new Set(kept.map((a) => a.id));
    eventRuns = eventRuns.filter((r) => ids.has(r.candidate.id));
  };
  const matched = () => eventRuns.map((r) => r.candidate.automation);
  const itsRuns = { spaceOf: runSpaceOf, asked: new Map() as ReadersAsked };

  // ── A record's event: only automations whose person reads it ──────────
  // Every space and audience rule above judges WHERE an automation may run;
  // this judges WHAT the event is about. Webhook deliveries name no record.
  // A message whose conversation the conversation rules judge below is theirs
  // to decide (decision eff3f76e): the record it is filed on does not.
  // A session's or a goal's event: its readers decide, as its record's do. In
  // a space its words are left out of the input below, so it still starts.
  const work = workJudged(eventType, subjectId, data);
  const about =
    conversationJudged(eventType, data) === undefined
      ? scopeEntityId
      : undefined;
  // A move of a session or a goal names itself as its subject: no record.
  const recordId = about === work?.id ? undefined : about;
  keepRuns(await dropNotReadingTheRecord(matched(), eventActorIds, recordId));
  keepRuns(
    await dropNotReadingTheRecord(
      matched(),
      eventActorIds,
      work?.id,
      work?.type
    )
  );
  // In a space, a record's event starts only what everybody there reads: the
  // run is theirs to read, and its input names the record.
  if (recordId && !work) {
    const unread = await notReadByItsRunsReaders(
      matched(),
      "entity",
      recordId,
      itsRuns
    );
    if (unread.size > 0) {
      logger.info(
        { automationIds: [...unread], eventType },
        "Skipping automations — not everybody who would read their run reads this record"
      );
      await tellStoppedByThePod(
        matched().filter((a) => unread.has(a.id)),
        recordId,
        itsRuns
      );
      keepRuns(matched().filter((a) => !unread.has(a.id)));
    }
  }

  // A message starts only the automations of who reads the conversation, and
  // in a space only when everybody there reads it: the run carries its text.
  if (conversationRulesApply(eventType) && eventRuns.length > 0) {
    keepRuns(
      await dropUnsharedConversation(
        await dropNotReadingTheConversation(
          matched(),
          eventActorIds,
          data?.channelId
        ),
        data?.channelId,
        (a) => workspaceId ?? a.workspaceId
      )
    );
  }
  // The conversation started them; the record it is filed on is judged on its
  // own, per run.
  const withoutRecord = conversationRulesApply(eventType)
    ? await notReadingTheMessagesRecord(
        matched(),
        eventActorIds,
        { entityId: scopeEntityId, subjectId, data },
        itsRuns
      )
    : new Set<string>();

  const withoutWords = work
    ? await notReadByItsRunsReaders(matched(), work.type, work.id, itsRuns)
    : new Set<string>();
  const stepsIn =
    withoutWords.size > 0 ? await playbookStepsOf(data?.playbookId) : () => [];

  for (const { candidate, view } of eventRuns) {
    const { automation } = candidate;
    const withheld = withoutRecord.has(automation.id);
    // ── Create automation run ──────────────────────────────────────────
    logger.info(
      { automationId: automation.id, eventType, chainDepth: currentDepth + 1 },
      "Event matched automation trigger — creating run"
    );

    const input = eventTriggerPayload({
      view,
      subjectId,
      userId,
      messageEnvelope,
      timestamp: new Date().toISOString(),
      trust: typeof job.data.trust === "string" ? job.data.trust : null,
    });
    await fireAutomation(
      automation.id,
      automation.workspaceId,
      withheld
        ? messageInputWithoutRecord(input)
        : work && withoutWords.has(automation.id)
          ? workInputWithoutWords(
              input,
              work.id,
              stepsIn(runSpaceOf(automation.workspaceId))
            )
          : input,
      withheld ? undefined : subjectEntityId,
      automation.triggerConfig
    );
  }

  // ── Fire webhook-matched automations ───────────────────────────────────
  // These matched by subscription id in the DB query above, so there is no
  // per-automation pattern/filter gate — only the chain gates of the same
  // dispatcher (a no-op for a genuine inbound webhook, which carries an empty
  // chain). The inbound body is exposed to the steps as `trigger.payload.body`
  // — DATA, never a URL the engine fetches. No entity subject exists for an
  // external webhook, so the run degrades to its per-type feed (the intended
  // `per_entity` fallback).
  //
  // The EVENT FILTER (pollers plan b14ac588, G1): an automation that lists
  // `webhookEvents` (and per event `webhookActions`) is dropped HERE, before
  // the dispatcher, so a delivery it does not answer to writes no run row and
  // queues no job. None listed: every delivery, as before (pod health names
  // such an automation). A stored filter the reader refuses fails CLOSED.
  const webhookDelivery = {
    event: typeof data?.event === "string" ? data.event : null,
    action: webhookActionOf(data?.payload),
  };
  const filteredWebhookAutomations = webhookAutomations.filter((automation) => {
    const read = readWebhookFilter(automation.triggerConfig);
    if (!read.ok) {
      logger.warn(
        { automationId: automation.id, error: read.error },
        "Webhook automation skipped — its event filter cannot be read"
      );
      return false;
    }
    if (read.filter && !webhookDelivery.event) {
      logger.warn(
        { automationId: automation.id, webhookSubscriptionId },
        "Webhook automation skipped — it filters on events and the delivery named none (no event header)"
      );
    }
    return webhookDeliveryMatches(read.filter, webhookDelivery);
  });
  const webhookDecisions = decideDispatch({
    cause,
    automations: filteredWebhookAutomations.map((automation) => ({
      id: automation.id,
      automation,
      match: () => true as const,
    })),
  });
  for (const { candidate } of webhookDecisions.runs) {
    const { automation } = candidate;
    logger.info(
      {
        automationId: automation.id,
        webhookSubscriptionId,
        chainDepth: currentDepth + 1,
      },
      "Inbound webhook matched automation trigger — creating run"
    );

    await fireAutomation(
      automation.id,
      automation.workspaceId,
      {
        type: "webhook",
        webhookSubscriptionId,
        body: (data?.payload as unknown) ?? {},
        // The sender's header-borne event type + delivery id (ingress copies
        // them only when sent): `trigger.payload.event` is what a flow branches
        // on when the body alone does not say which event it is.
        ...(typeof data?.event === "string" ? { event: data.event } : {}),
        ...(typeof data?.deliveryId === "string"
          ? { deliveryId: data.deliveryId }
          : {}),
        // The stored delivery this run came from (`inbound_deliveries`, 0372),
        // so a delivery's runs and their outcome are one read.
        ...(typeof data?.inboundDeliveryId === "string"
          ? { inboundDeliveryId: data.inboundDeliveryId }
          : {}),
        timestamp: new Date().toISOString(),
      },
      undefined,
      automation.triggerConfig
    );
  }
}
