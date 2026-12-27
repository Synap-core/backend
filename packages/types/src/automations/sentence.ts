/**
 * MOVED HERE from `@synap-core/automation-intent` (synap-app) so the BACKEND can
 * reach the rule-sentence grammar: synap-backend's pnpm workspace is only
 * `apps/*` / `packages/*` / `marketplaces/*`, so it cannot resolve a synap-app
 * workspace package — and the CLI, Discord and Hub REST rule doors are all
 * server-side. Same shape as `@synap-core/types/vocabulary`, which moved for the
 * same reason. `@synap-core/automation-intent/src/sentence.ts` is now a
 * re-export shim over this file, so every existing importer is unchanged.
 *
 * The pure "rule sentence" value-model + its bidirectional converters.
 *
 * A rule reads as a sentence — WHEN [event] (WHERE [filter]) → THEN [action] — and
 * is stored as an `automations` row (triggerType/triggerConfig + flowDefinition).
 * This module is the ONE UI-agnostic home for that value-model and the pure
 * functions that convert it to/from the stored automation shape, so every editor
 * lineage (Studio's HeroUI builder, browser's spatial-ui editor) consumes the
 * SAME logic instead of forking it. No React, no HeroUI, no tRPC — framework-free
 * so both `features/*` (HeroUI) and `browser/` (spatial-ui) can import it.
 *
 * It deliberately does NOT depend on `@synap-core/workflows` (a FEATURE package —
 * a core package may not import upward). The flow shape is expressed here as the
 * structural `RuleFlowDefinition`, to which `@synap-core/workflows`'s
 * `AutomationFlowDefinition` is assignable (its node `type` union widens to
 * `string`), so callers pass their concrete flow type in unchanged.
 */

// The ONE door that turns machine tokens into human words (.claude/rules/vocabulary.md).
// Same package, no new dependency — and it is why the generic playbook-run node
// label below is COMPOSED ("Run" + "playbook") rather than hand-written.
import { resolveActionLabel, resolveObjectNoun } from "../vocabulary/index.js";
import { readPlaybookRunMode } from "./rule-run-policy.js";
import type { PlaybookRunNodeDef } from "./flow.js";
import type { WorkerActivatorMode } from "../workers/index.js";

// ── Value-model ───────────────────────────────────────────────────────────────

export type ActionType =
  | "notify"
  | "update_entity"
  | "create_entity"
  | "run_command"
  | "post_message"
  | "call_webhook";

export interface SentenceAction {
  type: ActionType | null;
  config: Record<string, unknown>;
  /**
   * The stored step this action was READ from (`flowToSentenceActions`). Absent
   * on an action the editor added. `toFlowDefinition(actions, base)` uses it to
   * save a step in its place: an unchanged step is kept byte for byte, a
   * changed one keeps its id and position.
   */
  nodeId?: string;
  /**
   * Set when the stored step is one the sentence cannot show (a guard, a
   * query, a branch...). The action is a placeholder, `config` is empty, and
   * `toFlowDefinition(actions, base)` writes the stored step back untouched.
   * See {@link sentenceFit}.
   */
  beyond?: SentenceBeyond;
}

/** Why a stored step is not a line of the sentence (see {@link sentenceFit}). */
export type SentenceBeyondReason =
  /** A step the sentence has no words for: a guard, a query, a delay... */
  | "step_type"
  /** The line splits here: a yes/no or case exit, or more than one next step. */
  | "branch"
  /** The step is reached from more than one step, or never from the trigger. */
  | "join"
  /** A sentence step carrying stored fields the sentence would not keep. */
  | "unread_data";

/** A stored step the sentence cannot show, as an action carries it. */
export interface SentenceBeyond {
  nodeType: string;
  reason: SentenceBeyondReason;
}

/**
 * The subjects a rule's WHEN may name — PRODUCER-BACKED, never aspirational.
 *
 * ── The rule this list obeys ────────────────────────────────────────────────
 * A subject may appear here only if a REAL emit can reach the automation
 * matcher with it. That is THREE conditions, and only the first is obvious:
 *
 *   1. A producer exists — an `oweEvent()` / `emitSideEffects()`
 *      call site carrying that `subjectType`. (`BaseRepository.emitCompleted`
 *      does NOT count: it appends to the fact bus for realtime/SSE/sync and
 *      never enqueues `automation-trigger-match`.)
 *   2. That producer passes a WORKSPACE. `side-effects.ts`'s
 *      `automation-trigger-match` reactor matches on
 *      `Boolean(payload.workspaceId) || subjectType === "external_message"`, so
 *      a workspace-less emit reaches search-indexing and webhooks and NEVER the
 *      matcher. This is what keeps `user` off the list: it has a live producer
 *      that passes no workspace, so a rule on it would install `active` and
 *      never fire. (`sharing` was withheld for the same reason until its only
 *      producer, the dead `sharing` tRPC router, was deleted; it now has none.)
 *   3. `validateEventPattern` accepts the compiled pattern. The rule compiler
 *      (`services/rules/compile.ts:201`) runs it, so a subject outside
 *      `SUBJECT_TYPES` / `DOMAIN_SUBJECT_TYPES` / `CONNECTOR_SUBJECT_TYPES` is
 *      refused at the door. `entity_facet` meets all three since R1
 *      (2026-10-12: it joined `DOMAIN_SUBJECT_TYPES` so a role's `created`
 *      can fire on attach) but is still NOT a picker subject: a role is
 *      chosen as an ENTITY trigger's profile (`profileKind: "role"`), so the
 *      picker keeps one "kind or role" choice instead of a second subject.
 *
 * Pinned by `packages/api/src/__tripwires__/trigger-subject-has-producer.test.ts`,
 * which re-derives all three from source rather than from this comment.
 *
 * ── Deliberately absent ─────────────────────────────────────────────────────
 * `external_channel` — ZERO producers. Its only textual match anywhere is
 *   inside `events/event-types.ts:235` — the catalog file's own note recording
 *   that it removed the entry for exactly this reason. A match in a catalog is
 *   not a call site. `sharing` — ZERO producers since its router was deleted.
 *   `user` — a producer exists but passes no workspace (condition 2).
 *   `inbox_item` — its one producer (`webhooks/intelligence.ts`, `analyzed`)
 *   passes no workspace either.
 *   `entity_facet` — not a picker subject. Its pattern IS authorable now
 *   (`DOMAIN_SUBJECT_TYPES`), reached only as an entity trigger on a ROLE
 *   (`profileKind: "role"` + `created` → `entity_facet.attach.completed`), so
 *   the picker's one "kind or role" choice covers it.
 *   `projectMember` — reachable, but only through ONE narrow path, and the
 *   emit is GENERIC. `jobs/workers/materializer.ts:313` is the producer: a
 *   post-write `emitSideEffects({ subjectType, … })` over the variable it read
 *   off an approved proposal, which carries a workspace. `:236` is only the
 *   `case "projectMember":` that lets execution reach it — it emits nothing
 *   itself, and citing it as the producer (as an earlier version of this
 *   comment did) hides the fact that a NAME-based grep finds no `projectMember`
 *   emit anywhere. So the honest statement is: it fires for an agent grant that
 *   went through a proposal, and never for a direct human grant, because
 *   `routers/relations.ts:866` uses `auditLog` alone. A rule here would miss
 *   most real grants. Give that door an owed fact and the subject
 *   becomes eligible.
 *   `tag`, `message`, `agent`, `agentRun`, `chatThread`, `workspaceMember`,
 *   `inboxItem` (camel), `feed_item` — no producer at all, on either root.
 *
 * ── `feed_item` was REMOVED, not renamed ────────────────────────────────────
 * It compiled to `feed.new_item.completed`, and the ONLY `feed` producer
 * (`jobs/workers/entity-extract-worker.ts:809`) emits action `entity_extract`.
 * So `feed_item` was a shipped trigger that could never fire — the exact defect
 * this list exists to prevent. `feed` (which CAN fire, as `feed.*`) replaces it.
 * Nothing round-tripped to `feed_item` anyway: `triggerToSentence` reads the
 * pattern's FIRST segment, which is `feed`.
 */
export const TRIGGER_SUBJECT_CATEGORIES = [
  "entity",
  "document",
  "proposal",
  "relation",
  // `link` — the dependency door (`services/links/dependency-links.ts`,
  // `recordLinkMutation`) emits `link.create|delete.completed` with a workspace
  // and `{ linkType, fromType, fromId, toType, toId }`, so "When a dependency
  // is added" (`link.create.completed` WHERE linkType is `blocked_by`) is a
  // rule. Entity `blocks`/`depends_on` relations moved onto this edge
  // (backend 4eacdeaf): a stored `relation.*` rule filtered on those types is
  // still honoured by the matcher (`legacyDependencyRelationViews`).
  "link",
  "role",
  "project",
  "workspace",
  "view",
  "skill",
  "template",
  "tool",
  "apiKey",
  "focus_session",
  "command",
  "capture",
  "notification",
  "proactive",
  "feed",
  "hydration",
  "connector_sync",
  "channel_message",
  "external_message",
  "external_webhook",
  "messaging_account",
] as const;

export type TriggerSubjectCategory =
  (typeof TRIGGER_SUBJECT_CATEGORIES)[number];

export type ActionVerb =
  | "created"
  | "updated"
  | "deleted"
  // A thing's lifecycle status MOVED (work model L2) — the one transition
  // event of the moveStatus door, `entity.transition.completed`. Kinds AND
  // roles: a role's status lives on its facet, which no "updated" sees.
  | "transitioned"
  // A focus session ENDED (closed, cancelled or failed; `status` says which)
  // — the close door's one event, `focus_session.closed.completed`. A
  // playbook link (`run_ended` activator) compiles onto it.
  | "closed"
  | "received"
  | "completed"
  | "approved"
  | "rejected";

export type ConditionOperator =
  | "is"
  | "is_not"
  | "contains"
  | "starts_with"
  | "greater_than"
  | "less_than"
  | "changed_to"
  | "is_true"
  | "is_false"
  // Relative time window — the DATE operator. Its `value` is a
  // `TRIGGER_FILTER_WINDOWS` key ("today", "past", "next_7_days", …), not an
  // instant, so the rule means the same thing every day it runs. An absolute
  // date would freeze at authoring time.
  | "is_within";

export interface ConditionRow {
  id: string;
  key: string;
  operator: ConditionOperator;
  value: string;
}

export type CronFrequency =
  "hourly" | "daily" | "weekdays" | "weekly" | "monthly" | "custom";

export interface SentenceTrigger {
  triggerType: "event" | "cron";
  // event
  subjectCategory?: TriggerSubjectCategory;
  profileSlug?: string;
  /**
   * `"role"` when an ENTITY trigger's `profileSlug` names a ROLE (Kind +
   * Facets). Only `created` reads it: a role is never created, it is
   * ATTACHED, so "a lead is created" compiles to the facet-attach event
   * (`entity_facet.attach.completed`, see {@link buildEventPattern}).
   * Absent = a kind — every rule written before roles could be subjects.
   */
  profileKind?: "kind" | "role";
  actionVerb?: ActionVerb;
  conditions?: ConditionRow[];
  // cron
  cronFrequency?: CronFrequency;
  cronTime?: string; // "HH:mm" 24h
  cronDays?: number[]; // 0=Sun..6=Sat
  cronDayOfMonth?: number; // 1–28
  cronTimezone?: string; // IANA; absent = the owner's zone, stamped at insert
}

/**
 * The whole sentence a rule editor edits: a trigger (null until chosen), the
 * WHERE conditions, and the ordered THEN actions. This is the canonical shape
 * both editor lineages hold in state and pass through the converters below.
 */
export interface RuleSentenceValue {
  trigger: SentenceTrigger | null;
  conditions: ConditionRow[];
  actions: SentenceAction[];
}

/**
 * Structural mirror of `@synap-core/workflows` `AutomationFlowDefinition`, kept
 * here so this core module needs no feature dependency. Node `type` is `string`
 * (the union in the feature type widens to it), so a concrete
 * `AutomationFlowDefinition` is assignable to this in both directions the
 * converters need.
 */
// NOTE: `type` aliases (object literals), NOT `interface`s — an object-literal
// type carries the implicit string index compatibility that lets it satisfy the
// backend mutation's `Record<string, unknown>[]` node/edge shape, which an
// interface (open to augmentation) does not.
export type RuleFlowNode = {
  id: string;
  type: string;
  position: { x: number; y: number };
  data: Record<string, unknown>;
};

