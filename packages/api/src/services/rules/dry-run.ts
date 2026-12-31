/**
 * RULE DRY RUN — replay a draft rule's compiled trigger against REAL persisted
 * history and report HOW MANY STORED EVENTS MATCH IT.
 *
 * ── What this is NOT ────────────────────────────────────────────────────────
 * It is NOT a "would have fired N times" simulation, and it deliberately
 * returns no field by that name. A match is not a run: the live path also
 * applies cycle detection, the chain-depth ceiling, the exactly-once claim, the
 * automation's own `status`, and the governance floor on its THEN-actions —
 * none of which this replay evaluates, and several of which depend on state
 * that no longer exists. The honest sentence a caller may render is
 * "N events in the last 7 days match this", never "this would have fired N
 * times". The field is named {@link RuleDryRunMatch.matchingEventCount} so it
 * cannot be misread.
 *
 * It is also NOT `governanceRules.dryRun`. That procedure belongs to the
 * AUTHORIZATION store (`governance_rules`, migration 0215) and answers "would
 * this policy rule auto-approve or propose?". This one belongs to the RULE LOOP
 * (a `skills` row + a compiled automation) and answers "has anything in my
 * history matched this trigger?". Two different objects called "rule"; they
 * share no code and must not be merged.
 *
 * ── THE TRAP this module exists to defuse ───────────────────────────────────
 * The same real-world message is recorded under TWO DIFFERENT TYPE STRINGS, and
 * only one of them is the one the matcher was written against:
 *
 *   • LIVE firing rides a TRANSIENT pub/sub reactor
 *     (`packages/events/src/automation-trigger-match-reactor.ts`, `automationTriggerMatchReactor`)
 *     which builds `eventType` as `${subjectType}.${action}.completed` — so an
 *     inbound message reaches the matcher as
 *     `external_message.received.completed`, and an in-pod channel message as
 *     `channel_message.created.completed`.
 *   • PERSISTED history rows come from `oweMessageEvent`
 *     (`@synap/database`, 12 producers) and are typed `message.received` /
 *     `message.sent` with `subjectType: "channel"`. NOTHING enqueues a trigger
 *     match for them — they are owed `delivery: "log"`, whose delivery
 *     appends the row and reaches no reactor. `emit-message-event.ts` says so
 *     in its own header.
 *
 * And the rule sentence grammar can only ever author the PHYSICAL string:
 * `buildEventPattern` maps `subjectCategory: "external_message"` to
 * `external_message.received.completed` (there is no alias spelling in the
 * grammar at all). So a replay that pushes stored rows straight through
 * `matchPattern` compares `"message.received"` against
 * `"external_message.received.completed"`, misses every time, and reports a
 * confident **0** for every message rule a user can write.
 *
 * That is the exact defect class this repo has shipped before — a deployed
 * expiry that expired nothing because the class matched `run` while the
 * executor wrote `capability.run`, with tests that pinned the same lie. So the
 * mapping below is TESTED BY BEHAVIOUR, not by symbol import:
 * `dry-run.tripwire.test.ts` compiles a real sentence and asserts a real
 * persisted-shape row matches it.
 *
 * ── Where the mapping lives, and why HERE ───────────────────────────────────
 * At the REPLAY BOUNDARY, not in `MESSAGE_ALIAS_PATTERNS` / `matchesMessageAlias`
 * (`@synap-core/types/events/unified.ts` + the matcher). Those are shared with
 * the LIVE matcher: teaching them that `message.received` is a physical message
 * event would change runtime semantics for every already-authored automation.
 * This module reshapes only the rows IT reads, and the four predicates it calls
 * are imported from the worker itself — never re-implemented. A duplicated
 * predicate is a fork with a countdown.
 */

import {
  db,
  events,
  automationRuns,
  and,
  eq,
  gte,
  inArray,
  like,
  desc,
  isNull,
  notInArray,
  or,
  actorsOfSamePerson,
  type AutomationTriggerConfig,
} from "@synap/database";
import { OWN_READER_EVENT_TYPES } from "@synap/database/read-events";
import type { automations } from "@synap/database";
import { readAutomationAudience } from "@synap-core/types/automations";
import type { SQL } from "drizzle-orm";
// Deep worker import, exactly like `automation-run-reaper.js` already is
// from this package. The four predicates
// are the worker's OWN exports — pattern, filters, trigger-specific filters, and
// the message-envelope derivation — so replay and live firing can never fork.
import {
  matchPattern,
  matchFilters,
  matchTriggerSpecificFilters,
  deriveMessageEnvelope,
  // Rule scope (entity + project): the SAME gate + fact derivations the live
  // loop runs, so a scoped rule's preview counts exactly what it could fire on.
  matchRuleScopeFilters,
  deriveEventScopeEntityId,
  resolveEventProjectIds,
  // THE origin skip list (a sync's bulk mirror starts no automation unless it
  // opted in), the matcher's trigger reading and its run payload builder.
  shouldSkipOrigin,
  matchingTriggerView,
  resolveEventSampleProjectIds,
  eventTriggerPayload,
  // A creation's field values, read as the live matcher reads them.
  loadCreationJudgingData,
  loadRecordClauseMatches,
  hasRecordClause,
} from "@synap/jobs/workers/automation-trigger-matcher.js";
// THE dispatcher (reactions plan R2) and THE executor in its dry mode: the
// automation dry run decides and walks through them, never a copy.
import { decideDispatch } from "@synap/jobs/utils/reactions.js";
import {
  recordClauseRefusal,
  recordClauseWhere,
} from "../../utils/record-clause-where.js";
import { deriveEventSubjectEntityId } from "@synap/jobs/utils/run-subject.js";
import { previewAutomationRun } from "@synap/jobs/workers/automation-executor.js";
import { noSpaceEventReachesEverySpace } from "@synap/jobs/workers/automation-trigger-matcher.js";
import type {
  DryRunReport,
  DryRunStepPreview,
} from "@synap/jobs/workers/automation-dry-run.js";
// The label SSOT. NEVER hand-write a noun/verb map for a domain token here:
// `resolveObjectNoun`/`resolveActionLabel` both fall through to `humanizeToken`,
// so an event type this module has never seen still renders as words.
import {
  resolveObjectNoun,
  resolveActionLabel,
  humanizeToken,
} from "@synap-core/types/vocabulary";
import { EVENT_PHASES } from "@synap-core/types";
import { DAY_MS } from "@synap-core/types/time";

