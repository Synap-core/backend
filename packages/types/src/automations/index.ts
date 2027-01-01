/**
 * Automation Types
 *
 * Workflow automations: trigger → step chain DAG.
 * Re-exports database types + adds domain-specific utilities.
 */

// ── Row + flow types ────────────────────────────────────────────────────────

// Declared in this package (`./flow.js`, `./rows.js`); `@synap/database`
// imports the flow declarations and proves its inferred rows equal to these
// (`packages/database/src/wire-parity/`). Nothing here imports the database.
import type { AutomationNodeBase, OutputNodeDef } from "./flow.js";
import type { AutomationRun } from "./rows.js";

export type {
  Automation,
  NewAutomation,
  AutomationRun,
  NewAutomationRun,
  AutomationStepRun,
  NewAutomationStepRun,
} from "./rows.js";

export type {
  // Flow definition types
  FlowDefinition,
  AutomationNode,
  AutomationEdge,
  AutomationNodeBase,
  AutomationTriggerConfig,
  // Node type definitions
  TriggerNodeDef,
  CommandNodeDef,
  ConditionNodeDef,
  DelayNodeDef,
  OutputNodeDef,
  LoopNodeDef,
} from "./flow.js";

// NOTE: Zod schemas (insertAutomationSchema, selectAutomationSchema) live with
// the drizzle tables in @synap/database and are not part of this package.

// ── Domain types ────────────────────────────────────────────────────────────

export type AutomationStatus = "draft" | "active" | "paused" | "error";

export type AutomationTriggerType = "event" | "cron" | "webhook" | "manual";

/**
 * DERIVED from the run row's own column enum (it used to be a hand copy that
 * had lost `skipped`, `blocked_by_policy` and `waiting_on_you`).
 */
export type AutomationRunStatus = AutomationRun["status"];

export type AutomationStepStatus =
  "pending" | "running" | "completed" | "failed" | "skipped";

/**
 * DERIVED from the executor's own node/output definitions — never hand-written.
 *
 * Both of these WERE hand-maintained copies and both had already drifted:
 * `AutomationNodeType` listed 14 of the schema's 23 node types, and
 * `AutomationOutputType` listed 6 of 11 — silently omitting `facet_attach`,
 * `facet_update`, `facet_detach`, `relation_create` and `set_state`, so nothing
 * typed against it could express five output kinds the executor supports.
 *
 * A second copy of a union the applier already owns is a fork with a countdown;
 * deriving means teaching the executor a new node type updates this in place.
 */
export type AutomationNodeType = AutomationNodeBase["type"];

export type AutomationOutputType = OutputNodeDef["data"]["outputType"];

// ── API input types ─────────────────────────────────────────────────────────

/** Input for creating an automation via the tRPC API. */
export interface CreateAutomationInput {
  name: string;
  description?: string;
  triggerType: AutomationTriggerType;
  triggerConfig: Record<string, unknown>;
  flowDefinition: {
    nodes: Array<Record<string, unknown>>;
    edges: Array<Record<string, unknown>>;
  };
  status?: AutomationStatus;
  metadata?: Record<string, unknown>;
  agentUserId?: string;
  source?: "user" | "ai" | "intelligence" | "system" | "agent";
}

// ── Chain depth ─────────────────────────────────────────────────────────────

/**
 * THE chain-depth cap: how many caused links deep a chain may go, whatever
 * carries it. The trigger matcher refuses a new run at this depth, the
 * reactions engine (`MAX_REACTION_DEPTH`) a move deeper than it, and the agent
 * wake stops one link before it. Prevents infinite loops where automation A
 * triggers automation B triggers A. The only numeric depth cap in the jobs and
 * events packages (tripwire `one-chain-depth-constant`).
 */
export const MAX_AUTOMATION_CHAIN_DEPTH = 3;

/**
 * NESTING, not the chain (decision f1834397): how deep a `sub_automation`
 * step may run another automation inside its own run. Its own limit, as in
 * comparable products, and not derived from the chain cap. A nested run is
 * still one link deeper in its chain, so its writes count toward
 * {@link MAX_AUTOMATION_CHAIN_DEPTH}: nesting never bypasses loop protection.
 * The executor refuses a step whose run already stands this deep.
 */
export const MAX_AUTOMATION_NESTING = 5;