export type RuleFlowEdge = {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string;
  animated?: boolean;
  label?: string;
};

export type RuleFlowDefinition = {
  nodes: RuleFlowNode[];
  edges: RuleFlowEdge[];
};

export interface BackendTrigger {
  triggerType: "event" | "cron" | "webhook" | "manual";
  triggerConfig: Record<string, unknown>;
}

// ── Sentence → backend (forward converters) ───────────────────────────────────

/**
 * MOOD BRIDGE — the sentence's PAST-tense `ActionVerb` → the event catalog's
 * IMPERATIVE action segment.
 *
 * The two vocabularies were never bridged, and the miss was invisible: the
 * sentence says "when an entity is *created*", while every emitted event and
 * `EVENT_ACTIONS` (`@synap-core/types/events/unified`) uses *create*. So
 * `buildEventPattern` emitted `entity.created.completed` — a pattern no emitter
 * produces and `validateEventPattern` REJECTS, which means the automation
 * create door (`routers/automations.ts:579`) refused it outright. Every
 * entity-event rule was therefore unbuildable. WHEN-side twin of the cron-key
 * bug below and of the `type:"action"` THEN bug fixed in `7dd1b233`.
 *
 * Only the three CRUD verbs have an entity event to map onto. A verb with no
 * entity event (`received`/`completed`/`approved`/`rejected`) is deliberately
 * left UNMAPPED so it reaches `validateEventPattern` and is refused by the
 * runtime's own message, rather than being silently rewritten into a different
 * rule than the author wrote.
 */
const VERB_TO_EVENT_ACTION: Partial<Record<ActionVerb, string>> = {
  created: "create",
  updated: "update",
  deleted: "delete",
  transitioned: "transition",
};

/**
 * Inverse of {@link VERB_TO_EVENT_ACTION}, for the round trip back to a sentence.
 *
 * ⚠️ This must cover every middle segment `buildEventPattern` can EMIT, not
 * just the three that come from `VERB_TO_EVENT_ACTION`. It did not: the
 * `capture` entry writes `capture.complete.completed`, whose middle segment is
 * `complete` — absent here, so the reader fell through to the raw cast below
 * and produced `actionVerb: "complete"`, which is not in the `ActionVerb`
 * union. A pattern this module produces, this module then refused to read: the
 * WHEN row loaded blank and re-saving dropped the trigger. `received` and
 * `created` round-trip only by luck (they happen to spell an `ActionVerb`).
 *
 * `feed.new_item.completed` is still unreadable, and deliberately left so:
 * `new_item` has no `ActionVerb`, and inventing one here would be a fourth
 * spelling of a vocabulary the union owns. That is the same parity gap the
 * comment in `buildEventPattern` names.
 */
const EVENT_ACTION_TO_VERB: Record<string, ActionVerb> = {
  create: "created",
  update: "updated",
  delete: "deleted",
  complete: "completed",
  transition: "transitioned",
};

/**
 * The filter key an ENTITY trigger's chosen profile compiles to.
 *
 * Every entity event names the kind under `profileSlug` — except a
 * TRANSITION, whose subject may be a ROLE: a facet's move carries the
 * entity's kind in `profileSlug` and the role in `role`. Filtering a role's
 * transition on `profileSlug` matches nothing; filtering a kind's on it ALSO
 * matches every role's move on an entity of that kind. So a transition names
 * the profile WHOSE LIFECYCLE MOVED in one key, `lifecycleProfile` (= `role ??
 * profileSlug`, written by `emitLifecycleTransition`), and the picker's one
 * "kind or role" choice compiles there. Both directions of the grammar read
 * this one function.
 */
export function entityKindFilterKey(
  actionVerb: ActionVerb | undefined
): "profileSlug" | "lifecycleProfile" {
  return actionVerb === "transitioned" ? "lifecycleProfile" : "profileSlug";
}

/** The facet-attach event a role's `created` compiles to. */
export const ROLE_ATTACH_EVENT_PATTERN = "entity_facet.attach.completed";

function isRoleAttachTrigger(trigger: SentenceTrigger): boolean {
  return (
    trigger.subjectCategory === "entity" &&
    trigger.actionVerb === "created" &&
    trigger.profileKind === "role"
  );
}

export function buildEventPattern(trigger: SentenceTrigger): string {
  if (!trigger.subjectCategory) return "";
  const { subjectCategory, actionVerb } = trigger;

  // ── ABSENT VERB IS A WILDCARD, NOT A MISSING "created" ──────────────────
  //
  // 🔴 This used to default an absent verb to `"create"`, so "any activity on a
  // notification" compiled to a create-only pattern and the author was never
  // told. The catalog OFFERS `X.*` on purpose (`buildEventCatalog` pushes a
  // subject-level wildcard for every connector / observation / domain subject,
  // to fix the cold-start severance where a rule cannot be written against an
  // event nobody has fired yet), `matchPattern` really returns true on the
  // first `*` segment, and `validateEventPattern` really accepts `X.*` — so the
  // wildcard was authorable everywhere EXCEPT through this function, which is
  // the one door the sentence grammar has.
  //
  // `triggerToSentence` is the other half: it must read `*` back as an ABSENT
  // verb, not cast it into `actionVerb`. Both halves move together or the
  // wildcard survives one save and is silently narrowed on the next.
  if (!actionVerb) return `${subjectCategory}.*`;

  const entityAction = VERB_TO_EVENT_ACTION[actionVerb] ?? actionVerb;

  // A ROLE "created" = the role ATTACHED. The facet doors emit
  // `entity_facet.attach` (`emitFacetAttached`) with the parent in
  // `data.entityId` and the role in `data.profileSlug`, so the kind filter
  // below (`profileSlug`) reads the role there unchanged.
  if (isRoleAttachTrigger(trigger)) return ROLE_ATTACH_EVENT_PATTERN;

  // Subjects whose real emit spells its action OUTSIDE the CRUD vocabulary, so
  // the generic `${subject}.${entityAction}.completed` below would name a
  // pattern nothing emits.
  //
  // ⚠️ These entries apply ONLY when the author picked a verb. Until this
  // change they also swallowed the wildcard case — `notification` with no verb
  // returned `notification.created.completed`, i.e. the menu said "Any
  // notification activity" and the compiler stored created-only. The label was
  // not wrong; the pattern was. Narrowing a choice the author made, invisibly,
  // is the same class as the dropped WHERE operator above.
  //
  // RESIDUAL, stated rather than hidden: for the three non-`entity` entries the
  // chosen verb is still IGNORED — `notification` + "updated" compiles to
  // `notification.created.completed`, because that is the only notification
  // event with a producer and `notification.update.completed` would be inert.
  // The honest fix is at the PICKER (offer no verb for a subject whose pattern
  // does not vary with one), not here: mapping the verb through would trade a
  // narrowed rule for a dead one. Until a picker does that, an absent verb is
  // the only fully-truthful choice for these three.
  const PATTERN_MAP: Record<string, string> = {
    entity: `entity.${entityAction}.completed`,
    external_message: "external_message.received.completed",
    capture: "capture.complete.completed",
    notification: "notification.created.completed",
  };

  return (
    PATTERN_MAP[subjectCategory] ??
    `${subjectCategory}.${entityAction}.completed`
  );
}

export function buildCronExpression(trigger: SentenceTrigger): string {
  const [hh, mm] = (trigger.cronTime ?? "09:00").split(":").map(Number);
  const h = hh ?? 9;
  const m = mm ?? 0;

  switch (trigger.cronFrequency) {
    case "hourly":
      return `0 * * * *`;
    case "daily":
      return `${m} ${h} * * *`;
    case "weekdays":
      return `${m} ${h} * * 1-5`;
    case "weekly": {
      const days = (trigger.cronDays ?? [1]).join(",");
      return `${m} ${h} * * ${days}`;
    }
    case "monthly": {
      const dom = trigger.cronDayOfMonth ?? 1;
      return `${m} ${h} ${dom} * *`;
    }
    default:
      return `${m} ${h} * * *`;
  }
}

/**
 * A WHERE row → the runtime filter value the matcher can actually evaluate.
 *
 * `undefined` means "emits nothing" — either the row is incomplete, or its
 * operator has no runtime equivalent. The three text operators (`contains`,
 * `starts_with`, `changed_to`) are in the sentence vocabulary but NOT in
 * `TRIGGER_FILTER_OPERATORS`, so they cannot be evaluated at all; the rule
 * compiler refuses them BY NAME rather than letting them degrade to equality,
 * which is how "contains" silently became "equals".
 */
export function conditionToFilterValue(row: ConditionRow): unknown {
  switch (row.operator) {
    // Booleans carry no `value` — the operator IS the value.
    case "is_true":
      return true;
    case "is_false":
      return false;
    case "is":
      return row.value ? row.value : undefined;
    case "is_not":
      return row.value ? { $ne: row.value } : undefined;
    case "greater_than":
      return row.value ? { $gt: row.value } : undefined;
    case "less_than":
      return row.value ? { $lt: row.value } : undefined;
    // ── THE DATE UNLOCK ───────────────────────────────────────────────────
    // `date` was refused outright by the authoring grammar because
    // `toComparableNumber` could not read an ISO string, so every ordered
    // comparison on a date failed closed. Coercion now understands dates, and
    // this compiles the relative half. The window NAME is carried through
    // verbatim; `validateTriggerFilters` refuses one that is not in the closed
    // set, at the door, rather than letting it fail closed at 3am.
    case "is_within":
      return row.value ? { $within: row.value } : undefined;
    // Substring on a string, membership in an array. Both compare
    // case-insensitively on strings — see the note on `TRIGGER_FILTER_OPERATORS`.
    case "contains":
      return row.value ? { $contains: row.value } : undefined;
    case "starts_with":
      return row.value ? { $starts_with: row.value } : undefined;
    // STILL REFUSED, and this one is not an omission. `changed_to` asks "did
    // this field become X", which needs the value BEFORE the event as well as
    // after; the matcher is handed one payload and has no previous state to
    // compare against. Emitting nothing would silently WIDEN the rule, so the
    // compiler refuses it by name. The `changed.<field>` flag is the shape that
    // does work, because the producer computes the diff.
    case "changed_to":
      return undefined;
  }
}

/** Operators the sentence offers that the runtime cannot evaluate. */
export const UNEVALUABLE_CONDITION_OPERATORS: readonly ConditionOperator[] = [
  // `contains` and `starts_with` LEFT this list when `$contains`/`$starts_with`
  // were implemented in the matcher. `changed_to` remains because it needs the
  // pre-event value, which no payload carries — see `conditionToFilterValue`.
  "changed_to",
];

/** Operators that are complete WITHOUT a value — the operator is the value. */
export const VALUELESS_CONDITION_OPERATORS: readonly ConditionOperator[] = [
  "is_true",
  "is_false",
];

/**
 * THE refusal sentence for an unevaluable WHERE operator — ONE string, shared.
 *
 * `services/rules/compile.ts` refuses these by name and this converter now
 * throws on them, and those are two doors answering the same question. Two
 * hand-written messages for one refusal is a fork the moment either is
 * reworded, so the wording lives here and both doors import it.
 */
export function unevaluableConditionMessage(row: {
  key: string;
  operator: string;
}): string {
  return `The WHERE condition on "${row.key}" uses "${row.operator.replace(/_/g, " ")}", which this trigger cannot evaluate — the automation matcher only understands is, is not, greater than, less than, is true and is false. Rewrite the condition with one of those.`;
}

/**
 * Thrown by {@link toBackendTrigger} when a WHERE row names an operator the
 * runtime cannot evaluate.
 *
 * ── WHY A THROW AND NOT A DROP ──────────────────────────────────────────────
 * The drop was SILENT and it WIDENED the rule. `conditionToFilterValue` returns
 * `undefined` for `contains` / `starts_with` / `changed_to`, this function
 * folded with `if (compiled !== undefined)`, and the row simply vanished — so a
 * rule fired on exactly the events its author had just excluded. Worse, the
 * loss is UNRECOVERABLE downstream: `automations.create` receives an
 * already-compiled `triggerConfig`, so the server sees two filter keys where the
 * author wrote three and there is NO ABSENCE FOR IT TO VALIDATE.
 * `validateTriggerFilters` (the create-door gate) can only judge the operators
 * that are PRESENT; it is structurally incapable of catching this, and the two
 * WHERE editors were the only thing standing between a user and a widened rule.
 *
 * A throw is the only refusal shape available to a pure converter with this
 * signature, and refusing loudly beats widening silently: the worst case is an
 * error a caller must handle, against a rule that quietly does the opposite of
 * what it says.
 *
 * `clause` is `"WHERE"` so a caller can point at the failing row in the author's
 * own sentence vocabulary, exactly as `RuleCompileFailure` does.
 */