/** Hard ceiling on rows read per dry run. A hit is reported, never hidden. */
export const DRY_RUN_SCAN_LIMIT = 5000;

/** How many matched events are returned as evidence alongside the count. */
const SAMPLE_LIMIT = 5;

/**
 * The physical message event types the live matcher is written against — the
 * SAME pair as `MESSAGE_ALIAS_EVENT_TYPES` in the worker, quoted here because
 * this module maps ONTO them rather than consuming their alias semantics.
 */
export const PHYSICAL_EXTERNAL_MESSAGE = "external_message.received.completed";
export const PHYSICAL_CHANNEL_MESSAGE = "channel_message.created.completed";

/** The two types `oweMessageEvent` owes into `events`. */
export const PERSISTED_MESSAGE_TYPES = [
  "message.received",
  "message.sent",
] as const;

/**
 * The physical message rows that are TWINS of a `message.*` row. Since W-b
 * (durable events) every producer of these two types owes them `delivery:
 * "full"` (an `events` row) in the SAME transaction as the message's
 * `message.received` / `message.sent` fact (`send-message.ts` user and
 * assistant halves, `inbound-recorder.ts`), so one message is TWO rows from
 * the deploy on, and ONE (`message.*` only) before it.
 *
 * The replay counts ONE row per message: the `message.*` one, the only row a
 * message has on both sides of the deploy, so a window spanning it counts
 * each message once. Not paired by id, because the rows share none: the
 * external row's `data.messageId` is the PROVIDER's id, the `message.*` row's
 * is the pod's message row.
 */
export const TWINNED_PHYSICAL_MESSAGE_TYPES: ReadonlySet<string> = new Set([
  PHYSICAL_EXTERNAL_MESSAGE,
  PHYSICAL_CHANNEL_MESSAGE,
]);

/** One stored row, in the only shape the replay reads. */
export interface StoredEventRow {
  id: string;
  type: string;
  /** Read for rule scope: `entity.*` rows name their entity here. */
  subjectId: string;
  data: Record<string, unknown> | null;
  timestamp: Date;
  /**
   * Where the write came from (`events.source`). `sync` = a connection's bulk
   * mirror: such an event starts no automation unless it opted in
   * (`includeSyncOrigin`, the matcher's `AUTOMATION_ORIGIN_OPT_INS`).
   */
  source?: string | null;
  /** The person whose event it is (the run's actor when it fires). */
  userId?: string;
  /** The agent that made it, when one did (the run's producer). */
  agentUserId?: string | null;
  workspaceId?: string | null;
}

/**
 * The fan-out `origin` a stored row had, as the matcher received it. Only
 * `sync` is recorded on the row (`events.source`, written by every sync
 * write, `connection-sync.ts`); a merge's re-announcement leaves no mark, so
 * it reads as a plain event here.
 */
export function originOfStoredRow(row: {
  source?: string | null;
}): "sync" | undefined {
  return row.source === "sync" ? "sync" : undefined;
}

/** A stored row reshaped into what the live matcher would have seen. */
export interface PhysicalEvent {
  eventType: string;
  data: Record<string, unknown>;
}

const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 ? v : undefined;

/**
 * Reshape ONE stored row onto the physical event the live matcher is written
 * against. Non-message rows pass through untouched — their stored `type` IS the
 * type the reactor publishes (`entity.create.completed` etc.).
 *
 * Message rows are remapped:
 *   • `message.received` carrying a provider (`data.externalSource` from
 *     `inbound-recorder.ts`, or `data.provider`) → `external_message.received.completed`.
 *     Inbound-recorder is the only producer that stamps one, and it is the only
 *     producer that also emits the physical external event.
 *   • every other `message.received` / `message.sent` → `channel_message.created.completed`,
 *     which is what `send-message.ts` (user + assistant halves) and
 *     `messaging.ts` publish for an in-pod channel message.
 *
 * The projected `data` is HONEST to the stored row. `oweMessageEvent` owes
 * only small fact fields — never the body — so `content`, `participantName` and
 * `attachments` are ABSENT here even though the live physical payload carries
 * them. A shape predicate over those fields therefore under-counts on replay,
 * and {@link triggerReplayCaveats} says so out loud rather than letting the
 * number lie.
 */
export function toPhysicalEvent(row: {
  type: string;
  data: Record<string, unknown> | null;
}): PhysicalEvent {
  const d = row.data ?? {};
  if (row.type !== "message.received" && row.type !== "message.sent") {
    return { eventType: row.type, data: d };
  }

  const provider = str(d.externalSource) ?? str(d.provider);
  const isExternal = row.type === "message.received" && provider !== undefined;

  // `role` is what `insertChannelMessage` / `post-message` / the threads REST
  // door store; `authorType` is what `persist-assistant-reply` stores. Neither
  // is guaranteed — a producer that stored neither leaves `messageRole`
  // undefined, and a `messageRole` filter then simply does not match. Never
  // inferred from the `received`/`sent` type: `crud.ts` writes `message.sent`
  // for a HUMAN comment, so that correspondence does not hold.
  const role = str(d.role) ?? str(d.messageRole);
  const authorType = str(d.authorType);
  const messageRole =
    role ??
    (authorType === "ai_agent" || authorType === "ai"
      ? "assistant"
      : undefined);

  return {
    eventType: isExternal
      ? PHYSICAL_EXTERNAL_MESSAGE
      : PHYSICAL_CHANNEL_MESSAGE,
    data: {
      ...d,
      ...(provider ? { provider } : {}),
      ...(messageRole ? { messageRole } : {}),
    },
  };
}