// ── Rule run policy: THEN mode, daily cap, skip reasons ─────────────────────
export {
  PLAYBOOK_RUN_MODES,
  readPlaybookRunMode,
  ruleActMode,
  MAX_RUNS_PER_DAY_KEY,
  MAX_RUNS_PER_DAY_CEILING,
  readMaxRunsPerDay,
  DAILY_CAP_WINDOW_MS,
  MAX_CAUSED_RUNS_PER_OBJECT,
  CAUSED_RUN_RATE_WINDOW_MS,
  AUTOMATION_SKIP_REASONS,
  AUTOMATION_AUDIENCE_KEY,
  AUTOMATION_AUDIENCES,
  DEFAULT_AUTOMATION_AUDIENCE,
  readAutomationAudience,
  AUTOMATION_SAVE_SPACE_KEY,
  readAutomationSaveSpace,
  AUTOMATION_READ_SCOPE_KEY,
  AUTOMATION_READ_SCOPES,
  DEFAULT_AUTOMATION_READ_SCOPE,
  readAutomationReadScope,
} from "./rule-run-policy.js";
// ── Webhook event filter (pollers plan b14ac588, G1) ────────────────────────
export {
  WEBHOOK_EVENTS_KEY,
  WEBHOOK_ACTIONS_KEY,
  WEBHOOK_FILTER_MAX,
  WEBHOOK_EVENT_HEADERS,
  readWebhookFilter,
  webhookActionOf,
  webhookDeliveryMatches,
} from "./webhook-filter.js";
export type { WebhookFilter, WebhookFilterRead } from "./webhook-filter.js";
export type {
  PlaybookRunMode,
  RuleActMode,
  MaxRunsPerDayRead,
  AutomationSkipReason,
  AutomationAudience,
  AutomationAudienceRead,
  AutomationSaveSpaceRead,
  AutomationReadScope,
  AutomationReadScopeRead,
} from "./rule-run-policy.js";

// ── AI dispatch guardrails: per-run / per-day caps, required filter, cooldown ─
export {
  AI_DISPATCH_GUARDRAILS,
  AI_DISPATCH_NODE_TYPES,
  NON_AI_DISPATCH_NODE_TYPES,
  LOOP_BODY_NODE_TYPES,
  isAiDispatchNode,
  MAX_AI_DISPATCHES_PER_DAY_KEY,
  MAX_AI_DISPATCHES_PER_DAY_CEILING,
  readMaxAiDispatchesPerDay,
  QUERY_SCOPE_ALL,
  findUnfilteredAiFanouts,
  unfilteredAiFanoutError,
} from "./ai-dispatch-guardrails.js";
export type { MaxAiDispatchesPerDayRead } from "./ai-dispatch-guardrails.js";

// ── Space relevance: THE rule of whether a reaction is used in a space ──────
export {
  reactionUsedIn,
  reactionWatchedKinds,
  reactionScopeIds,
} from "./space-relevance.js";
export type {
  ReactionDecl,
  ReactionUse,
  SpaceFacts,
} from "./space-relevance.js";

// ── A parent run's error once a process it started failed: written by the
// jobs' parent settle, read back by every surface that shows the failure ────
export {
  childFailureMessage,
  childBudgetStopMessage,
  readChildFailure,
} from "./child-failure.js";
export type { ChildFailure } from "./child-failure.js";

// ── Rule health: "silent too long", derived from run history ───────────────
export {
  ruleSilence,
  SILENCE_MIN_RUNS,
  SILENCE_FACTOR,
  SILENCE_FLOOR_MS,
} from "./rule-silence.js";
export type { RuleSilence } from "./rule-silence.js";