export class UnevaluableConditionError extends Error {
  readonly clause = "WHERE" as const;
  readonly key: string;
  readonly operator: string;
  constructor(row: { key: string; operator: string }) {
    super(unevaluableConditionMessage(row));
    this.name = "UnevaluableConditionError";
    this.key = row.key;
    this.operator = row.operator;
  }
}

export function toBackendTrigger(
  trigger: SentenceTrigger,
  conditions: ConditionRow[]
): BackendTrigger {
  if (trigger.triggerType === "cron") {
    const cron = buildCronExpression(trigger);
    return {
      triggerType: "cron",
      triggerConfig: {
        // `expression` is the EXECUTOR-TRUE key — AUTHORITATIVE. The cron
        // scheduler (`jobs/src/workers/automation-schedule-waits.ts`) and the
        // create/update door's `nextRunAt` computation
        // (`routers/automations.ts`) both read `triggerConfig.expression`; a
        // flow compiled with only `.cron` gets `nextRunAt: null` and NEVER
        // FIRES — invisibly, because `triggerToSentence` below round-trips
        // `.cron` perfectly, so the editor shows nothing wrong. WHEN-side twin
        // of the `type:"action"`/`ActionType` THEN-side bug fixed in
        // `7dd1b233`. Tripwire: `cron-expression-key-parity.tripwire.test.ts`
        // (NOT `sentence.test.ts`, which carries no cron assertion — a wrong
        // pointer is how a guard gets deleted as redundant).
        expression: cron,
        // `cron` is kept for BACKWARD COMPATIBILITY: automations already
        // stored before this fix carry only `.cron`, and `triggerToSentence`
        // below reads `expression ?? cron` so both shapes still load. Do not
        // remove — it would orphan existing rows' round-trip.
        cron,
        // Absent (undefined, dropped from the stored JSON): the insert gives a
        // new rule its owner's zone, and an edit keeps the row's
        // (`withCronTimezone`, @synap/database).
        timezone: trigger.cronTimezone,
      },
    };
  }

  if (trigger.triggerType === "event") {
    const pattern = buildEventPattern(trigger);
    // THE WHERE OPERATOR IS LOAD-BEARING AND WAS BEING DISCARDED.
    //
    // 🔴 This loop used to be `if (row.key && row.value) filters[row.key] =
    // row.value` — `row.operator` was never read, so all nine `ConditionOperator`
    // members compiled to bare EQUALITY. "when status is NOT done" became
    // `{status: "done"}`, i.e. the rule fired on exactly the events its author
    // excluded. That is inverted semantics, not silence, and it is worse than a
    // rule that never fires. `greater_than` collapsed to equality the same way.
    //
    // Invisible from the editor, for the same reason the cron-key bug was:
    // `flowToConditions` below hardcoded `operator: "is"` on the way back, so a
    // mangled rule reloaded looking exactly as written.
    //
    // The runtime's operator vocabulary is `TRIGGER_FILTER_OPERATORS`
    // (`./filter-operators`), which `matchFilters` → `evaluateTriggerFilterValue`
    // evaluates and the create door validates against — one vocabulary, so a
    // filter this emits can always be evaluated.
    const filters: Record<string, unknown> = {};
    for (const row of conditions) {
      if (!row.key) continue;
      // REFUSE, never drop. See `UnevaluableConditionError` for why this is a
      // throw: the row's disappearance WIDENS the rule, and it is gone before
      // any server-side validator could see it. Checked ahead of
      // `conditionToFilterValue` so the refusal names the OPERATOR rather than
      // reporting the generic "emits nothing" that an incomplete row also
      // produces — those are different problems and only one of them is a lie.
      if (
        (UNEVALUABLE_CONDITION_OPERATORS as readonly string[]).includes(
          row.operator
        )
      ) {
        throw new UnevaluableConditionError(row);
      }
      const compiled = conditionToFilterValue(row);
      // A row that still emits nothing here is INCOMPLETE (a missing value),
      // not unevaluable. It also widens, and `services/rules/compile.ts` refuses
      // it on the rule lane — but a half-typed row is a normal intermediate
      // state in a live editor, so throwing on it would make the converter
      // unusable for the surfaces that call it while the author is still
      // typing. Named here so the asymmetry is a decision, not an oversight.
      if (compiled !== undefined) filters[row.key] = compiled;
    }
    // WHERE the chosen kind goes, and why it is NOT one key.
    //
    // 🔴 `triggerConfig.profileSlug` (top level) is read by the runtime matcher
    // in exactly ONE place: `matchTriggerSpecificFilters`'s
    // `if (eventType.startsWith("capture."))` branch, against
    // `data.profileSlugs` (PLURAL — a capture carries several). There is no
    // `entity.` branch. So an entity rule that said "when a PERSON is created"
    // compiled to a top-level key nothing reads, passed every check, reported
    // itself live, and fired on every company, task and note in the workspace —
    // with `wakeAgent` on the THEN, an agent turn per entity.
    //
    // For an ENTITY trigger the kind belongs in `filters`, which the GENERIC
    // `matchFilters` evaluates against the event's own `data`. The event catalog
    // agrees: `ENTITY_CREATED` declares `filterKeys: ["profileSlug"]`.
    //
    // ⚠️ MEASURED SCOPE — narrower than an earlier version of this comment
    // claimed. `entity.create` emits DO carry `data.profileSlug`
    // (`routers/capture.ts:3142,3579`, `run-gcal-import.ts:211`). But of the 9
    // entity UPDATE/DELETE/RESTORE emit sites, **8 do not** — only
    // `routers/entities/helpers.ts:467` does. So a kind-filtered rule on
    // "updated" or "deleted" currently matches NOTHING, where before this change
    // it matched EVERYTHING.
    //
    // That is a deliberate trade, not an oversight: silence is recoverable and
    // visible to the author, whereas firing on every kind spends an agent turn
    // per unrelated entity when the THEN carries `wakeAgent`. The real fix is to
    // make those 8 emits carry the kind the catalog says they filter on — each
    // needs a lookup it does not currently do, so it is its own change.
    // `__tripwires__/entity-emits-carry-declared-filter-keys.test.ts` pins the
    // gap so it cannot grow silently.
    //
    // `capture` keeps the top-level key, because its branch reads a DIFFERENT
    // shape (`profileSlugs`, plural) that `matchFilters` could not evaluate.
    const isEntityTrigger = trigger.subjectCategory === "entity";
    if (trigger.profileSlug && isEntityTrigger) {
      filters[entityKindFilterKey(trigger.actionVerb)] = trigger.profileSlug;
    }

    return {
      triggerType: "event",
      triggerConfig: {
        ...(pattern ? { eventPattern: pattern } : {}),
        ...(trigger.profileSlug && !isEntityTrigger
          ? { profileSlug: trigger.profileSlug }
          : {}),
        ...(Object.keys(filters).length ? { filters } : {}),
      },
    };
  }

  return {
    triggerType: trigger.triggerType as "webhook" | "manual",
    triggerConfig: {},
  };
}

/**
 * Sentence `ActionType` → the executor-true output-node `outputType`. The
 * sentence vocabulary is a FRIENDLY alias set; the automation executor only runs
 * `type:"output"` nodes keyed on these `outputType`s (steps/output.ts) — so the
 * converter MUST translate, or the THEN silently never fires. `run_command` is
 * the one action that is NOT an output node: it compiles to a `type:"command"`
 * node (executor: automation-executor.ts `case "command"`), handled separately.
 */
const ACTION_TO_OUTPUT_TYPE: Record<
  Exclude<ActionType, "run_command">,
  string
> = {
  notify: "notification",
  create_entity: "entity_create",
  update_entity: "entity_update",
  post_message: "channel_message",
  call_webhook: "webhook",
};

const OUTPUT_TYPE_TO_ACTION: Record<string, ActionType> = Object.fromEntries(
  Object.entries(ACTION_TO_OUTPUT_TYPE).map(([action, output]) => [
    output,
    action as ActionType,
  ])
);

/**
 * THE EXECUTOR-TRUE THEN DIALECT — `type: null` + `config.__*`.
 *
 * `SentenceAction.type` is the friendly `ActionType` lineage (`notify`,
 * `create_entity`, …). It cannot express two shapes the executor supports:
 *   • a CAPABILITY verb call — there is no `ActionType` slot for "call this verb
 *     on this capability";
 *   • an output type with no `ActionType` at all. `ACTION_TO_OUTPUT_TYPE` covers
 *     five of the executor's eleven outputs; `facet_attach`, `relation_create`,
 *     `set_state`, `session_update` and the rest have no friendly alias.
 * So an authoring surface offering the FULL executor vocabulary — which
 * `browser/.../rule-sentence/sentence-io.ts` does — sets `type: null` and puts
 * the executor-true target in `config` under these `__`-prefixed keys.
 *
 * 🔴 Until this was written the grammar could only READ that dialect, never
 * WRITE it: `toFlowDefinition` dropped every `type: null` action, so a sentence
 * authored in the browser compiled to a trigger wired to NOTHING and the rule
 * compiler refused it as "no THEN". The forward and reverse halves of ONE
 * grammar disagreed about what a THEN is — which is why the rule compiler had
 * no producer it could actually consume. Keep the two halves symmetric.
 *
 * These keys are in-memory bookkeeping and are STRIPPED before persisting, so
 * nothing `__`-prefixed ever reaches a stored flow. The `__` prefix exists so a
 * third-party verb param can never collide with them.
 */
const OUTPUT_TYPE_KEY = "__outputType";
const CAPABILITY_NODE_TYPE_KEY = "__nodeType";
const CAPABILITY_ID_KEY = "__capabilityId";
const CAPABILITY_VERB_ID_KEY = "__verbId";
const CAPABILITY_ACTION_KEY = "__actionKey";
// Playbook-run THEN bookkeeping. A `type:"playbook_run"` flow node (executor:
// automation-executor.ts `case "playbook_run"` → `executePlaybookRun`) has no
// `ActionType` slot either, so its action carries `type: null` and encodes the
// playbook reference + agent selector in `config` under these keys. The node's
// own data shape is `{ playbookId?, playbookName?, paramsMapping?, agentType? }`
// — read field-by-field by the executor and required-one-of by
// `validate-flow.ts` `case "playbook_run"`.
const PLAYBOOK_ID_KEY = "__playbookId";
const PLAYBOOK_NAME_KEY = "__playbookName";
const PLAYBOOK_AGENT_TYPE_KEY = "__agentType";
/**
 * GOAL OVERRIDE — what the spawned session is FOR, stated by the rule rather
 * than by the playbook.
 *
 * Without it a `playbook_run` THEN can only inherit the playbook's own
 * `goalTemplate`, so every rule that runs the same playbook spawns a session
 * with an identical goal and the reason THIS rule fired is nowhere in the
 * session. The value is a TEMPLATE in the same two grammars the goalTemplate
 * already speaks — `{{trigger.payload.x}}` / `{{steps.x.output.y}}` (resolved
 * against the automation StepContext) and `@{arg:name:type}` (substituted
 * against the resolved params) — because it is resolved by the SAME resolver
 * (`executePlaybookRun`'s `goalResolver` → `runPlaybook` → `resolveGoal`), not
 * by a second interpolator.
 *
 * Bookkeeping, so `persistedConfig` keeps it out of `paramsMapping`; it lands
 * on the node as `data.goalOverride` (declared on `PlaybookRunNodeDef.data`).
 */
const PLAYBOOK_GOAL_KEY = "__goal";
/**
 * FILING — the project / track the spawned session is born into. Bookkeeping
 * (kept out of `paramsMapping`); lands on the node as `data.projectId` /
 * `data.trackId`, which `executePlaybookRun` forwards to `runPlaybook`. Without
 * these keys editing and re-saving a rule through the sentence grammar would
 * silently drop the filing.
 */