/**
 * The predicate a dry run evaluates — the SAME four the live worker evaluates
 * at `automation-trigger-matcher.ts` (pattern → filters → trigger-specific →
 * rule scope), in the same order, over the remapped event.
 *
 * `projectIds` are the projects the event is on, resolved by the caller
 * ({@link matchStoredRows}) only for a project-scoped rule. `null` — not read,
 * or unreadable — never matches a project scope, exactly as live.
 *
 * Everything the live path ALSO does (cycle detection, chain depth, the
 * exactly-once claim, `automation.status`, the governance floor on THEN) is
 * deliberately NOT here — which is precisely why the result is a match count
 * and not a firing count.
 */
export function eventMatchesTrigger(
  row: {
    type: string;
    data: Record<string, unknown> | null;
    subjectId?: string | null;
  },
  config: AutomationTriggerConfig,
  projectIds: ReadonlySet<string> | null = null
): boolean {
  const physical = toPhysicalEvent(row);
  if (!matchPattern(physical.eventType, config.eventPattern)) return false;
  if (!matchFilters(physical.data, config.filters)) return false;
  const envelope = deriveMessageEnvelope(physical.eventType, physical.data);
  if (
    !matchTriggerSpecificFilters(
      physical.eventType,
      physical.data,
      config,
      envelope
    )
  ) {
    return false;
  }
  return matchRuleScopeFilters(physical.eventType, config, {
    entityId: scopeEntityIdOf(row, physical),
    projectIds,
  });
}

function scopeEntityIdOf(
  row: { subjectId?: string | null },
  physical: PhysicalEvent
): string | undefined {
  return deriveEventScopeEntityId({
    eventType: physical.eventType,
    subjectId: row.subjectId ?? null,
    data: physical.data,
  });
}

/** The live resolver's signature — injectable so the replay is testable without a pod. */
export type ProjectIdsResolver = typeof resolveEventProjectIds;

/**
 * Replay stored rows through {@link eventMatchesTrigger}, resolving project
 * membership only for a project-scoped rule, only for rows that already pass
 * every other predicate, and ONCE per distinct subject (not per row).
 *
 * `unreadableCount` counts rows whose membership could not be read — they are
 * NOT counted as matches (a failed read is never a match), and the caller says so.
 *
 * A message counts ONCE: its physical twin rows are skipped
 * ({@link TWINNED_PHYSICAL_MESSAGE_TYPES}), even when a caller hands them in.
 */
export async function matchStoredRows<
  R extends {
    type: string;
    data: Record<string, unknown> | null;
    subjectId?: string | null;
    source?: string | null;
    workspaceId?: string | null;
  },
>(
  rows: readonly R[],
  config: AutomationTriggerConfig,
  resolveProjectIds: ProjectIdsResolver = resolveEventProjectIds,
  /**
   * Whose rule it is: a creation filtered on a field is judged on the record
   * that owner may read ({@link loadCreationJudgingData}). Absent: the stored
   * facts alone.
   */
  owner?: { createdBy: string; workspaceId: string | null }
): Promise<{
  matched: R[];
  unreadableCount: number;
  /** Rows that match but came from a sync the rule did not opt in to. */
  originSkippedCount: number;
  /** The data a row was judged on, where its record was read. */
  judged: Map<R, Record<string, unknown>>;
}> {
  const matched: R[] = [];
  const judged = new Map<R, Record<string, unknown>>();
  let unreadableCount = 0;
  let originSkippedCount = 0;
  // The matcher's FIRST gate: an origin the rule did not opt in to fires
  // nothing. Counted apart so a caller can say so, never as a match.
  const admit = (row: R): void => {
    if (shouldSkipOrigin(originOfStoredRow(row), config)) {
      originSkippedCount += 1;
      return;
    }
    matched.push(row);
  };
  const cache = new Map<string, Promise<ReadonlySet<string> | null>>();
  const projectScoped = typeof config.projectId === "string";
  const withoutProject: AutomationTriggerConfig = projectScoped
    ? { ...config, projectId: undefined }
    : config;

  for (const row of rows) {
    // One row per message: a physical twin's `message.*` row is the one counted.
    if (TWINNED_PHYSICAL_MESSAGE_TYPES.has(row.type)) continue;
    let read: R = row;
    if (owner) {
      const physical = toPhysicalEvent(row);
      // No origin here: a sync's row that matches is counted as skipped.
      const data = (
        await loadCreationJudgingData({
          eventType: physical.eventType,
          subjectId: row.subjectId ?? "",
          data: physical.data,
          workspaceId: row.workspaceId ?? null,
          automations: [{ id: "replay", ...owner, triggerConfig: config }],
        })
      ).get("replay");
      if (data) {
        judged.set(row, data);
        read = { ...row, data };
      }
    }
    if (!eventMatchesTrigger(read, withoutProject)) continue;
    if (!projectScoped) {
      admit(row);
      continue;
    }
    const physical = toPhysicalEvent(row);
    const entityId = scopeEntityIdOf(row, physical);
    const subjectId = row.subjectId ?? "";
    const key = [
      physical.eventType.split(".")[0],
      subjectId,
      String(physical.data.channelId ?? ""),
      entityId ?? "",
    ].join("|");
    let pending = cache.get(key);
    if (!pending) {
      pending = resolveProjectIds({
        eventType: physical.eventType,
        subjectId,
        data: physical.data,
        entityId,
      });
      cache.set(key, pending);
    }
    const projectIds = await pending;
    if (projectIds === null) {
      unreadableCount += 1;
      continue;
    }
    if (eventMatchesTrigger(read, config, projectIds)) admit(row);
  }
  return {
    matched: await keepRecordMatches(matched, config, owner),
    unreadableCount,
    originSkippedCount,
    judged,
  };
}