// ── Rule "sentence" value-model + bidirectional converters ──────────────────
//
// Zero imports, pure functions — safe for browser/Electron/Node/CLI. Lives here
// (not in synap-app) so the backend's server-side rule doors can reach it;
// `@synap-core/automation-intent` re-exports it, so its consumers are unchanged.
export {
  // Runtime list of the producer-backed WHEN subjects. A VALUE (not just the
  // type) so the tripwire that proves every one of them has a live,
  // workspace-scoped producer can iterate it instead of re-typing it — a
  // hand-copied list in a guard is the guard's own blind spot.
  TRIGGER_SUBJECT_CATEGORIES,
  buildEventPattern,
  buildCronExpression,
  toBackendTrigger,
  toFlowDefinition,
  parseCron,
  triggerToSentence,
  flowToSentenceAction,
  flowToSentenceActions,
  // Option A: which stored steps the sentence can show (the rest are marked
  // `beyond` by the reader and kept as stored by `toFlowDefinition(a, base)`).
  sentenceFit,
  SentenceFitError,
  SENTENCE_STEP_TYPES,
  SENTENCE_TRIGGER_TYPES,
  isActionConfigured,
  conditionToFilterValue,
  UNEVALUABLE_CONDITION_OPERATORS,
  UnevaluableConditionError,
  unevaluableConditionMessage,
  VALUELESS_CONDITION_OPERATORS,
  BOOKKEEPING_KEYS,
  // The `playbook_run` node's derived `label`. A VALUE, because the SECOND
  // writer of that node (`sentenceToWriteInput`, @synap-core/automation-intent)
  // must call the same function rather than re-derive the string — the schema
  // declares `label` REQUIRED and that writer emitted none.
  playbookRunNodeLabel,
  // The `playbook_run` mode bookkeeping key (`__mode`) — the browser editor
  // writes it rather than re-declaring the string.
  PLAYBOOK_RUN_MODE_KEY,
  // The standing "propose this playbook for every new <kind>" sentence.
  proposePlaybookOnKindSentence,
  playbookActivatorSentence,
  type PlaybookActivatorTrigger,
  // A schedule activator's cron must be one the grammar can spell.
  isSentenceCron,
  flowToConditions,
  // THEN constructors (moved from automation-intent's sentence-io, 2026-10-06).
  makeSentenceAction,
  makeCapabilityAction,
  makePlaybookRunAction,
  actionOptionToSentenceAction,
} from "./sentence.js";
export type {
  ActionType,
  SentenceAction,
  TriggerSubjectCategory,
  ActionVerb,
  ConditionOperator,
  ConditionRow,
  CronFrequency,
  SentenceTrigger,
  RuleSentenceValue,
  RuleFlowNode,
  RuleFlowEdge,
  RuleFlowDefinition,
  BackendTrigger,
  SentenceActionOption,
  SentenceFit,
  SentenceFitStep,
  SentenceBeyond,
  SentenceBeyondReason,
} from "./sentence.js";

// ── Typed text → rule pieces, and rule sentence → words (shared composers) ──
//
// Moved from relay-app's rule composer so relay, the browser composer and the
// pod's `automations.parseRuleText` door read text and render a sentence with
// ONE implementation. Pure, platform-agnostic.
export {
  matchRuleText,
  matchGap,
  ruleTextTokens,
  labelCoverage,
  splitRuleText,
  MATCH_THRESHOLD,
} from "./rule-text-match.js";
export type {
  RuleTextMatch,
  RuleTextGap,
  RuleTextHalves,
  RuleTextEventOption,
  RuleTextActionOption,
} from "./rule-text-match.js";
export {
  parseConditionClauses,
  matchObjectSegment,
} from "./rule-text-clauses.js";
export type { ParsedClause } from "./rule-text-clauses.js";
export {
  CRON_RECURRENCES,
  cronExpressionOf,
  matchCronRecurrence,
  cronRecurrence,
  cronWords,
  OFFERED_ZONE_WORDS,
} from "./cron-recurrence.js";
export type { CronRecurrence } from "./cron-recurrence.js";
export {
  CHANGED_KEY_PREFIX,
  isChangedFlagKey,
  conditionTakesValue,
  conditionWindowLabel,
  conditionOperatorLabel,
  conditionClauses,
  propertyLabel,
  clauseText,
  ruleSentenceText,
} from "./rule-sentence-words.js";
export type {
  ConditionClause,
  OperatorMood,
  PropertyLabelSource,
} from "./rule-sentence-words.js";

// ── A stored rule read back as words; the ONE WHEN/THEN phrasing ───────────
export {
  withArticle,
  eventPatternWhenText,
  actionPhrase,
  ruleWhenWords,
  ruleThenWords,
  storedLabelWords,
  storedTriggerLabel,
} from "./stored-rule-words.js";
export type { RuleWhenWords, RuleThenWords } from "./stored-rule-words.js";

// ── "...and the record matches" (a trigger's `record` clause) ──────────────
export {
  RECORD_EVENT_FAMILIES,
  readRecordClause,
  readTriggerRecordClause,
  keepRecordClause,
  recordClauseWords,
} from "./record-clause.js";
export type { RecordClause, RecordClauseRead } from "./record-clause.js";

// ── A text-matcher reading → a rule sentence (composer + parse door) ───────
export {
  sentenceFromTextMatch,
  clauseRestatesTrigger,
} from "./rule-text-sentence.js";
export type {
  TextMatchEventOption,
  TextMatchReading,
  SentenceFromTextMatch,
} from "./rule-text-sentence.js";

// ── The keyed-id line grammar (`<Key>: <id>[, <id>…]`), read by `move_named` ─
export {
  KEYED_ID_MIN_PREFIX,
  idHasPrefix,
  isKeyedLineKey,
  parseKeyedIdLines,
  uuidPrefixRange,
} from "./keyed-id-lines.js";
export {
  MOVE_NAMED_DEFAULT_MAX,
  MOVE_NAMED_MAX_LIMIT,
  readMoveNamedConfig,
} from "./move-named-config.js";
export type {
  MoveNamedConfig,
  MoveNamedConfigReading,
} from "./move-named-config.js";