const PLAYBOOK_PROJECT_KEY = "__projectId";
const PLAYBOOK_TRACK_KEY = "__trackId";
/**
 * PARENT SESSION — the session a worker enabled FOR A SESSION files its runs
 * under (`spawned_from`). Bookkeeping (kept out of `paramsMapping`); lands on
 * the node as `data.parentSessionId`, which `executePlaybookRun` forwards to
 * `runPlaybook`. Without this key a re-save through the sentence grammar would
 * silently turn a session's worker into a free-standing one.
 */
const PLAYBOOK_PARENT_SESSION_KEY = "__parentSessionId";
/**
 * STAGE WORKER — the node's `worker` spec (`PlaybookRunWorkerSpec`,
 * @synap/database): an enabled worker's size, status, threshold and backlog
 * limit (work model L4). Bookkeeping, so it never leaks into `paramsMapping`;
 * lands on the node as `data.worker`, forwarded WHOLE to `runPlaybook`.
 */
const PLAYBOOK_WORKER_KEY = "__worker";
/**
 * HAND-OFF — the agent each run is handed to (`data.handToAgentId`, a
 * schedule activator's `handToAgentId`). Bookkeeping, kept out of
 * `paramsMapping`.
 */
const PLAYBOOK_HAND_TO_KEY = "__handToAgentId";
/**
 * MODE — what the `playbook_run` node materializes (`run` | `appointment` |
 * `propose`, `readPlaybookRunMode` in `./rule-run-policy`). The rule editor
 * writes `propose` here for "propose a playbook, I decide"; it lands on the
 * node as `data.mode`. `run` (the default) is OMITTED from the node, so a
 * pre-existing sentence round-trips to a byte-identical node.
 *
 * EXPORTED so the browser editor writes the same key instead of a copy.
 */
export const PLAYBOOK_RUN_MODE_KEY = "__mode";
/**
 * The generic display label for a playbook-run node — used when the sentence
 * references its playbook by ID (the common case), so no name is available to
 * show. Composed through the vocabulary door in IMPERATIVE mood ("Run"), because
 * a flow node names what the step WILL do; never hand-written.
 */
const PLAYBOOK_RUN_LABEL = `${resolveActionLabel(
  "run",
  "imperative"
)} ${resolveObjectNoun("playbook").toLowerCase()}`;

/**
 * The `label` a `playbook_run` node is born with — the playbook's own name when
 * the sentence carries one, else the generic vocabulary-composed fallback.
 *
 * EXPORTED because there are TWO writers of this node — this module's
 * `toFlowDefinition` (the rule door) and `sentenceToWriteInput`
 * (@synap/automation-intent, the app's authoring surface) — and
 * `PlaybookRunNodeDef.data.label` is declared REQUIRED. The app-side writer
 * emitted no label at all, so the same authored sentence produced a node with a
 * label through one door and a node missing a required field through the other.
 * One function, so the two cannot drift; see the parity test that reads both.
 */
export function playbookRunNodeLabel(playbookName?: string): string {
  return typeof playbookName === "string" && playbookName.length > 0
    ? playbookName
    : PLAYBOOK_RUN_LABEL;
}

/**
 * EXPORTED so the browser's `sentence-io.ts` can derive its `RESERVED_CONFIG_KEYS`
 * from this list instead of re-declaring it.
 *
 * 🔴 Two independent copies of one vocabulary is this repo's dominant defect, and
 * this list is load-bearing in a way that fails SILENTLY: `persistedConfig` strips
 * by EXACT MEMBERSHIP, not by `__` prefix. Add a sixth in-memory key on the
 * browser side (`__label`, a per-param provenance marker) and the browser's own
 * writer strips it — but a sentence sent to `skills.createRule` goes through
 * `persistedConfig`, which does not know it, so `__label` lands verbatim in the
 * stored node's `data.config` and the executor reads it as a real output param.
 * `validateFlowDefinition` checks node SHAPE, not config keys, so it persists
 * green and misbehaves at run time.
 */
export const BOOKKEEPING_KEYS: readonly string[] = [
  OUTPUT_TYPE_KEY,
  CAPABILITY_NODE_TYPE_KEY,
  CAPABILITY_ID_KEY,
  CAPABILITY_VERB_ID_KEY,
  CAPABILITY_ACTION_KEY,
  PLAYBOOK_ID_KEY,
  PLAYBOOK_NAME_KEY,
  PLAYBOOK_AGENT_TYPE_KEY,
  PLAYBOOK_GOAL_KEY,
  PLAYBOOK_PROJECT_KEY,
  PLAYBOOK_TRACK_KEY,
  PLAYBOOK_RUN_MODE_KEY,
  PLAYBOOK_WORKER_KEY,
  PLAYBOOK_PARENT_SESSION_KEY,
  PLAYBOOK_HAND_TO_KEY,
];

/**
 * "Always propose this" — the sentence for a STANDING propose rule: WHEN an
 * entity of `profileSlug` is created, PROPOSE running `playbookId` on it.
 *
 * Built HERE, with the grammar's own bookkeeping keys, so a client offering
 * the shortcut (the capture receipt's playbook chip) sends a sentence the rule
 * door compiles — never a hand-spelled `__playbookId`. Created through
 * `skills.createRule` (governed), which compiles it with `compileRuleSentence`.
 */
export function proposePlaybookOnKindSentence(input: {
  playbookId: string;
  profileSlug: string;
}): RuleSentenceValue {
  return playbookActivatorSentence({
    playbookId: input.playbookId,
    profileSlug: input.profileSlug,
    on: "created",
    mode: "propose",
  });
}

/**
 * The WHEN of a playbook ACTIVATOR (`PlaybookActivator`, @synap/playbooks):
 *
 *   `created`       — WHEN an entity of `profileSlug` is created; for a ROLE
 *                     (`profileKind: "role"`), WHEN that role is ATTACHED
 *                     (`entity_facet.attach.completed`) — a role is never
 *                     created on its own, and the entity's create event
 *                     names its kind.
 *   `enters_status` — WHEN the subject (a kind OR a role) ENTERS `status`.
 *   `run_ended`     — WHEN a run of another playbook ENDS (a link): the
 *                     session close event, on that playbook and outcome.
 *
 * `enters_status` follows the event that actually fires for the property:
 *
 *   • `statusProperty` IS the profile's declared lifecycle
 *     (`lifecycle: "declared"`) → `entity.transition.completed` filtered on
 *     `lifecycleProfile` (the kind or role whose lifecycle moved) and `to`.
 *     This is the moveStatus door's one event (work model L2): it fires for a
 *     ROLE too, whose status lives on its facet, and only on a real move — a
 *     write that leaves the status where it is emits no transition, so it
 *     ENTERS rather than IS.
 *
 *   • the property is NOT a declared lifecycle (`lifecycle: "undeclared"`) —
 *     a KIND only. No transition is ever emitted for it (the door moves only
 *     declared lifecycles), so the only event that fires is the entity update:
 *     `entity.update.completed` with `profileSlug`, the `changed.<prop>` flag
 *     (ENTER, not IS) and the new value. Compiling it onto a transition would
 *     be a rule that installs live and never fires. A ROLE with no declared
 *     lifecycle has no such fallback (a facet write emits no entity update) —
 *     the caller refuses it at authoring (`activatorRuleDecl`).
 *
 * When a lifecycle is later declared on the profile, the decl changes, its
 * hash moves, and the activator convergence recompiles the rule onto the
 * transition through the governed rule door (`playbook-activators.ts`).
 */
export type PlaybookActivatorTrigger =
  | {
      on: "created";
      /** `"role"`: the subject is a ROLE — fires when it is ATTACHED. */
      profileKind?: "kind" | "role";
    }
  | {
      /** `count` follows the SAME event as `enters_status` (the one that can
       *  change the count); its threshold rides on the node's worker spec. */
      on: "enters_status" | "count";
      statusProperty: string;
      status: string;
      lifecycle: "declared" | "undeclared";
    }
  | {
      /** A cron rule, read in `timezone` (absent = UTC). The cron must be one
       *  the grammar can spell — {@link isSentenceCron}; the worker spec
       *  carries the set. */
      on: "schedule";
      cron: string;
      timezone?: string;
    }
  | {
      /**
       * A LINK: a run of `afterPlaybookId` ended — the session close event
       * (`focus_session.closed.completed`), filtered on its data: the
       * session's `playbookId`, its owner (`userId`: the rule owner's own
       * runs only), not a session merely `attached` to the playbook, and for
       * an `outcome` its `closedAs` (`done` / `not_done`). The new run works
       * on the ended session's subject (`run-subject.ts`).
       */
      on: "run_ended";
      afterPlaybookId: string;
      ownerUserId: string;
      outcome?: "done" | "not_done";
    };

/**
 * Can the rule grammar spell this cron (hourly / daily / weekdays / weekly /
 * monthly at a time)? A schedule activator whose cron it cannot spell would
 * compile to a DIFFERENT schedule than the one declared — refused instead.
 */
export function isSentenceCron(cron: string): boolean {
  const normalized = cron.trim().split(/\s+/).join(" ");
  if (normalized.split(" ").length !== 5) return false;
  return (
    buildCronExpression({ triggerType: "cron", ...parseCron(normalized) }) ===
    normalized
  );
}

export function playbookActivatorSentence(
  input: {
    playbookId: string;
    profileSlug: string;
    /**
     * `run` starts the run; `propose` files one proposal per (rule, subject);
     * `appointment` opens a session that waits for the person.
     */
    mode: WorkerActivatorMode;
    /** The agent each run is handed to (run mode). Omitted when absent. */
    handToAgentId?: string;
    /**
     * An ENABLED worker's node spec (work model L4) + its filing. Each is
     * OMITTED when absent, so an activator compiled before workers existed
     * stays byte-identical (its seed hash does not move).
     */
    worker?: PlaybookRunNodeDef["data"]["worker"];
    projectId?: string;
    trackId?: string;
    /**
     * A SESSION enablement: the session its runs are children of
     * (`spawned_from`). Omitted when absent, like the filing.
     */
    parentSessionId?: string;
    /**
     * The params this start fixes, written into the node's config like any
     * other param (they land in `paramsMapping`). Omitted when absent, so an
     * activator without params stays byte-identical.
     */
    params?: Record<string, string>;
  } & PlaybookActivatorTrigger
): RuleSentenceValue {
  const trigger =
    input.on === "schedule"
      ? { actionVerb: undefined, conditions: [] as ConditionRow[] }
      : activatorTriggerShape(input);
  return {
    trigger:
      input.on === "schedule"
        ? {
            triggerType: "cron",
            ...parseCron(input.cron.trim().split(/\s+/).join(" ")),
            cronTimezone: input.timezone ?? "UTC",
          }
        : input.on === "run_ended"
          ? {
              // A session's event: no kind filter (the subject rides on it).
              triggerType: "event",
              subjectCategory: "focus_session",
              actionVerb: trigger.actionVerb,
            }
          : {
              triggerType: "event",
              subjectCategory: "entity",
              profileSlug: input.profileSlug,
              actionVerb: trigger.actionVerb,
              // Only a role says so: a kind's sentence stays byte-identical to the
              // one every activator compiled before roles could be subjects (so its
              // seed hash does not move and no installed rule is rewritten).
              ...(input.on === "created" && input.profileKind === "role"
                ? { profileKind: "role" as const }
                : {}),
            },
    conditions: trigger.conditions,
    actions: [
      {
        type: null,
        config: {
          [CAPABILITY_NODE_TYPE_KEY]: "playbook_run",
          [PLAYBOOK_ID_KEY]: input.playbookId,
          // `run` is the node default and is OMITTED, so a run-mode activator
          // compiles to the byte-identical node any other run rule has.
          ...(input.mode !== "run"
            ? { [PLAYBOOK_RUN_MODE_KEY]: input.mode }
            : {}),
          ...(input.handToAgentId
            ? { [PLAYBOOK_HAND_TO_KEY]: input.handToAgentId }
            : {}),
          ...(input.projectId
            ? { [PLAYBOOK_PROJECT_KEY]: input.projectId }
            : {}),
          ...(input.trackId ? { [PLAYBOOK_TRACK_KEY]: input.trackId } : {}),
          ...(input.parentSessionId
            ? { [PLAYBOOK_PARENT_SESSION_KEY]: input.parentSessionId }
            : {}),
          ...(input.worker ? { [PLAYBOOK_WORKER_KEY]: input.worker } : {}),
          ...(input.params && Object.keys(input.params).length > 0
            ? input.params
            : {}),
          [CAPABILITY_ACTION_KEY]: `playbook:${input.playbookId}`,
        },
      },
    ],
  };
}