/**
 * Last, as live: "...and the record matches", read as it is now. One read per
 * space the rows happened in, never one per row (a replay holds up to
 * {@link DRY_RUN_SCAN_LIMIT}).
 */
async function keepRecordMatches<
  R extends {
    type: string;
    data: Record<string, unknown> | null;
    subjectId?: string | null;
    workspaceId?: string | null;
  },
>(
  rows: R[],
  config: AutomationTriggerConfig,
  owner: { createdBy: string; workspaceId: string | null } | undefined
): Promise<R[]> {
  if (!hasRecordClause(config)) return rows;
  if (!owner) return [];
  const bySpace = new Map<string | null, R[]>();
  for (const row of rows) {
    const space = row.workspaceId ?? null;
    const inSpace = bySpace.get(space);
    if (inSpace) inSpace.push(row);
    else bySpace.set(space, [row]);
  }
  const kept = new Set<R>();
  for (const [workspaceId, inSpace] of bySpace) {
    const met = await loadRecordClauseMatches({
      events: inSpace.map((row) => ({
        ...toPhysicalEvent(row),
        subjectId: row.subjectId ?? "",
      })),
      workspaceId,
      automations: [{ id: "replay", ...owner, triggerConfig: config }],
      compile: recordClauseWhere,
      onRefused: (_id, reason) => {
        throw new Error(reason);
      },
    });
    inSpace.forEach((row, i) => met[i]!.has("replay") && kept.add(row));
  }
  return rows.filter((row) => kept.has(row));
}

/**
 * Human words for ONE event type — the only user-facing text a dry-run sample
 * carries.
 *
 * The dot-grammar is `subject.action[.phase]` (`@synap-core/types`
 * `EventName`), so this splits it and resolves each half through the vocabulary
 * SSOT rather than a map of its own. A raw token can therefore never reach a
 * user: both resolvers fall through to `humanizeToken`, which is total.
 *
 * Mood is PAST, always. A dry-run sample is history — a thing that already
 * happened — not a button that will do something. Rendering these imperative
 * ("Receive message") would state the opposite of what the row is.
 *
 * A trailing `completed` is dropped because it is the unmarked case and adds
 * noise to every single row; every OTHER phase is kept, because
 * "Entity create denied" and "Entity created" are different facts.
 */
export function describeEventType(eventType: string): string {
  const segments = eventType.split(".").filter((seg) => seg.length > 0);
  if (segments.length === 0) return humanizeToken(eventType);

  const last = segments[segments.length - 1];
  const phase =
    segments.length > 2 && (EVENT_PHASES as readonly string[]).includes(last)
      ? segments.pop()
      : undefined;

  const action = segments.pop() as string;
  const subject = segments.join("_");

  const verb = resolveActionLabel(action, "past");
  const noun = subject ? resolveObjectNoun(subject) : "";
  const head = noun ? `${noun} ${verb.toLowerCase()}` : verb;
  return phase && phase !== "completed"
    ? `${head} \u2014 ${humanizeToken(phase).toLowerCase()}`
    : head;
}

/**
 * Fields the live physical message payload carries that a PERSISTED row does
 * not, because `oweMessageEvent` owes facts and never the message body.
 * A trigger whose shape predicate reads one of these can only under-count on
 * replay, and the caller is told so.
 */
const UNREPLAYABLE_SHAPE_FIELDS = new Set([
  "content",
  "participant",
  "attachments",
]);

/** Honest, user-safe notes about what this particular replay cannot see. */
export function triggerReplayCaveats(
  config: AutomationTriggerConfig
): string[] {
  const caveats: string[] = [];
  const shape = (config as { shape?: unknown }).shape;
  if (shape && typeof shape === "object") {
    const touched = JSON.stringify(shape);
    for (const field of UNREPLAYABLE_SHAPE_FIELDS) {
      if (touched.includes(field)) {
        caveats.push(
          "Stored message history records only facts about a message (channel, provider, thread), never its text or attachments — so a condition on message content can only under-count here."
        );
        break;
      }
    }
  }
  return caveats;
}

/**
 * What an `everyone` replay cannot see: the preview reads only the caller's own
 * person's events (theirs and their agents'), never another member's log, so
 * for a rule answering to everyone the count is a floor.
 */
export function audienceReplayCaveats(
  config: AutomationTriggerConfig
): string[] {
  const audience = readAutomationAudience(config);
  if (audience.ok && audience.value === "everyone") {
    return [
      "This rule answers to everyone's events, but the preview counts only yours and your agents' — other members' history is never read here, so the real number can be higher.",
    ];
  }
  return [];
}

/**
 * What a SCOPED replay cannot see. Membership is read as it is NOW — an entity
 * moved into the project since the event counts, one moved out does not — and
 * rows whose membership could not be read are left out, never counted.
 */
