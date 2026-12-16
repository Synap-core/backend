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
  or,
  actorsOfSamePerson,
  type AutomationTriggerConfig,
} from "@synap/database";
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
} from "@synap/jobs/workers/automation-trigger-matcher.js";
// The label SSOT. NEVER hand-write a noun/verb map for a domain token here:
// `resolveObjectNoun`/`resolveActionLabel` both fall through to `humanizeToken`,
// so an event type this module has never seen still renders as words.
import {
  resolveObjectNoun,
  resolveActionLabel,
  humanizeToken,
} from "@synap-core/types/vocabulary";
import { EVENT_PHASES } from "@synap-core/types";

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
  },
>(
  rows: readonly R[],
  config: AutomationTriggerConfig,
  resolveProjectIds: ProjectIdsResolver = resolveEventProjectIds
): Promise<{ matched: R[]; unreadableCount: number }> {
  const matched: R[] = [];
  let unreadableCount = 0;
  const cache = new Map<string, Promise<ReadonlySet<string> | null>>();
  const projectScoped = typeof config.projectId === "string";
  const withoutProject: AutomationTriggerConfig = projectScoped
    ? { ...config, projectId: undefined }
    : config;

  for (const row of rows) {
    // One row per message: a physical twin's `message.*` row is the one counted.
    // NEGCTL: physical twins are no longer skipped (fix 1 reverted).
    if (!eventMatchesTrigger(row, withoutProject)) continue;
    if (!projectScoped) {
      matched.push(row);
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
    if (eventMatchesTrigger(row, config, projectIds)) matched.push(row);
  }
  return { matched, unreadableCount };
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
    // NEGCTL: the physical twins are read again (fix 1 reverted).
    return {
      kind: "in",
      types: [
        ...PERSISTED_MESSAGE_TYPES,
        PHYSICAL_EXTERNAL_MESSAGE,
        PHYSICAL_CHANNEL_MESSAGE,
      ],
    };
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

  const personActorIds = await actorsOfSamePerson(db, input.userId);
  const conditions: SQL[] = [
    inArray(events.userId, personActorIds),
    gte(events.timestamp, since),
  ];
  const prefilter = eventTypePrefilter(eventPattern);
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

  const rows = (await db
    .select({
      id: events.id,
      type: events.type,
      subjectId: events.subjectId,
      data: events.data,
      timestamp: events.timestamp,
    })
    .from(events)
    .where(and(...conditions))
    .orderBy(desc(events.timestamp))
    .limit(DRY_RUN_SCAN_LIMIT)) as StoredEventRow[];

  const { matched, unreadableCount } = await matchStoredRows(
    rows,
    input.triggerConfig
  );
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