function activatorTriggerShape(
  t: Exclude<PlaybookActivatorTrigger, { on: "schedule" }>
): {
  actionVerb: ActionVerb;
  conditions: ConditionRow[];
} {
  if (t.on === "created") return { actionVerb: "created", conditions: [] };
  if (t.on === "run_ended") {
    return {
      actionVerb: "closed",
      conditions: [
        {
          id: "link-playbook",
          key: "playbookId",
          operator: "is",
          value: t.afterPlaybookId,
        },
        {
          id: "link-owner",
          key: "userId",
          operator: "is",
          value: t.ownerUserId,
        },
        {
          id: "link-attached",
          key: "attached",
          operator: "is_false",
          value: "",
        },
        ...(t.outcome
          ? [
              {
                id: "link-outcome",
                key: "closedAs",
                operator: "is" as const,
                value: t.outcome,
              },
            ]
          : []),
      ],
    };
  }
  if (t.lifecycle === "declared") {
    return {
      actionVerb: "transitioned",
      conditions: [
        { id: "activator-status", key: "to", operator: "is", value: t.status },
      ],
    };
  }
  return {
    actionVerb: "updated",
    conditions: [
      {
        id: "activator-changed",
        key: `changed.${t.statusProperty}`,
        operator: "is_true",
        value: "",
      },
      {
        id: "activator-status",
        key: t.statusProperty,
        operator: "is",
        value: t.status,
      },
    ],
  };
}

// ── THEN constructors: a vocabulary action → an executor-true SentenceAction ─
//
// MOVED HERE from `@synap-core/automation-intent`'s `sentence-io.ts`
// (2026-10-06) so a SERVER door can build a sentence from the pod's own action
// options — the text→rule parse door (`skills.parseRule`) does exactly that
// before validating with `compileRuleSentence`. They spell the module-private
// bookkeeping keys above, which is why they live beside them: a constructor in
// another package would have to re-spell `__nodeType` & co., and the rule door
// strips by EXACT membership of `BOOKKEEPING_KEYS`. `sentence-io.ts` re-exports
// these, so every app importer is unchanged.

/** Build an executor-true OUTPUT `SentenceAction` from a chosen vocabulary action. */
export function makeSentenceAction(
  outputType: string,
  actionKey: string,
  params: Record<string, unknown> = {}
): SentenceAction {
  return {
    // The THEN is keyed on outputType (executor-true), not the `ActionType`
    // lineage, so `type` is intentionally null.
    type: null,
    config: {
      [OUTPUT_TYPE_KEY]: outputType,
      [CAPABILITY_ACTION_KEY]: actionKey,
      ...params,
    },
  };
}

/**
 * Build a capability-verb `SentenceAction` — compiles to a `type:"capability"`
 * flow node. `actionKey` is `verb:<verbId>`, matching the pod's
 * `ActionOption.key`, so selection and round-trip stay stable.
 */
export function makeCapabilityAction(
  capabilityId: string,
  verbId: string,
  params: Record<string, unknown> = {}
): SentenceAction {
  return {
    type: null,
    config: {
      [CAPABILITY_NODE_TYPE_KEY]: "capability",
      [CAPABILITY_ID_KEY]: capabilityId,
      [CAPABILITY_VERB_ID_KEY]: verbId,
      [CAPABILITY_ACTION_KEY]: `verb:${verbId}`,
      ...params,
    },
  };
}

/**
 * Build a playbook-run `SentenceAction` — a THEN that spawns a session running
 * `playbookId`, optionally driven by `agentType` and stating a `goal`. Compiles
 * to a `type:"playbook_run"` node; `actionKey` is `playbook:<id>`.
 */
export function makePlaybookRunAction(
  playbookId: string,
  params: Record<string, unknown> = {},
  agentType?: string,
  goal?: string
): SentenceAction {
  return {
    type: null,
    config: {
      [CAPABILITY_NODE_TYPE_KEY]: "playbook_run",
      [PLAYBOOK_ID_KEY]: playbookId,
      ...(agentType ? { [PLAYBOOK_AGENT_TYPE_KEY]: agentType } : {}),
      ...(goal ? { [PLAYBOOK_GOAL_KEY]: goal } : {}),
      [CAPABILITY_ACTION_KEY]: `playbook:${playbookId}`,
      ...params,
    },
  };
}

/** The least of the pod's `ActionOption` a THEN can be built from. */
export interface SentenceActionOption {
  key: string;
  nodeType: "output" | "capability" | "playbook_run";
  outputType?: string;
  capabilityId?: string;
  verbId?: string;
  playbookId?: string;
}

/**
 * The sentence action a vocabulary option compiles to, or `null` when the
 * option is half-declared (a capability with no verb, a playbook_run with no
 * playbook, an output with no outputType) — a null is a refusal to invent the
 * missing half, never an empty action.
 */
export function actionOptionToSentenceAction(
  option: SentenceActionOption
): SentenceAction | null {
  if (option.nodeType === "capability") {
    return option.capabilityId && option.verbId
      ? makeCapabilityAction(option.capabilityId, option.verbId)
      : null;
  }
  if (option.nodeType === "playbook_run") {
    return option.playbookId ? makePlaybookRunAction(option.playbookId) : null;
  }
  return option.outputType
    ? makeSentenceAction(option.outputType, option.key)
    : null;
}

/** The action's config with every `__`-prefixed bookkeeping key removed. */
function persistedConfig(
  config: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(config ?? {})) {
    if (!BOOKKEEPING_KEYS.includes(k)) out[k] = v;
  }
  return out;
}

/**
 * Is this action CONFIGURED — will it emit a node the executor dispatches?
 *
 * NOT simply `type !== null`: a `type: null` action carrying an executor-true
 * target in `config` is fully configured, and treating it as empty is exactly
 * how a browser-authored THEN silently vanished. Exported because the rule
 * compiler must ask the same question the flow builder answers, from one place.
 */
const nonEmptyStr = (v: unknown): boolean =>
  typeof v === "string" && v.length > 0;

export function isActionConfigured(action: SentenceAction): boolean {
  if (action.type !== null) return true;
  const cfg = action.config ?? {};
  if (cfg[CAPABILITY_NODE_TYPE_KEY] === "capability") return true;
  // A playbook_run THEN is configured once it names a playbook — by id OR by
  // name, the same one-of `validate-flow.ts` requires. Without this branch a
  // playbook THEN counts as an empty action and `toFlowDefinition` drops it,
  // which is exactly how the capability THEN silently vanished before.
  if (cfg[CAPABILITY_NODE_TYPE_KEY] === "playbook_run") {
    return (
      nonEmptyStr(cfg[PLAYBOOK_ID_KEY]) || nonEmptyStr(cfg[PLAYBOOK_NAME_KEY])
    );
  }
  const out = cfg[OUTPUT_TYPE_KEY];
  return typeof out === "string" && out.length > 0;
}

function actionToFlowNode(
  action: SentenceAction,
  nodeId: string,
  y: number
): RuleFlowNode {
  // run_command → a `command` node (commandId drives execution; the sentence's
  // free-text `input` becomes the command's promptOverride; inputMapping is empty
  // — resolveInputMapping tolerates {}).
  if (action.type === "run_command") {
    const config = action.config;
    return {
      id: nodeId,
      type: "command",
      position: { x: 0, y },
      data: {
        commandId: config.commandId,
        commandTitle: config.commandTitle ?? "",
        inputMapping: {},
        promptOverride: config.input,
      },
    };
  }
  const cfg = action.config ?? {};

  // `type: null` + `__nodeType: "playbook_run"` → a `playbook_run` node: spawn a
  // session running playbook P, optionally with a named agent. The data keys are
  // the executor's own (`automation-executor.ts` `case "playbook_run"` rebuilds
  // the call field-by-field from `playbookId` / `playbookName` / `paramsMapping`
  // / `agentType`), so writing any other key here would typecheck and match
  // nothing at run time — the `params` vs `inputMapping` mistake one lane over.
  // Optional keys are OMITTED, not written as `undefined`, so a node without an
  // agent selector round-trips to a node without one.
  if (
    action.type === null &&
    cfg[CAPABILITY_NODE_TYPE_KEY] === "playbook_run"
  ) {
    // `label` is DERIVED, not bookkeeping: `PlaybookRunNodeDef.data` declares it
    // required, and the node's own name is the playbook's when the sentence
    // carries one. The reverse converter deliberately IGNORES it (a derived
    // field must not become a second source of truth), which means a round trip
    // NORMALIZES the label — see the round-trip tests, which assert exactly that
    // rather than pretending the label survives untouched.
    const data: Record<string, unknown> = {
      label: playbookRunNodeLabel(
        nonEmptyStr(cfg[PLAYBOOK_NAME_KEY])
          ? (cfg[PLAYBOOK_NAME_KEY] as string)
          : undefined
      ),
    };
    if (nonEmptyStr(cfg[PLAYBOOK_ID_KEY]))
      data.playbookId = cfg[PLAYBOOK_ID_KEY];
    if (nonEmptyStr(cfg[PLAYBOOK_NAME_KEY]))
      data.playbookName = cfg[PLAYBOOK_NAME_KEY];
    if (nonEmptyStr(cfg[PLAYBOOK_AGENT_TYPE_KEY]))
      data.agentType = cfg[PLAYBOOK_AGENT_TYPE_KEY];
    if (nonEmptyStr(cfg[PLAYBOOK_GOAL_KEY]))
      data.goalOverride = cfg[PLAYBOOK_GOAL_KEY];
    if (nonEmptyStr(cfg[PLAYBOOK_PROJECT_KEY]))
      data.projectId = cfg[PLAYBOOK_PROJECT_KEY];
    if (nonEmptyStr(cfg[PLAYBOOK_TRACK_KEY]))
      data.trackId = cfg[PLAYBOOK_TRACK_KEY];
    if (nonEmptyStr(cfg[PLAYBOOK_PARENT_SESSION_KEY]))
      data.parentSessionId = cfg[PLAYBOOK_PARENT_SESSION_KEY];
    if (nonEmptyStr(cfg[PLAYBOOK_HAND_TO_KEY]))
      data.handToAgentId = cfg[PLAYBOOK_HAND_TO_KEY];
    const worker = cfg[PLAYBOOK_WORKER_KEY];
    if (worker && typeof worker === "object" && !Array.isArray(worker))
      data.worker = worker;
    // Through the ONE normalizer: an unknown value is `run`, and `run` is
    // omitted, so only a real non-default mode reaches the node.
    const mode = readPlaybookRunMode(cfg[PLAYBOOK_RUN_MODE_KEY]);
    if (mode !== "run") data.mode = mode;
    data.paramsMapping = persistedConfig(cfg);
    return {
      id: nodeId,
      type: "playbook_run",
      position: { x: 0, y },
      data,
    };
  }

  // `type: null` + `__nodeType: "capability"` → a `capability` node. The exact
  // inverse of `flowNodeToSentenceAction`'s capability branch below; the two
  // must stay byte-for-byte mirrors or a capability THEN cannot round-trip.
  if (action.type === null && cfg[CAPABILITY_NODE_TYPE_KEY] === "capability") {
    // `capabilityId` is optional on the node (`CapabilityNodeDef`): the verb
    // alone resolves. Omitted when the sentence carries none, so a stored
    // step without one reads back and writes back to the same node.
    const capabilityId = cfg[CAPABILITY_ID_KEY];
    return {
      id: nodeId,
      type: "capability",
      position: { x: 0, y },
      data: {
        ...(nonEmptyStr(capabilityId) ? { capabilityId } : {}),
        verbId: cfg[CAPABILITY_VERB_ID_KEY] ?? "",
        // `inputMapping` — the key the EXECUTOR reads (`automation-executor.ts`
        // `case "capability"` → `executeCapabilityNode`) and the key the reverse
        // reader below spreads back. Writing `params` here typechecked, matched
        // nothing at run time, and lost every verb argument silently.
        inputMapping: persistedConfig(cfg),
      },
    };
  }

  // Otherwise an `output` node keyed on its executor-true outputType — taken
  // from the friendly `ActionType` alias when there is one, and from the
  // explicit `__outputType` when the surface chose a raw executor output that
  // has no alias.
  const outputType = action.type
    ? ACTION_TO_OUTPUT_TYPE[action.type]
    : typeof cfg[OUTPUT_TYPE_KEY] === "string"
      ? (cfg[OUTPUT_TYPE_KEY] as string)
      : undefined;
  return {
    id: nodeId,
    type: "output",
    position: { x: 0, y },
    data: {
      label: outputType ?? "",
      outputType,
      // Bookkeeping keys are in-memory only — never persist a `__` key into a
      // stored flow, or the executor sees them as verb params.
      config: persistedConfig(cfg),
    },
  };
}