export function scopeReplayCaveats(
  config: AutomationTriggerConfig,
  unreadableCount: number
): string[] {
  const caveats: string[] = [];
  if (typeof config.projectId === "string") {
    caveats.push(
      "Project membership is checked as it is today, not as it was when each event happened."
    );
  }
  if (unreadableCount > 0) {
    caveats.push(
      `${unreadableCount} event${unreadableCount === 1 ? "" : "s"} could not be checked against the project and ${unreadableCount === 1 ? "was" : "were"} not counted.`
    );
  }
  return caveats;
}

/** Matching events a sync wrote, which this rule would not start on. */
export function originReplayCaveats(originSkippedCount: number): string[] {
  if (originSkippedCount === 0) return [];
  return [
    `${originSkippedCount} more event${originSkippedCount === 1 ? "" : "s"} match but came from a sync, and records from a sync start no automation unless it opts in to them.`,
  ];
}

/**
 * A coarse SQL prefilter so a dry run reads a bounded slice instead of the whole
 * log. It may only ever be WIDER than `matchPattern` — narrowing here would
 * silently drop matches, which is the same lie in a different place.
 *
 * `matchPattern` requires segment-0 equality unless the pattern's first segment
 * is `*`, so a first-segment prefix is a safe over-approximation. Message
 * patterns additionally have to reach the PERSISTED spellings, which is the
 * whole point of {@link toPhysicalEvent}.
 */
export type EventTypePrefilter =
  { kind: "in"; types: string[] } | { kind: "prefix"; prefix: string } | null;

/** PURE half — the type set, so a tripwire can assert it without a database. */
export function prefilterTypesFor(eventPattern: string): EventTypePrefilter {
  const first = eventPattern.split(".")[0];
  if (!first || first === "*") return null;

  if (
    first === "external_message" ||
    first === "channel_message" ||
    first === "message"
  ) {
    // The persisted spellings ONLY: the two physical types are twins of a
    // `message.*` row ({@link TWINNED_PHYSICAL_MESSAGE_TYPES}), and reading
    // them would count every message since W-b twice.
    return { kind: "in", types: [...PERSISTED_MESSAGE_TYPES] };
  }

  return { kind: "prefix", prefix: `${first}.` };
}

/** SQL half — a mechanical translation of {@link prefilterTypesFor}. */
export function eventTypePrefilter(eventPattern: string): SQL | undefined {
  const spec = prefilterTypesFor(eventPattern);
  if (!spec) return undefined;
  return spec.kind === "in"
    ? inArray(events.type, spec.types)
    : like(events.type, `${spec.prefix}%`);
}

/**
 * ONE matched row, as evidence a human can actually read.
 *
 * Carries BOTH type strings on purpose. `storedType` is what is in the `events`
 * row; `matchedAs` is the physical string the predicate was evaluated against,
 * and for a message row they differ (see this module's header — that remap is
 * the whole reason this module exists). Showing only the stored one next to a
 * count computed from the physical one would make the evidence contradict the
 * number it is evidence for.
 */
export interface RuleDryRunSample {
  eventId: string;
  /** The raw `events.type` as persisted. For audit; never render it directly. */
  storedType: string;
  /** The physical type the trigger predicate actually matched. */
  matchedAs: string;
  /** Human, past mood, derived from `matchedAs`. THIS is the renderable text. */
  label: string;
  timestamp: string;
}

export interface RuleDryRunMatch {
  status: "ok";
  /** The compiled pattern that was replayed — shown so the count is auditable. */
  eventPattern: string;
  windowDays: number;
  /** Inclusive lower bound of the replayed window, ISO-8601 UTC. */
  since: string;
  /**
   * Stored events in the window that MATCH the compiled trigger.
   *
   * A MATCH IS NOT A RUN. See this module's header before renaming, rounding,
   * or re-labelling this in any surface.
   */
  matchingEventCount: number;
  /** How many rows were actually read (bounded by {@link DRY_RUN_SCAN_LIMIT}). */
  scannedEventCount: number;
  /** true ⇒ the scan hit its cap; `matchingEventCount` is a FLOOR, not a total. */
  truncated: boolean;
  /** Most recent matches, as evidence for the number. */
  samples: RuleDryRunSample[];
  /** What this replay provably cannot see. Render verbatim. */
  caveats: string[];
  /**
   * REAL firings recorded in `automation_runs` over the same window, for a rule
   * that ALREADY exists. Categorically different from `matchingEventCount`:
   * this one counts runs that happened. Absent when no existing rule was named.
   */
  actualRunCount?: number;
}

export type RuleDryRunResult =
  | RuleDryRunMatch
  | {
      /** The trigger has no event pattern to replay (a cron rule, a webhook). */
      status: "not_replayable";
      reason: string;
    };

export interface RuleDryRunInput {
  /** The FLOOR. Always the caller's own id; never request-supplied. */
  userId: string;
  triggerType: string;
  triggerConfig: AutomationTriggerConfig;
  windowDays: number;
  /** Narrows the caller's own events further. Cannot widen the floor. */
  workspaceId?: string | null;
  /** Automations to count REAL firings for, when replaying an existing rule. */
  automationIds?: string[];
  /** Visibility predicate for `automation_runs`, from `scopedDb().predicate()`. */
  runVisibility?: SQL | undefined;
}

/**
 * THE replay read: the caller's person's stored events (theirs and their
 * agents', `actorsOfSamePerson`) since `since`, narrowed by a supplied
 * workspace (never widened), prefiltered by type, newest first, bounded by
 * {@link DRY_RUN_SCAN_LIMIT}. Shared by the rule dry run and the automation
 * dry run, so both count the same history. See {@link runRuleDryRun} for the
 * scoping reasoning.
 */