/**
 * THE writer of a sentence's THEN: the ONE function that turns sentence
 * actions into stored steps (the rule door, the browser and phone editors and
 * the pod admin editor all call it; a second writer is how fields went missing
 * before).
 *
 * Without `base` it writes a new line of steps: trigger, then one step per
 * configured action, ids `action-1`, `action-2`...
 *
 * With `base` (the automation's stored steps) the sentence is a VIEW of those
 * steps, never a second copy (option A, plan f051d7d0):
 *   - a step the action was read from and did not change is written back BYTE
 *     FOR BYTE (same object, same key order, same position and label);
 *   - a changed step keeps its id and position; when it still points at the
 *     same target (output type, verb, playbook) it also keeps every field the
 *     sentence does not own (its label, a verb's display fields...);
 *   - a step the sentence cannot show (`beyond`) is written back untouched;
 *   - when the stored steps are one line the sentence can show whole
 *     ({@link sentenceFit}), actions may be added, removed and reordered;
 *     otherwise only steps in place can change, and adding, removing or
 *     reordering throws {@link SentenceFitError}: that edit belongs to the
 *     steps editor, never to a silent rewrite.
 */
export function toFlowDefinition(
  actions: SentenceAction[],
  base?: RuleFlowDefinition | null
): RuleFlowDefinition {
  if (base && Array.isArray(base.nodes)) {
    if (base.nodes.length > 0) return applySentenceToSteps(actions, base);
    // Stored with no steps at all (not even a trigger step) and nothing
    // added: saving changes nothing, it never invents a trigger step.
    if (!actions.some((a) => a.beyond || isActionConfigured(a))) return base;
  }
  const placeholder = actions.find((a) => a.beyond);
  if (placeholder) {
    throw new SentenceFitError(
      `Step "${placeholder.nodeId ?? "?"}" (${placeholder.beyond?.nodeType}) is not a sentence step; pass the stored steps as \`base\` so it is kept as stored.`
    );
  }
  return newLineOfSteps(actions);
}

function newLineOfSteps(actions: SentenceAction[]): RuleFlowDefinition {
  const nodes: RuleFlowNode[] = [
    { id: "trigger", type: "trigger", position: { x: 0, y: 0 }, data: {} },
  ];
  const edges: RuleFlowEdge[] = [];

  // `isActionConfigured`, NOT `type !== null`: an action carrying an
  // executor-true target in `config` is configured even with a null type, and
  // dropping it here is what made a browser-authored THEN compile to nothing.
  const configuredActions = actions.filter(isActionConfigured);
  // A step read from stored steps keeps its id (`nodeId`), so an editor that
  // saves without passing the stored steps still keeps run history and data
  // contracts pointed at the same step. A new step takes `action-<n>`.
  const used = new Set<string>(["trigger"]);
  const ids = configuredActions.map((action) => {
    if (!action.nodeId || used.has(action.nodeId)) return null;
    used.add(action.nodeId);
    return action.nodeId;
  });
  let next = 1;
  const fresh = (): string => {
    while (used.has(`action-${next}`)) next += 1;
    used.add(`action-${next}`);
    return `action-${next}`;
  };
  let previous = "trigger";
  configuredActions.forEach((action, idx) => {
    const nodeId = ids[idx] ?? fresh();
    nodes.push(actionToFlowNode(action, nodeId, 150 + idx * 150));
    edges.push({ id: `e${idx + 1}`, source: previous, target: nodeId });
    previous = nodeId;
  });

  return { nodes, edges };
}

// ── Backend → sentence (reverse converters / fromFlowDefinition) ──────────────

export function parseCron(cron: string): {
  cronFrequency?: CronFrequency;
  cronTime?: string;
  cronDays?: number[];
  cronDayOfMonth?: number;
} {
  const parts = cron.split(" ");
  const m = parts[0] ?? "0";
  const h = parts[1] ?? "9";
  const dom = parts[2] ?? "*";
  const dow = parts[4] ?? "*";
  if (h === "*") return { cronFrequency: "hourly" };
  const time = `${h.padStart(2, "0")}:${m.padStart(2, "0")}`;
  if (dom !== "*")
    return {
      cronFrequency: "monthly",
      cronTime: time,
      cronDayOfMonth: parseInt(dom, 10),
    };
  if (dow === "1-5") return { cronFrequency: "weekdays", cronTime: time };
  if (dow !== "*")
    return {
      cronFrequency: "weekly",
      cronTime: time,
      cronDays: dow.split(",").map(Number),
    };
  return { cronFrequency: "daily", cronTime: time };
}

export function triggerToSentence(
  triggerType: string,
  triggerConfig: Record<string, unknown>
): SentenceTrigger {
  if (triggerType === "cron") {
    // `expression` is authoritative (see `toBackendTrigger`); `cron` is the
    // pre-fix key still carried by rows stored before this fix — read both so
    // neither shape is orphaned.
    const cron =
      (triggerConfig.expression as string | undefined) ??
      (triggerConfig.cron as string | undefined) ??
      "0 9 * * *";
    const timezone = (triggerConfig.timezone as string) ?? "UTC";
    return { triggerType: "cron", ...parseCron(cron), cronTimezone: timezone };
  }
  // webhook/manual don't map to SentenceTrigger — treat as a bare event trigger
  if (triggerType === "event") {
    const pattern = (triggerConfig.eventPattern as string) ?? "";
    const storedRoleFilters = triggerConfig.filters as
      Record<string, unknown> | undefined;
    // A role's `created` (see `buildEventPattern`): read back as the ENTITY
    // sentence it was written as, never as an `entity_facet` subject the
    // grammar does not offer — or the WHEN row would load blank.
    if (pattern === ROLE_ATTACH_EVENT_PATTERN) {
      const role = storedRoleFilters?.profileSlug;
      return {
        triggerType: "event",
        subjectCategory: "entity",
        actionVerb: "created",
        profileKind: "role",
        ...(typeof role === "string" ? { profileSlug: role } : {}),
      };
    }
    // Read from BOTH homes: an entity trigger now stores the kind in `filters`
    // (where the generic matcher reads it), `capture` still at the top level,
    // and rows written before this fix carry the top-level key whatever their
    // subject. Reading only one would blank the WHEN row for the other.
    const storedFilters = triggerConfig.filters as
      Record<string, unknown> | undefined;
    const [subjectCategory, action] = pattern.split(".");
    const kindKey = entityKindFilterKey(
      action ? EVENT_ACTION_TO_VERB[action] : undefined
    );
    const profileSlug =
      (triggerConfig.profileSlug as string | undefined) ??
      (typeof storedFilters?.[kindKey] === "string"
        ? (storedFilters[kindKey] as string)
        : undefined);
    return {
      triggerType: "event",
      subjectCategory: subjectCategory as TriggerSubjectCategory | undefined,
      // Back through the mood bridge: the stored pattern is imperative, the
      // sentence is past. Without this the editor loads `entity.create.completed`
      // as the verb "create", which is not an `ActionVerb`, so the WHEN row
      // renders empty and re-saving would drop it.
      // `*` is the WILDCARD the author picked ("any activity on this
      // subject"), not a verb. Casting it into `actionVerb` — which is what
      // this did — put the string "*" into a union that has no such member, so
      // the WHEN row rendered blank and the next save re-ran
      // `buildEventPattern` with a truthy verb, narrowing `notification.*` to
      // `notification.created.completed`. An absent verb round-trips back to
      // `X.*`, which is the pattern that was stored.
      actionVerb:
        action && action !== "*"
          ? (EVENT_ACTION_TO_VERB[action] ?? (action as ActionVerb))
          : undefined,
      profileSlug,
    };
  }
  return { triggerType: "event" };
}

// Capability-THEN bookkeeping keys. A `type:"capability"` flow node (executor:
// automation-executor.ts `case "capability"` → the shared, governed
// `executeCapability` door) has no dedicated `ActionType` — there is no
// `notify`/`create_entity`/… slot for "call this verb on this capability" — so
// the sentence action for it carries `type: null` and encodes the capability +
// verb in `config` under these `__`-prefixed keys. Mirrors
// `browser/.../rule-sentence/sentence-io.ts`'s `makeCapabilityAction` byte-for-
// byte so the two representations can never diverge.
// (The key constants themselves are declared with the FORWARD converters above,
// so one declaration serves both directions of the grammar.)

function flowNodeToSentenceAction(actionNode: RuleFlowNode): SentenceAction {
  const data = actionNode.data;

  // `output` node → reverse the friendly-alias map from its executor-true
  // outputType.
  //
  // When the outputType has NO friendly `ActionType` alias — six of the
  // executor's eleven outputs (`facet_attach`, `relation_create`, `set_state`,
  // `session_update`, …) — the action is `type: null` and MUST carry the
  // outputType back in `config.__outputType`. Without that the reverse is not
  // the inverse of the forward: the reconstructed action fails
  // `isActionConfigured`, so re-saving an edited rule DROPS the THEN node
  // entirely and the automation silently loses its behaviour. This is the same
  // class as the `data.params` / `data.inputMapping` mismatch below — the two
  // halves of one grammar disagreeing — and the round-trip test is the only
  // thing that catches either.
  if (actionNode.type === "output") {
    const outputType = data.outputType as string | undefined;
    const aliased = outputType
      ? (OUTPUT_TYPE_TO_ACTION[outputType] ?? null)
      : null;
    const config = ((data.config as Record<string, unknown>) ?? {}) as Record<
      string,
      unknown
    >;
    if (aliased === null && outputType) {
      return {
        type: null,
        config: {
          [OUTPUT_TYPE_KEY]: outputType,
          [CAPABILITY_ACTION_KEY]: outputType,
          ...config,
        },
      };
    }
    return { type: aliased, config };
  }
  // `command` node → run_command; surface commandId + promptOverride back as the
  // sentence's `input`, mirroring toFlowDefinition.
  //
  // ⚠️ KNOWN GAP (2026-09-03): a flow ALREADY STORED in a pod may carry the
  // LEGACY `prompt`/`input` field names (see `normalizeCommandNodeData` in
  // `@synap/database`). `data.promptOverride` is `undefined` for those, so the
  // sentence editor shows an empty prompt and saving writes that emptiness
  // back. The fix is to route through `normalizeCommandNodeData`, but that is a
  // VALUE import from `@synap/database`, and this module is deliberately
  // frontend-safe (see the barrel's "NOT re-exported — they pull in
  // postgres/drizzle" note). Fixing it means giving the normalizer a pure home
  // both server and frontend can import — a package-placement decision, not a
  // local `?? data.prompt`, which would just fork the contract a third time.
  if (actionNode.type === "command") {
    return {
      type: "run_command",
      config: { commandId: data.commandId, input: data.promptOverride },
    };
  }
  // `capability` node → a verb call; see the bookkeeping-key comment above.
  // `toFlowDefinition` does not emit this node type (a capability THEN is
  // authored via the browser's own `sentenceToWriteInput`, not this module's
  // writer) — this is a READ-side addition only, so an existing capability rule
  // round-trips instead of being silently dropped.
  if (actionNode.type === "capability") {
    const cdata = data as {
      capabilityId?: string;
      verbId?: string;
      inputMapping?: Record<string, unknown>;
    };
    return {
      type: null,
      config: {
        [CAPABILITY_NODE_TYPE_KEY]: "capability",
        [CAPABILITY_ID_KEY]: cdata.capabilityId ?? "",
        [CAPABILITY_VERB_ID_KEY]: cdata.verbId ?? "",
        [CAPABILITY_ACTION_KEY]: `verb:${cdata.verbId ?? ""}`,
        ...(cdata.inputMapping ?? {}),
      },
    };
  }
  // `playbook_run` node → a spawn-a-session THEN; the exact inverse of the
  // forward branch above. Optional fields are omitted when absent so
  // node → action → node is an identity (round-trip test in sentence.test.ts).
  if (actionNode.type === "playbook_run") {
    const pdata = data as {
      playbookId?: string;
      playbookName?: string;
      agentType?: string;
      goalOverride?: string;
      projectId?: string;
      trackId?: string;
      parentSessionId?: string;
      handToAgentId?: string;
      mode?: unknown;
      worker?: unknown;
      paramsMapping?: Record<string, unknown>;
    };
    const config: Record<string, unknown> = {
      [CAPABILITY_NODE_TYPE_KEY]: "playbook_run",
    };
    const nodeMode = readPlaybookRunMode(pdata.mode);
    if (nodeMode !== "run") config[PLAYBOOK_RUN_MODE_KEY] = nodeMode;
    if (nonEmptyStr(pdata.playbookId))
      config[PLAYBOOK_ID_KEY] = pdata.playbookId;
    if (nonEmptyStr(pdata.playbookName))
      config[PLAYBOOK_NAME_KEY] = pdata.playbookName;
    if (nonEmptyStr(pdata.agentType))
      config[PLAYBOOK_AGENT_TYPE_KEY] = pdata.agentType;
    if (nonEmptyStr(pdata.goalOverride))
      config[PLAYBOOK_GOAL_KEY] = pdata.goalOverride;
    if (nonEmptyStr(pdata.projectId))
      config[PLAYBOOK_PROJECT_KEY] = pdata.projectId;
    if (nonEmptyStr(pdata.trackId)) config[PLAYBOOK_TRACK_KEY] = pdata.trackId;
    if (nonEmptyStr(pdata.parentSessionId))
      config[PLAYBOOK_PARENT_SESSION_KEY] = pdata.parentSessionId;
    if (nonEmptyStr(pdata.handToAgentId))
      config[PLAYBOOK_HAND_TO_KEY] = pdata.handToAgentId;
    if (
      pdata.worker &&
      typeof pdata.worker === "object" &&
      !Array.isArray(pdata.worker)
    )
      config[PLAYBOOK_WORKER_KEY] = pdata.worker;
    config[CAPABILITY_ACTION_KEY] =
      `playbook:${pdata.playbookId ?? pdata.playbookName ?? ""}`;
    return {
      type: null,
      config: { ...config, ...(pdata.paramsMapping ?? {}) },
    };
  }
  // Legacy `type:"action"` nodes (stored before the executor-true fix) still
  // round-trip via their old `stepType`.
  return {
    type: (data.stepType ?? null) as ActionType | null,
    config: (data.config as Record<string, unknown>) ?? {},
  };
}