export async function readReplayRows(input: {
  userId: string;
  eventPattern: string;
  since: Date;
  workspaceId?: string | null;
}): Promise<StoredEventRow[]> {
  const personActorIds = await actorsOfSamePerson(db, input.userId);
  const conditions: SQL[] = [
    inArray(events.userId, personActorIds),
    gte(events.timestamp, input.since),
    // Kept for one reader of its own, never replayed to anyone.
    notInArray(events.type, [...OWN_READER_EVENT_TYPES]),
  ];
  const prefilter = eventTypePrefilter(input.eventPattern);
  if (prefilter) conditions.push(prefilter);
  if (input.workspaceId) {
    // Pod-wide rows (NULL workspace) are the caller's own too and are visible
    // in every lens — the same `nullWorkspaceMeans: "podGlobalConfig"` stance
    // the access registry takes for workspace-scoped tables.
    const wsFilter = or(
      eq(events.workspaceId, input.workspaceId),
      isNull(events.workspaceId)
    );
    if (wsFilter) conditions.push(wsFilter);
  }

  return (await db
    .select({
      id: events.id,
      type: events.type,
      subjectId: events.subjectId,
      data: events.data,
      timestamp: events.timestamp,
      source: events.source,
      userId: events.userId,
      agentUserId: events.agentUserId,
      workspaceId: events.workspaceId,
    })
    .from(events)
    .where(and(...conditions))
    .orderBy(desc(events.timestamp))
    .limit(DRY_RUN_SCAN_LIMIT)) as StoredEventRow[];
}

/**
 * Replay `triggerConfig` over the caller's own persisted events.
 *
 * SCOPING: `events` has no `VisibilityRule` in `access/registry.ts`, so
 * `scopedDb` cannot be used here (it throws for unregistered tables, by
 * design). The floor applied instead is the strictest one available and does
 * not depend on any request field: the events of the caller's PERSON —
 * `events.user_id IN actorsOfSamePerson(<caller>)`, the caller's person and
 * that person's agents. It is the same set the live matcher answers a pod-wide
 * automation with (decision 782c862e: an agent acting for P counts as P), so a
 * preview and a firing cannot disagree on whose events count. A supplied
 * `workspaceId` can only NARROW that — it is ANDed on, never substituted for
 * the person floor, so a forged workspace id cannot reach another person's log.
 * Audience `everyone` does NOT widen the read: other members' events stay out
 * and a caveat says so. The `automation_runs` half DOES go through the
 * canonical predicate.
 */
export async function runRuleDryRun(
  input: RuleDryRunInput
): Promise<RuleDryRunResult> {
  const eventPattern = input.triggerConfig.eventPattern;
  if (input.triggerType !== "event" || !eventPattern) {
    return {
      status: "not_replayable",
      reason:
        input.triggerType === "cron"
          ? "A scheduled rule has no past events to replay — it runs on a clock, not on history."
          : "This rule has no event trigger, so there is no history to replay it against.",
    };
  }

  const since = new Date(Date.now() - input.windowDays * 86_400_000);
  const rows = await readReplayRows({
    userId: input.userId,
    eventPattern,
    since,
    workspaceId: input.workspaceId,
  });

  const { matched, unreadableCount, originSkippedCount, judged } =
    await matchStoredRows(rows, input.triggerConfig, resolveEventProjectIds, {
      createdBy: input.userId,
      workspaceId: input.workspaceId ?? null,
    });
  let matchingEventCount = 0;
  const samples: RuleDryRunMatch["samples"] = [];
  for (const row of matched) {
    matchingEventCount += 1;
    if (samples.length < SAMPLE_LIMIT) {
      const matchedAs = toPhysicalEvent(row).eventType;
      samples.push({
        eventId: row.id,
        storedType: row.type,
        matchedAs,
        label: describeEventType(matchedAs),
        timestamp: row.timestamp.toISOString(),
      });
    }
  }

  const result: RuleDryRunMatch = {
    status: "ok",
    eventPattern,
    windowDays: input.windowDays,
    since: since.toISOString(),
    matchingEventCount,
    scannedEventCount: rows.length,
    truncated: rows.length >= DRY_RUN_SCAN_LIMIT,
    samples,
    caveats: [
      ...triggerReplayCaveats(input.triggerConfig),
      ...scopeReplayCaveats(input.triggerConfig, unreadableCount),
      ...audienceReplayCaveats(input.triggerConfig),
      ...originReplayCaveats(originSkippedCount),
      ...(judged.size > 0
        ? [
            "A new record's fields are checked as they are today, not as they were when it was created.",
          ]
        : []),
    ],
  };

  if (input.automationIds && input.automationIds.length > 0) {
    const runWhere: SQL[] = [
      inArray(automationRuns.automationId, input.automationIds),
      gte(automationRuns.startedAt, since),
    ];
    if (input.runVisibility) runWhere.push(input.runVisibility);
    const runRows = await db
      .select({ id: automationRuns.id })
      .from(automationRuns)
      .where(and(...runWhere));
    result.actualRunCount = runRows.length;
  }

  return result;
}

// ── AUTOMATION DRY RUN: what each step WOULD do on real past events ────────

/** Events previewed when the caller names no count (the editor's "5 latest"). */
export const AUTOMATION_DRY_RUN_DEFAULT_EVENTS = 5;
/** The most events one dry run walks: each one is a full walk of the steps. */
export const AUTOMATION_DRY_RUN_MAX_EVENTS = 20;
/** How far back the automation dry run looks for matching events by default. */
export const AUTOMATION_DRY_RUN_DEFAULT_WINDOW_DAYS = 30;

type AutomationRow = typeof automations.$inferSelect;