// ── Fit: which stored steps a sentence can show ─────────────────────────────
//
// Option A (plan f051d7d0): the sentence is a VIEW of the stored steps, never a
// second copy. `sentenceFit` says which steps the view can show; the reader
// marks the others (`beyond`) instead of flattening them, and the writer
// (`toFlowDefinition(actions, base)`) writes them back untouched. Conservative
// by design: when in doubt a step is beyond, never claimed.

/** The step types a sentence's THEN can show, one action per step. */
export const SENTENCE_STEP_TYPES = [
  "output",
  "capability",
  "playbook_run",
  "command",
] as const;

/** The trigger types a sentence's WHEN can show. */
export const SENTENCE_TRIGGER_TYPES = ["event", "cron"] as const;

/** One stored step, as the sentence sees it. */
export interface SentenceFitStep {
  nodeId: string;
  nodeType: string;
  /** True when the sentence shows this step as one of its THEN actions. */
  inSentence: boolean;
  /** Why not, when `inSentence` is false. */
  reason?: SentenceBeyondReason;
}

/** Whether a stored automation reads whole as a sentence, and which steps do not. */
export interface SentenceFit {
  /** The WHEN, the steps and their line all fit: the sentence shows it whole. */
  fits: boolean;
  /** True when the stored steps are ONE line the sentence shows whole. */
  stepsFit: boolean;
  /** `null` when no trigger type was given (only the steps were judged). */
  trigger: { fits: boolean; reason?: "trigger_type" } | null;
  /** True when the steps start at a `trigger` step. */
  hasTriggerStep: boolean;
  /** Every step but the trigger, in line order (then the rest as stored). */
  steps: SentenceFitStep[];
  /** The steps the sentence cannot show; empty when `stepsFit`. */
  beyond: SentenceFitStep[];
}

/** An edit the sentence cannot make without losing or inventing a step. */
export class SentenceFitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SentenceFitError";
  }
}

const SENTENCE_STEP_TYPE_SET: ReadonlySet<string> = new Set(
  SENTENCE_STEP_TYPES
);

/**
 * The node fields the sentence OWNS, per step type: what the reader reads and
 * the writer writes. Every other field (a label, a verb's display name, error
 * handling) is not shown by the sentence; the writer keeps it on a step that
 * still points at the same target.
 */
const OWNED_STEP_FIELDS: Record<string, readonly string[]> = {
  output: ["outputType", "config"],
  capability: ["capabilityId", "verbId", "inputMapping"],
  playbook_run: [
    "playbookId",
    "playbookName",
    "agentType",
    "goalOverride",
    "projectId",
    "trackId",
    "parentSessionId",
    "handToAgentId",
    "worker",
    "mode",
    "paramsMapping",
  ],
  command: ["commandId", "commandTitle", "inputMapping", "promptOverride"],
};

/** Order-insensitive JSON form: equal values give equal strings. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const rec = value as Record<string, unknown>;
    return `{${Object.keys(rec)
      .filter((k) => rec[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson(rec[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

/** Fields that change how a step RUNS, kept even when it is pointed elsewhere. */
const RUN_STEP_FIELDS: ReadonlySet<string> = new Set(["errorHandling"]);

const MAPPING_FIELDS: ReadonlySet<string> = new Set([
  "config",
  "inputMapping",
  "paramsMapping",
]);

function ownedFields(node: RuleFlowNode): Record<string, unknown> {
  const data = (node.data ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of OWNED_STEP_FIELDS[node.type] ?? []) {
    const value = data[key];
    if (value === undefined) continue;
    // `capabilityId` is optional and the reader spells "none" as "": the
    // two mean the same node. So do an absent and an empty mapping.
    if (node.type === "capability" && key === "capabilityId" && value === "")
      continue;
    if (
      MAPPING_FIELDS.has(key) &&
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).length === 0
    )
      continue;
    out[key] = value;
  }
  return out;
}

/**
 * Does the sentence read this step's data whole? The step is read into an
 * action and written back; it fits only when every field the sentence owns
 * comes back equal. A field the reader drops (a command's title, a legacy
 * prompt key) or normalizes makes the step `unread_data`: shown as an
 * advanced step, kept as stored.
 */
function stepDataRoundTrips(node: RuleFlowNode): boolean {
  if (node.type === "capability") {
    const verbId = (node.data as Record<string, unknown>)?.verbId;
    // A step naming a NEED (no verb) is not a verb the sentence can show.
    if (!nonEmptyStr(verbId)) return false;
  }
  if (node.type === "output") {
    const outputType = (node.data as Record<string, unknown>)?.outputType;
    if (!nonEmptyStr(outputType)) return false;
  }
  if (node.type === "command") {
    // A retired step type whose stored shape has legacy spellings (`prompt`,
    // `input`) the reader does not read: only the canonical shape, every field
    // the sentence owns and nothing else but a label, is claimed.
    const owned = new Set(OWNED_STEP_FIELDS.command);
    for (const key of Object.keys(node.data ?? {})) {
      if (key !== "label" && !owned.has(key)) return false;
    }
    for (const key of owned) {
      if ((node.data as Record<string, unknown>)?.[key] === undefined)
        return false;
    }
  }
  const read = flowNodeToSentenceAction(node);
  // A step that reads back as an EMPTY action (a playbook step naming no
  // playbook) would be dropped by the writer: never claim it.
  if (!isActionConfigured(read)) return false;
  const back = actionToFlowNode(read, node.id, 0);
  return (
    back.type === node.type &&
    stableJson(ownedFields(back)) === stableJson(ownedFields(node))
  );
}

/**
 * Whether a stored automation reads as a sentence, and which steps do not.
 *
 * A step is IN the sentence when all of these hold, else it is `beyond` with
 * the first reason that applies:
 *   - its type is a THEN the sentence has words for (`SENTENCE_STEP_TYPES`),
 *     else `step_type` (a guard, a condition, a query, a delay, a loop...);
 *   - exactly one step leads to it, with a plain exit (no yes/no or case
 *     handle) and that step leads nowhere else, else `join` or `branch`;
 *   - it leads to at most one step, with a plain exit, else `branch`;
 *   - every field the sentence owns reads back equal, else `unread_data`.
 * The whole automation `fits` when its WHEN is an event or a schedule (when a
 * `triggerType` is given), its steps start at one `trigger` step and every
 * step is in the sentence: then the steps are ONE line, the sentence shows it
 * whole, and an edit may add, remove or reorder its actions.
 *
 * Pure and total: a malformed flow (no nodes, dangling edges) never throws;
 * its steps are simply beyond.
 */