/** One previewed run: the trigger it would start on, and what it would do. */
export interface AutomationDryRunRun {
  /** The stored event (event trigger); null for a scheduled or manual run. */
  eventId: string | null;
  /** Human, past mood: what happened (or "A scheduled run now"). */
  label: string;
  /** The raw stored type, for audit; never render it. */
  storedType: string | null;
  /** The physical type the trigger matched. */
  matchedAs: string | null;
  timestamp: string;
  /** How the real run would end. */
  outcome: DryRunReport["outcome"] | "not_started";
  reason?: string;
  steps: DryRunStepPreview[];
}

export type AutomationDryRunResult =
  | {
      status: "ok";
      triggerType: "event" | "cron" | "manual";
      /** Event trigger only: the replayed pattern and window. */
      eventPattern?: string;
      windowDays?: number;
      since?: string;
      /** Matching events in the window (a floor when `truncated`). */
      matchingEventCount?: number;
      scannedEventCount?: number;
      truncated?: boolean;
      /** Matching events from a sync this automation did not opt in to. */
      originSkippedCount?: number;
      /** The previewed runs, newest event first. */
      runs: AutomationDryRunRun[];
      /** Nothing was written and nothing outside the pod was called. */
      wroteNothing: true;
      caveats: string[];
    }
  | { status: "not_replayable"; reason: string };

export interface AutomationDryRunInput {
  /** The FLOOR: the caller, who must be the automation's owner. */
  userId: string;
  /** A stored row, or an unsaved definition shaped as one. */
  automation: AutomationRow;
  /** How many of the latest matching events to walk (1..20, default 5). */
  eventCount?: number;
  windowDays?: number;
  /** Narrows the caller's own events; never widens them. */
  workspaceId?: string | null;
}

/** Caveats every automation dry run carries, whatever it found. */
const AUTOMATION_DRY_RUN_CAVEATS = [
  "Nothing was written and nothing outside the pod was called: a step that would call a service says which one instead.",
  "Records are read as they are now, not as they were when each event happened.",
  "The run's chain limits, daily cap and AI budget are not replayed: a past event an automation caused is previewed as if a person caused it.",
  "Each event is previewed on its own: what one run would remember is not carried into the next.",
];

/** A sync's role attaches are not marked in history (only their fan-out is). */
function roleOriginCaveats(eventPattern: string): string[] {
  return eventPattern.startsWith("entity_facet.") ||
    eventPattern.startsWith("*")
    ? [
        "A role a sync attached is not marked as such in history, so it may be previewed here although it would not start this automation.",
      ]
    : [];
}

const DRY_RUN_UNKNOWN_ACT =
  "The act type of each step is not classified yet; it shows as unknown.";

/**
 * Preview an automation on its N latest real matching events: per event,
 * per step, what the run WOULD do, through the SAME dispatcher
 * (`decideDispatch` + `matchingTriggerView`, origin first) and the SAME
 * executor walk in its dry mode (`previewAutomationRun`). Writes nothing and
 * calls nothing outside the pod.
 *
 * Event selection is the rule dry run's own read ({@link readReplayRows} +
 * {@link matchStoredRows}): the caller's person's events, newest first, a
 * sync's records left out unless the automation opts in.
 *
 * A scheduled or manual automation has no history to match: it is previewed
 * once, as a run started now, with the payload its scheduler or its "Run now"
 * door hands it. A webhook automation is not replayable here.
 */
export async function runAutomationDryRun(
  input: AutomationDryRunInput
): Promise<AutomationDryRunResult> {
  const { automation } = input;
  const config = (automation.triggerConfig ?? {}) as AutomationTriggerConfig;
  const eventCount = Math.min(
    Math.max(input.eventCount ?? AUTOMATION_DRY_RUN_DEFAULT_EVENTS, 1),
    AUTOMATION_DRY_RUN_MAX_EVENTS
  );
  const windowDays = input.windowDays ?? AUTOMATION_DRY_RUN_DEFAULT_WINDOW_DAYS;

  if (
    automation.triggerType === "cron" ||
    automation.triggerType === "manual"
  ) {
    // Where the live run happens: the scheduler hands the automation's own
    // space, none for an all-spaces one; a person may run it from a space.
    const workspaceId =
      automation.triggerType === "cron"
        ? automation.workspaceId
        : (automation.workspaceId ?? input.workspaceId ?? null);
    const now = new Date().toISOString();
    const triggerPayload: Record<string, unknown> =
      automation.triggerType === "cron"
        ? {
            type: "cron",
            expression: (config as { expression?: unknown }).expression,
            scheduledAt: now,
          }
        : { type: "manual", triggeredBy: input.userId, timestamp: now };
    const report = await previewAutomationRun({
      automation,
      workspaceId,
      triggerPayload,
      subjectEntityId: null,
      triggeredBy: automation.triggerType === "cron" ? null : input.userId,
    });
    return {
      status: "ok",
      triggerType: automation.triggerType,
      runs: [
        {
          eventId: null,
          label:
            automation.triggerType === "cron"
              ? "A scheduled run, now"
              : "A run started by you, now",
          storedType: null,
          matchedAs: null,
          timestamp: now,
          ...reportFields(report),
        },
      ],
      wroteNothing: true,
      caveats: [...AUTOMATION_DRY_RUN_CAVEATS, DRY_RUN_UNKNOWN_ACT],
    };
  }

  const eventPattern = config.eventPattern;
  if (automation.triggerType !== "event" || !eventPattern) {
    return {
      status: "not_replayable",
      reason:
        automation.triggerType === "webhook"
          ? "This automation starts on a call from outside the pod, and past calls are not replayed here."
          : "This automation has no event trigger, so there is no history to replay it against.",
    };
  }

  // As live, a clause that cannot be read is said, never counted as "none".
  const unreadable = await recordClauseRefusal(config, automation.createdBy);
  if (unreadable) return { status: "not_replayable", reason: unreadable };

  const since = new Date(Date.now() - windowDays * DAY_MS);
  // A space's automation answers only its space's events and pod-wide ones
  // (the matcher's workspace match): read those. A lens elsewhere reads none.
  if (
    automation.workspaceId &&
    input.workspaceId &&
    input.workspaceId !== automation.workspaceId
  ) {
    return {
      status: "not_replayable",
      reason:
        "This automation belongs to another space: events of this space never start it.",
    };
  }
  const rows = await readReplayRows({
    userId: input.userId,
    eventPattern,
    since,
    workspaceId: automation.workspaceId ?? input.workspaceId,
  });
  const { matched, unreadableCount, originSkippedCount, judged } =
    await matchStoredRows(rows, config, resolveEventProjectIds, {
      createdBy: automation.createdBy,
      workspaceId: automation.workspaceId,
    });

  const projectScoped = typeof config.projectId === "string";
  const runs: AutomationDryRunRun[] = [];
  for (const row of matched.slice(0, eventCount)) {
    const physical = toPhysicalEvent(row);
    const messageEnvelope = deriveMessageEnvelope(
      physical.eventType,
      physical.data
    );
    const base = {
      eventId: row.id,
      storedType: row.type,
      matchedAs: physical.eventType,
      label: describeEventType(physical.eventType),
      timestamp: row.timestamp.toISOString(),
    };
    // The event's scope facts, read as the matcher reads them (project
    // membership as it is today; a demo record's sample projects).
    const scopeEntityId = scopeEntityIdOf(row, physical);
    const scopeFacts = {
      entityId: scopeEntityId,
      projectIds: projectScoped
        ? await resolveEventProjectIds({
            eventType: physical.eventType,
            subjectId: row.subjectId,
            data: physical.data,
            entityId: scopeEntityId,
          })
        : null,
      sampleProjectIds: await resolveEventSampleProjectIds(
        physical.eventType,
        scopeEntityId
      ),
    };
    // THE dispatcher, with the event's origin: history carries no chain
    // cause (the events row keeps none), so only the trigger gate decides.
    const decided = decideDispatch({
      cause: null,
      automations: [
        {
          id: automation.id,
          match: () => {
            const view = matchingTriggerView({
              eventType: physical.eventType,
              data: judged.get(row) ?? physical.data,
              config,
              messageEnvelope,
              scopeFacts,
              origin: originOfStoredRow(row),
              // `matchStoredRows` kept only rows whose record meets it.
              recordMet: true,
            });
            // As live: the run is handed the fact, never the record's fields.
            return view && judged.has(row)
              ? { ...view, data: physical.data }
              : view;
          },
        },
      ],
    });
    const view = decided.runs[0]?.view;
    if (!view) {
      runs.push({
        ...base,
        outcome: "not_started",
        reason:
          "The trigger does not start on this event as the pod reads it now (for example, a demo record).",
        steps: [],
      });
      continue;
    }
    // The matcher's no-space rule: such an event starts only an all-spaces
    // automation, and only its own person's (`everyone` included).
    let noSpaceRefusal: string | null = null;
    if (!row.workspaceId) {
      if (
        automation.workspaceId &&
        !noSpaceEventReachesEverySpace({ eventType: physical.eventType })
      ) {
        noSpaceRefusal =
          "This belongs to no space, so only an automation that covers all spaces starts on it.";
      } else if (
        !automation.workspaceId &&
        !(await actorsOfSamePerson(db, row.userId ?? input.userId)).includes(
          automation.createdBy
        )
      ) {
        noSpaceRefusal =
          "This belongs to no space and to another person, so it does not start this automation.";
      }
    }
    if (noSpaceRefusal) {
      runs.push({
        ...base,
        outcome: "not_started",
        reason: noSpaceRefusal,
        steps: [],
      });
      continue;
    }
    // Where the matcher runs it: the event's space, else the automation's.
    const workspaceId = row.workspaceId ?? automation.workspaceId ?? null;
    const report = await previewAutomationRun({
      automation,
      workspaceId,
      triggerPayload: eventTriggerPayload({
        view,
        subjectId: row.subjectId,
        userId: row.userId ?? input.userId,
        messageEnvelope,
        timestamp: row.timestamp.toISOString(),
      }),
      subjectEntityId:
        deriveEventSubjectEntityId({
          eventType: physical.eventType,
          subjectId: row.subjectId,
          data: physical.data,
        }) ?? null,
      triggeredBy: row.userId ?? input.userId,
      // The event's actor, as the matcher passes it: the governance resolver
      // reads whether it is an agent (a person's id changes nothing).
      producerAgentUserId: row.userId ?? null,
    });
    runs.push({ ...base, ...reportFields(report) });
  }

  return {
    status: "ok",
    triggerType: "event",
    eventPattern,
    windowDays,
    since: since.toISOString(),
    matchingEventCount: matched.length,
    scannedEventCount: rows.length,
    truncated: rows.length >= DRY_RUN_SCAN_LIMIT,
    originSkippedCount,
    runs,
    wroteNothing: true,
    caveats: [
      ...AUTOMATION_DRY_RUN_CAVEATS,
      DRY_RUN_UNKNOWN_ACT,
      ...triggerReplayCaveats(config),
      ...scopeReplayCaveats(config, unreadableCount),
      ...audienceReplayCaveats(config),
      ...originReplayCaveats(originSkippedCount),
      ...roleOriginCaveats(eventPattern),
    ],
  };
}

function reportFields(
  report: DryRunReport
): Pick<AutomationDryRunRun, "outcome" | "reason" | "steps"> {
  return {
    outcome: report.outcome,
    ...(report.reason ? { reason: report.reason } : {}),
    steps: report.steps,
  };
}