export function sentenceFit(
  flow: RuleFlowDefinition | null | undefined,
  triggerType?: string | null
): SentenceFit {
  const nodes = Array.isArray(flow?.nodes) ? flow!.nodes : [];
  const edges = Array.isArray(flow?.edges) ? flow!.edges : [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const incoming = new Map<string, RuleFlowEdge[]>();
  const outgoing = new Map<string, RuleFlowEdge[]>();
  for (const edge of edges) {
    if (!byId.has(edge.source) || !byId.has(edge.target)) continue;
    outgoing.set(edge.source, [...(outgoing.get(edge.source) ?? []), edge]);
    incoming.set(edge.target, [...(incoming.get(edge.target) ?? []), edge]);
  }
  const plainExit = (edge: RuleFlowEdge): boolean =>
    edge.sourceHandle === undefined ||
    edge.sourceHandle === null ||
    edge.sourceHandle === "";

  const triggers = nodes.filter((n) => n.type === "trigger");
  const triggerStep =
    triggers.length === 1 && !incoming.get(triggers[0]!.id)?.length
      ? triggers[0]!
      : null;

  // Line order: walk from the trigger along single plain exits, then every
  // step not on that walk in stored order.
  const order: RuleFlowNode[] = [];
  const seen = new Set<string>();
  if (triggerStep) {
    seen.add(triggerStep.id);
    let current = triggerStep;
    for (;;) {
      const outs = outgoing.get(current.id) ?? [];
      if (outs.length !== 1) break;
      const next = byId.get(outs[0]!.target);
      if (!next || seen.has(next.id)) break;
      seen.add(next.id);
      order.push(next);
      current = next;
    }
  }
  for (const node of nodes) {
    if (seen.has(node.id) || node === triggerStep) continue;
    seen.add(node.id);
    order.push(node);
  }

  const steps: SentenceFitStep[] = order.map((node) => {
    const beyond = (reason: SentenceBeyondReason): SentenceFitStep => ({
      nodeId: node.id,
      nodeType: node.type,
      inSentence: false,
      reason,
    });
    if (!SENTENCE_STEP_TYPE_SET.has(node.type)) return beyond("step_type");
    const ins = incoming.get(node.id) ?? [];
    if (ins.length !== 1) return beyond("join");
    const inEdge = ins[0]!;
    if (!plainExit(inEdge)) return beyond("branch");
    if ((outgoing.get(inEdge.source) ?? []).length !== 1)
      return beyond("branch");
    const outs = outgoing.get(node.id) ?? [];
    if (outs.length > 1 || (outs[0] && !plainExit(outs[0])))
      return beyond("branch");
    if (!stepDataRoundTrips(node)) return beyond("unread_data");
    return { nodeId: node.id, nodeType: node.type, inSentence: true };
  });
  const beyond = steps.filter((s) => !s.inSentence);

  // ONE line: from the trigger, every step in turn, nothing off the walk.
  const walked = triggerStep ? countLine(triggerStep, outgoing, byId) : -1;
  const stepsFit =
    triggerStep !== null &&
    beyond.length === 0 &&
    walked === order.length &&
    nodes.length === order.length + 1;

  const trigger =
    triggerType === undefined || triggerType === null
      ? null
      : (SENTENCE_TRIGGER_TYPES as readonly string[]).includes(triggerType)
        ? { fits: true }
        : { fits: false, reason: "trigger_type" as const };

  return {
    fits: stepsFit && (trigger === null || trigger.fits),
    stepsFit,
    trigger,
    hasTriggerStep: triggerStep !== null,
    steps,
    beyond,
  };
}

/** How many steps follow the trigger along single plain exits. */
function countLine(
  start: RuleFlowNode,
  outgoing: Map<string, RuleFlowEdge[]>,
  byId: Map<string, RuleFlowNode>
): number {
  const seen = new Set<string>([start.id]);
  let current = start;
  let count = 0;
  for (;;) {
    const outs = outgoing.get(current.id) ?? [];
    if (outs.length === 0) return count;
    if (outs.length > 1) return -1;
    const next = byId.get(outs[0]!.target);
    if (!next || seen.has(next.id)) return -1;
    seen.add(next.id);
    count += 1;
    current = next;
  }
}

/**
 * Read every step off a stored flow as sentence actions, in line order — the
 * reverse of `toFlowDefinition`. Each action carries the `nodeId` it was read
 * from. A step the sentence cannot show ({@link sentenceFit}) comes back as a
 * MARKED placeholder (`beyond`, empty `config`), never flattened into a fake
 * action and never dropped: an editor shows it as an advanced step and
 * `toFlowDefinition(actions, base)` writes it back as stored.
 * `flowToSentenceAction` (singular) is implemented in terms of this so the two
 * can never disagree.
 */
export function flowToSentenceActions(
  flow: RuleFlowDefinition
): SentenceAction[] {
  const fit = sentenceFit(flow);
  const byId = new Map((flow?.nodes ?? []).map((n) => [n.id, n]));
  return fit.steps.map((step) => {
    if (!step.inSentence) {
      return {
        type: null,
        config: {},
        nodeId: step.nodeId,
        beyond: { nodeType: step.nodeType, reason: step.reason! },
      };
    }
    return {
      ...flowNodeToSentenceAction(byId.get(step.nodeId)!),
      nodeId: step.nodeId,
    };
  });
}

/**
 * @deprecated lossy — keeps only the FIRST action of a multi-action rule. Kept
 * for existing single-action callers; new code should use
 * `flowToSentenceActions` (plural).
 */
export function flowToSentenceAction(flow: RuleFlowDefinition): SentenceAction {
  return flowToSentenceActions(flow)[0] ?? { type: null, config: {} };
}

/** The node type an action writes (see `actionToFlowNode`). */
function actionNodeType(action: SentenceAction): string {
  if (action.type === "run_command") return "command";
  const kind = action.config?.[CAPABILITY_NODE_TYPE_KEY];
  if (action.type === null && kind === "playbook_run") return "playbook_run";
  if (action.type === null && kind === "capability") return "capability";
  return "output";
}

/** What the step acts ON: its output type, verb, playbook or command. */
function actionTarget(action: SentenceAction): string {
  const cfg = action.config ?? {};
  switch (actionNodeType(action)) {
    case "command":
      return String(cfg.commandId ?? "");
    case "playbook_run":
      return String(cfg[PLAYBOOK_ID_KEY] ?? cfg[PLAYBOOK_NAME_KEY] ?? "");
    case "capability":
      return String(cfg[CAPABILITY_VERB_ID_KEY] ?? "");
    default:
      return String(
        action.type && action.type !== "run_command"
          ? ACTION_TO_OUTPUT_TYPE[action.type]
          : (cfg[OUTPUT_TYPE_KEY] ?? "")
      );
  }
}

/** The action as the sentence holds it, without the step it was read from. */
function sentenceValueOf(action: SentenceAction): string {
  return stableJson({ type: action.type, config: action.config ?? {} });
}

/**
 * Write the sentence's actions onto the stored steps `base` (see
 * `toFlowDefinition`). Throws {@link SentenceFitError} rather than lose or
 * invent a step.
 */
function applySentenceToSteps(
  actions: SentenceAction[],
  base: RuleFlowDefinition
): RuleFlowDefinition {
  const fit = sentenceFit(base);
  const baseById = new Map(base.nodes.map((n) => [n.id, n]));
  const stepIds = new Set(fit.steps.map((s) => s.nodeId));
  const beyondIds = new Set(fit.beyond.map((s) => s.nodeId));

  const named = new Set<string>();
  for (const action of actions) {
    if (action.nodeId === undefined) {
      if (action.beyond) {
        throw new SentenceFitError(
          `A ${action.beyond.nodeType} step beyond the sentence names no stored step (nodeId); it cannot be written from the sentence.`
        );
      }
      continue;
    }
    if (!stepIds.has(action.nodeId)) {
      throw new SentenceFitError(
        `Step "${action.nodeId}" is not one of this automation's steps.`
      );
    }
    if (named.has(action.nodeId)) {
      throw new SentenceFitError(
        `Step "${action.nodeId}" appears twice in the sentence.`
      );
    }
    named.add(action.nodeId);
    if (action.beyond && !beyondIds.has(action.nodeId)) {
      throw new SentenceFitError(
        `Step "${action.nodeId}" is marked as beyond the sentence but the sentence shows it.`
      );
    }
    if (action.beyond && Object.keys(action.config ?? {}).length > 0) {
      throw new SentenceFitError(
        `Step "${action.nodeId}" (${action.beyond.nodeType}) is beyond the sentence and is kept as stored; edit it as a step, not in the sentence.`
      );
    }
  }
  for (const id of beyondIds) {
    if (!named.has(id)) {
      const step = fit.beyond.find((s) => s.nodeId === id)!;
      throw new SentenceFitError(
        `The sentence cannot remove step "${id}" (${step.nodeType}): it does not show it. Remove it as a step.`
      );
    }
  }

  // The node an action writes: the stored one when unchanged, else rebuilt
  // in place (or new).
  const writeStep = (
    action: SentenceAction,
    id: string,
    y: number
  ): RuleFlowNode => {
    const stored = action.nodeId ? baseById.get(action.nodeId) : undefined;
    if (stored && action.beyond) return stored;
    if (stored) {
      const read = flowNodeToSentenceAction(stored);
      if (sentenceValueOf(read) === sentenceValueOf(action)) return stored;
      const rebuilt = actionToFlowNode(action, stored.id, y);
      const sameTarget =
        rebuilt.type === stored.type &&
        actionTarget(read) === actionTarget(action);
      // Pointed at the same target, the step keeps every field the sentence
      // does not own. Pointed elsewhere, only how it RUNS stays (its error
      // handling); its label and display fields would name the old target.
      const kept: Record<string, unknown> = {};
      const owned = new Set(OWNED_STEP_FIELDS[stored.type] ?? []);
      for (const [k, v] of Object.entries(stored.data ?? {})) {
        if (owned.has(k)) continue;
        if (sameTarget || RUN_STEP_FIELDS.has(k)) kept[k] = v;
      }
      return {
        ...rebuilt,
        position: stored.position ?? rebuilt.position,
        data: { ...rebuilt.data, ...kept },
      };
    }
    return actionToFlowNode(action, id, y);
  };

  const usedIds = new Set(base.nodes.map((n) => n.id));
  const freshId = (prefix: string): string => {
    let k = 1;
    while (usedIds.has(`${prefix}-${k}`)) k += 1;
    const id = `${prefix}-${k}`;
    usedIds.add(id);
    return id;
  };

  if (!fit.stepsFit) {
    // Not one line: the steps stay where they are; only a step in place can
    // change. The sentence must name every step, in the same order.
    const sent = actions.filter((a) => a.beyond || isActionConfigured(a));
    const sentIds = sent.map((a) => a.nodeId);
    const storedIds = fit.steps.map((s) => s.nodeId);
    if (
      sentIds.length !== storedIds.length ||
      sentIds.some((id, i) => id !== storedIds[i])
    ) {
      throw new SentenceFitError(
        `These steps are not one line (${fit.beyond
          .map((s) => `${s.nodeId}: ${s.reason}`)
          .join(
            ", "
          )}), so the sentence can only change a step in place. Add, remove or reorder steps in the steps editor.`
      );
    }
    const replaced = new Map(
      sent.map((a) => {
        const stored = baseById.get(a.nodeId!)!;
        return [stored.id, writeStep(a, stored.id, stored.position?.y ?? 0)];
      })
    );
    let changed = false;
    const nodes = base.nodes.map((n) => {
      const next = replaced.get(n.id) ?? n;
      if (next !== n) changed = true;
      return next;
    });
    return changed ? { ...base, nodes } : base;
  }

  // One line: rebuild the line, reusing every stored step and edge that did
  // not change.
  const trigger = base.nodes.find((n) => n.type === "trigger")!;
  const configured = actions.filter(isActionConfigured);
  const lineNodes = configured.map((action, idx) =>
    writeStep(
      action,
      action.nodeId && baseById.has(action.nodeId)
        ? action.nodeId
        : freshId("action"),
      150 + idx * 150
    )
  );
  const ids = [trigger.id, ...lineNodes.map((n) => n.id)];
  const storedLine = [trigger.id, ...fit.steps.map((s) => s.nodeId)];
  const sameLine =
    ids.length === storedLine.length &&
    ids.every((id, i) => id === storedLine[i]);
  const sameNodes = lineNodes.every((n) => n === baseById.get(n.id));
  if (sameLine && sameNodes) return base;
  if (sameLine) {
    // Same line, some step changed: the stored node order and edges stay.
    const next = new Map(lineNodes.map((n) => [n.id, n]));
    return { ...base, nodes: base.nodes.map((n) => next.get(n.id) ?? n) };
  }

  const storedEdges = new Map(
    base.edges.map((e) => [`${e.source}\u0000${e.target}`, e])
  );
  const usedEdgeIds = new Set(base.edges.map((e) => e.id));
  const edges: RuleFlowEdge[] = [];
  for (let i = 1; i < ids.length; i += 1) {
    const source = ids[i - 1]!;
    const target = ids[i]!;
    const stored = storedEdges.get(`${source}\u0000${target}`);
    if (stored) {
      edges.push(stored);
      continue;
    }
    let k = 1;
    while (usedEdgeIds.has(`e${k}`)) k += 1;
    usedEdgeIds.add(`e${k}`);
    edges.push({ id: `e${k}`, source, target });
  }
  return { ...base, nodes: [trigger, ...lineNodes], edges };
}

export function flowToConditions(
  triggerConfig: Record<string, unknown>
): ConditionRow[] {
  const filters = triggerConfig.filters as Record<string, unknown> | undefined;
  if (!filters) return [];
  // Read the OPERATOR back. This hardcoded `operator: "is"`, which is what made
  // the discarded-operator bug above invisible: a rule stored as `{$ne: "done"}`
  // reloaded as `status is done` and re-saving cemented the inversion.
  return Object.entries(filters).map(([key, raw], i) => {
    if (raw === true)
      return {
        id: `filter-${i}`,
        key,
        operator: "is_true" as const,
        value: "",
      };
    if (raw === false)
      return {
        id: `filter-${i}`,
        key,
        operator: "is_false" as const,
        value: "",
      };
    if (raw && typeof raw === "object") {
      const op = raw as Record<string, unknown>;
      if ("$ne" in op)
        return {
          id: `filter-${i}`,
          key,
          operator: "is_not" as const,
          value: String(op.$ne),
        };
      if ("$gt" in op)
        return {
          id: `filter-${i}`,
          key,
          operator: "greater_than" as const,
          value: String(op.$gt),
        };
      if ("$lt" in op)
        return {
          id: `filter-${i}`,
          key,
          operator: "less_than" as const,
          value: String(op.$lt),
        };
      // The rest of `conditionToFilterValue`'s outputs, read back. Without
      // these a stored `{ $within: "today" }` reloaded as `is "[object
      // Object]"` — and re-saving wrote that string over the window.
      // `$eq` is the explicit spelling of `is` (agents write it).
      const inverse = [
        ["$within", "is_within"],
        ["$contains", "contains"],
        ["$starts_with", "starts_with"],
        ["$eq", "is"],
      ] as const;
      for (const [opKey, operator] of inverse) {
        if (opKey in op)
          return { id: `filter-${i}`, key, operator, value: String(op[opKey]) };
      }
    }
    return {
      id: `filter-${i}`,
      key,
      operator: "is" as const,
      value: String(raw),
    };
  });
}
