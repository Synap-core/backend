/**
 * Run narration — the ONE door (Wave 3.N1 + 3.N2).
 *
 * Posts a single, calm summary message into an automation's run channel when a
 * run reaches a terminal state. Generalizes `proactive-post`'s message-post
 * pattern: BOT-authored, chain-root tamper hash, `/bridge/emit` realtime.
 *
 * Exactly-once: the `automation_runs.summary_message_id` column is the claim
 * slot. We generate the message id, then
 *   UPDATE automation_runs SET summary_message_id=$mid
 *   WHERE id=$runId AND summary_message_id IS NULL RETURNING id
 * and post ONLY when the claim wins — so the executor's genuine-finish,
 * no-nodes, and defensive-finalizer sites and the run reaper can all call this
 * for the same run and exactly one message is posted.
 *
 * Noise control (3.N2): per-automation `metadata.narrationMode`
 * (`always | changes | failures | off`, default `always`). `changes` posts
 * failures + the first success after a failure. Every post carries a
 * `groupKey` so feed UIs can collapse streaks. A run that held its steps
 * (`UNVERIFIED_STEP_REASON`) posts once per automation.
 *
 * NEVER throws — a failure to narrate must never fail the run path. All callers
 * fire-and-forget; internal errors are logged at warn and swallowed.
 */

import { randomUUID } from "crypto";
import {
  formatMarker,
  sanitizeMarkerLabel,
} from "@synap-core/markdown-core/markers";
import {
  db,
  eq,
  and,
  lt,
  ne,
  desc,
  isNull,
  isNotNull,
  automations,
  automationRuns,
  automationStepRuns,
  computeMessageHash,
  ChannelRepository,
  settledRunStatusWhere,
  isLiveRunStatus,
} from "@synap/database";
import {
  messages,
  MessageRole,
  MessageAuthorType,
  MessageCategory,
} from "@synap/database/schema";
import type {
  Automation,
  AutomationRun,
  AutomationStepRun,
  AutomationTriggerConfig,
} from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
import { EventNames } from "@synap-core/types/events";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import {
  READ_ONLY_NODE_TYPES,
  UNVERIFIED_STEP_REASON,
} from "../workers/node-effects.js";
import { runErrorShown } from "./run-error-shown.js";

const logger = createLogger({ module: "post-run-summary" });

// ── Types ────────────────────────────────────────────────────────────────────

/** Per-automation narration verbosity, read from `automations.metadata.narrationMode`. */
export type NarrationMode = "always" | "changes" | "failures" | "off";

export const DEFAULT_NARRATION_MODE: NarrationMode = "always";

/** Terminal class used for copy, groupKey, and noise decisions. */
type SummaryStatus = "success" | "failure" | "timeout" | "blocked";

/**
 * The exactly-once claim guard: a summary posts only when this run's slot is
 * still empty. The claim UPDATE ANDs this with `id = runId`; whichever caller's
 * UPDATE returns a row wins and posts. Exported so its SHAPE is lockable in a
 * unit test (mirrors the reaper's `RUN_NOT_DELAY_SUSPENDED`).
 */
export const SUMMARY_MESSAGE_UNCLAIMED = isNull(
  automationRuns.summaryMessageId
);

export interface PostRunSummaryOptions {
  /**
   * Set by the reaper: this run never finalized itself (worker died/hung). The
   * run row reads `failed` by the time the reaper calls us, but the copy and
   * class must be "timeout", not a genuine step failure.
   */
  reason?: "timeout";
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Read narrationMode from an automation's metadata bag, safely defaulted. */
export function resolveNarrationMode(
  metadata: Automation["metadata"] | null | undefined
): NarrationMode {
  const raw = (metadata as Record<string, unknown> | null | undefined)?.[
    "narrationMode"
  ];
  if (raw === "changes" || raw === "failures" || raw === "off") return raw;
  return DEFAULT_NARRATION_MODE;
}

/** Fire-and-forget realtime emit via the bridge server (mirror of proactive-post). */
function emitRealtimeEvent(payload: {
  event: string;
  data: Record<string, unknown>;
  channelId: string;
  userId: string;
}): void {
  const realtimeUrl = process.env.REALTIME_URL || "http://localhost:4001";
  fetch(`${realtimeUrl}/bridge/emit`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(process.env.BRIDGE_SECRET
        ? { "X-Bridge-Secret": process.env.BRIDGE_SECRET }
        : {}),
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(5_000),
  }).catch(() => {});
}

/**
 * Per-automation result routing, read from `automations.metadata.resultRouting`.
 *
 * - `per_type`   — (default) ONE durable channel per automation, holding all its
 *                  runs. The historical behavior; preserved byte-for-byte.
 * - `per_entity` — each run posts into ITS subject's own channel (the per-client
 *                  recap spine). Falls back to per-type when the run has no
 *                  subject.
 * - `trigger`    — the trigger-bound channel (e.g. a Discord-triggered automation
 *                  posts back to its source channel). Falls back to per-type when
 *                  no trigger channel is configured.
 */
export type ResultRouting = "per_type" | "per_entity" | "trigger";

export const DEFAULT_RESULT_ROUTING: ResultRouting = "per_type";

/** Read resultRouting from an automation's metadata bag, safely defaulted. */
export function resolveResultRouting(
  metadata: Automation["metadata"] | null | undefined
): ResultRouting {
  const raw = (metadata as Record<string, unknown> | null | undefined)?.[
    "resultRouting"
  ];
  if (raw === "per_entity" || raw === "trigger") return raw;
  return DEFAULT_RESULT_ROUTING;
}

/**
 * Which of the three rooms a run's activity lands in. The `subject_entity`
 * branch names the ROUTE, not the room: the caller turns it into a channel
 * (`resolveRunChannel`) or into a fan-out marker over the subject kind (the
 * read-only `automations.feedTargets` preview).
 */
export type RunChannelBranch =
  | { branch: "subject_entity" }
  | { branch: "trigger_channel"; channelId: string }
  | { branch: "automation_run_channel" };

/**
 * The branch ORDER — the one door for "where does a run's result go?".
 *
 * Kept as a pure decision (no DB, no channel creation) because its two callers
 * need different things from it: `resolveRunChannel` ENSURES the resolved
 * channel exists, while `automations.feedTargets` is a strictly read-only
 * preview that must never mint a channel and renders `subject_entity` as a
 * fan-out over the automation's subject kind rather than one room. Sharing the
 * decision — instead of a second hand-copied if/else — is what stops the two
 * from drifting.
 *
 *  - `per_entity` WITH a subject → the subject's own channel. Choosing
 *    `per_entity` is a deliberate opt-in, so it wins over a trigger-bound
 *    channel.
 *  - otherwise an explicit trigger-bound channel wins (a Discord-triggered
 *    automation posts back to its source channel) — the historical default, and
 *    the `trigger` mode made explicit.
 *  - else the automation's durable per-type run channel — ONE feed for all its
 *    runs. This is the `per_type` default, and the fall-back for a `per_entity`
 *    run with no subject or a `trigger` automation with no configured channel.
 *
 * With no `resultRouting` set (`per_type`), this is exactly the pre-`per_entity`
 * order: trigger channel first, else the per-type run channel.
 */
export function selectRunChannelBranch(input: {
  routing: ResultRouting;
  /** `per_entity` only routes to a subject when there IS one to route to. */
  hasSubject: boolean;
  triggerChannelId?: string | null;
}): RunChannelBranch {
  if (input.routing === "per_entity" && input.hasSubject) {
    return { branch: "subject_entity" };
  }
  if (input.triggerChannelId) {
    return { branch: "trigger_channel", channelId: input.triggerChannelId };
  }
  return { branch: "automation_run_channel" };
}

/**
 * Resolve the channel a run's activity lands in — the ONE door shared by the
 * run-narration path (`postRunSummary`) and the executor's per-run session open
 * (`executeAutomationFlow`). Previously duplicated as two copy-pasted resolvers;
 * this is the single source of truth. Switches on `metadata.resultRouting`:
 *
 *  - `per_entity` + a run subject → THIS run's subject's own channel
 *    (`ensureObjectChannel`, the entity's ONE object room), the per-client
 *    recap spine. Choosing `per_entity`
 *    is a deliberate opt-in, so it wins over a trigger-bound channel.
 *  - otherwise an explicit trigger-bound channel wins (a Discord-triggered
 *    automation posts back to its source channel) — this is the historical
 *    default and the `trigger` mode made explicit.
 *  - else THE automation's durable per-type run channel
 *    (`ensureAutomationRunChannel`) — ONE feed for all its runs. This is the
 *    `per_type` default, and the fall-back for a `per_entity` run with no subject
 *    or a `trigger` automation with no configured channel.
 *
 * With no `resultRouting` set (`per_type`), the branch order below is exactly the
 * old resolver: trigger channel first, else the per-type run channel.
 */
export async function resolveRunChannel(
  automation: Automation,
  run: AutomationRun
): Promise<string> {
  const decision = selectRunChannelBranch({
    routing: resolveResultRouting(automation.metadata),
    hasSubject: Boolean(run.subjectEntityId),
    triggerChannelId: (
      automation.triggerConfig as AutomationTriggerConfig | null
    )?.channelId,
  });

  if (decision.branch === "trigger_channel") return decision.channelId;

  const repo = new ChannelRepository(db);

  if (decision.branch === "subject_entity") {
    const room = await repo.ensureObjectChannel({
      type: "entity",
      // Narrowed by `hasSubject` above — the branch is only returned when set.
      id: run.subjectEntityId!,
      // A workspace run → that workspace's recap room (readable only through
      // it); a pod-wide run → the entity's shared room (founder, 2026-09-27).
      workspaceId: run.workspaceId ?? null,
    });
    // A deleted subject has no room: fall through to the run channel.
    if (room) return room.channel.id;
  }

  const channel = await repo.ensureAutomationRunChannel(
    automation.id,
    automation.createdBy,
    run.workspaceId ?? undefined,
    automation.name ?? undefined
  );
  return channel.id;
}

/**
 * Neutralize free text (an error line) so it can never open a chip: THE one
 * marker escape rule, `sanitizeMarkerLabel` (strips `[`/`]`, one line).
 */
function safeText(text: string): string {
  return sanitizeMarkerLabel(text);
}

/** Canonical entity/automation chip — THE marker writer (`[[kind:id|label]]`). */
function chip(
  kind: "entity" | "automation",
  id: string,
  label: string
): string {
  return formatMarker(
    kind,
    id,
    sanitizeMarkerLabel(label) || resolveObjectNoun(kind)
  );
}

/** A run or a step as a room with other readers is told it: no error text, no record's name. */
export function withoutTexts<
  T extends { errorMessage: string | null; output?: unknown },
>(row: T): T {
  const output = row.output as Record<string, unknown> | null | undefined;
  return {
    ...row,
    errorMessage: runErrorShown(row.errorMessage),
    ...(output && typeof output === "object" && "title" in output
      ? { output: { ...output, title: undefined } }
      : {}),
  };
}

/** First non-empty line of a possibly-multiline error, trimmed. */
function firstErrorLine(err: string | null | undefined): string | null {
  if (!err) return null;
  const line = err
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  return line ?? null;
}

/** Human duration between start and finish, e.g. "2.1s" — null if not derivable. */
function formatDuration(run: AutomationRun): string | null {
  if (!run.startedAt || !run.completedAt) return null;
  const ms = run.completedAt.getTime() - run.startedAt.getTime();
  if (!Number.isFinite(ms) || ms < 0) return null;
  return `${(ms / 1000).toFixed(1)}s`;
}

/**
 * Harvest created-entity chips from a run's step outputs. Entity-creating output
 * nodes return `{ status: "created", entityId, title }`, persisted verbatim in
 * `automation_step_runs.output` — we scan for exactly that shape. Cap the list
 * so a fan-out loop can't produce a wall of chips.
 */
function harvestCreatedChips(steps: AutomationStepRun[], max = 5): string[] {
  const chips: string[] = [];
  for (const step of steps) {
    const out = step.output as Record<string, unknown> | null;
    if (!out || out.status !== "created") continue;
    const entityId = out.entityId;
    if (typeof entityId !== "string") continue;
    const title = typeof out.title === "string" ? out.title : "entity";
    chips.push(chip("entity", entityId, title));
    if (chips.length >= max) break;
  }
  return chips;
}

/** One step row for the Room card's progressive disclosure. */
export interface RunSummaryStepMeta {
  nodeId: string;
  status: string;
  /** Wall-clock ms when both timestamps exist. */
  durationMs?: number;
  errorMessage?: string;
}

/** Structured payload for rich Room/Companion cards (metadata.runSummary). */
export interface RunSummaryCardMeta {
  runSummary: true;
  automationRunId: string;
  automationId: string;
  automationName: string;
  status: SummaryStatus;
  groupKey: string;
  stepsCompleted: number;
  stepsFailed: number;
  stepCount: number;
  durationMs?: number;
  failedStepNodeId?: string;
  errorLine?: string;
  steps: RunSummaryStepMeta[];
  createdEntities: Array<{ entityId: string; title: string }>;
}

/** Build structured card metadata from a terminal run. Exported for tests. */
export function buildSummaryCardMeta(input: {
  automation: Automation;
  run: AutomationRun;
  steps: AutomationStepRun[];
  status: SummaryStatus;
}): RunSummaryCardMeta {
  const { automation, run, steps, status } = input;
  const failedStep = steps.find(
    (s) => s.status === "failed" || s.status === "blocked_by_policy"
  );
  const rawError = firstErrorLine(failedStep?.errorMessage ?? run.errorMessage);
  const durationMs =
    run.completedAt && run.startedAt
      ? Math.max(0, run.completedAt.getTime() - run.startedAt.getTime())
      : undefined;

  const stepMetas: RunSummaryStepMeta[] = steps.map((s) => {
    const dMs =
      s.completedAt && s.startedAt
        ? Math.max(0, s.completedAt.getTime() - s.startedAt.getTime())
        : undefined;
    const err = firstErrorLine(s.errorMessage);
    return {
      nodeId: s.nodeId ?? "step",
      status: s.status,
      ...(dMs != null ? { durationMs: dMs } : {}),
      ...(err && safeText(err) ? { errorMessage: safeText(err) } : {}),
    };
  });

  const createdEntities: Array<{ entityId: string; title: string }> = [];
  for (const step of steps) {
    const out = step.output as Record<string, unknown> | null;
    if (!out || out.status !== "created") continue;
    if (typeof out.entityId !== "string") continue;
    createdEntities.push({
      entityId: out.entityId,
      title: typeof out.title === "string" ? out.title : "entity",
    });
    if (createdEntities.length >= 5) break;
  }

  return {
    runSummary: true,
    automationRunId: run.id,
    automationId: automation.id,
    automationName: automation.name ?? "Automation",
    status,
    groupKey: `runsummary.${automation.id}.${status}`,
    stepsCompleted: run.stepsCompleted,
    stepsFailed: run.stepsFailed,
    stepCount: steps.length || run.stepsCompleted + run.stepsFailed,
    ...(durationMs != null ? { durationMs } : {}),
    ...(failedStep?.nodeId ? { failedStepNodeId: failedStep.nodeId } : {}),
    ...(rawError && safeText(rawError)
      ? { errorLine: safeText(rawError) }
      : {}),
    steps: stepMetas,
    createdEntities,
  };
}

/** Compact, calm markdown for a terminal run. Exported for unit tests. */
export function renderSummary(input: {
  automation: Automation;
  run: AutomationRun;
  steps: AutomationStepRun[];
  status: SummaryStatus;
  /** A success that is the first after a failure: said as a recovery. */
  recovered?: boolean;
}): string {
  const { automation, run, steps, status, recovered } = input;
  const name = chip("automation", automation.id, automation.name ?? "");

  if (status === "timeout") {
    return `⏱️ ${name} timed out — worker died or hung, no steps recorded`;
  }

  if (status === "blocked") {
    // Governance refused the effect — a calm outcome, not a broken run. The
    // errorMessage carries the human reason (which agent, which floor).
    const blockedStep = steps.find((s) => s.status === "blocked_by_policy");
    const stepName = blockedStep?.nodeId ? `"${blockedStep.nodeId}"` : "a step";
    const header = `🛡️ ${name} was blocked by governance at step ${stepName} — needs your review`;
    const rawError = firstErrorLine(
      blockedStep?.errorMessage ?? run.errorMessage
    );
    const reason = rawError ? safeText(rawError) : rawError;
    return reason ? `${header}\n${reason}` : header;
  }

  if (status === "failure") {
    const failedStep = steps.find((s) => s.status === "failed");
    const total = steps.length || run.stepsCompleted + run.stepsFailed;
    const stepName = failedStep?.nodeId ? `"${failedStep.nodeId}"` : "a step";
    const header = `⚠️ ${name} failed at step ${stepName} — ${run.stepsCompleted} of ${total} steps`;
    // safeText strips chip syntax — an external error body echoing
    // [[kind:id|label]] text must not render as an unintended chip.
    const rawError = firstErrorLine(
      failedStep?.errorMessage ?? run.errorMessage
    );
    const error = rawError ? safeText(rawError) : rawError;
    return error ? `${header}\n${error}` : header;
  }

  // success
  const duration = formatDuration(run);
  const stepLabel = `${run.stepsCompleted} ${run.stepsCompleted === 1 ? "step" : "steps"}`;
  const verb = recovered ? "recovered" : "ran";
  const header = duration
    ? `✅ ${name} ${verb} — ${stepLabel}, ${duration}`
    : `✅ ${name} ${verb} — ${stepLabel}`;
  const created = harvestCreatedChips(steps);
  return created.length ? `${header}\nCreated ${created.join(", ")}` : header;
}

/**
 * `changes` mode gate: a success posts only when it is the FIRST success after a
 * failure. Peek the previous terminal run (started before this one) — post iff
 * that run did not itself succeed. A first-ever run with no prior run is not a
 * "change", so it stays quiet.
 *
 * Looks past `skipped` runs: they did no work, so a rule that failed, then had
 * nothing to do, then worked is back to green with the last one. Past
 * `cancelled` ones too: someone stopped them, nothing failed.
 */
export async function isFirstSuccessAfterFailure(
  run: AutomationRun
): Promise<boolean> {
  const prev = await db.query.automationRuns.findFirst({
    where: and(
      eq(automationRuns.automationId, run.automationId),
      ne(automationRuns.id, run.id),
      settledRunStatusWhere(automationRuns.status),
      ne(automationRuns.status, "skipped"),
      ne(automationRuns.status, "cancelled"),
      lt(automationRuns.startedAt, run.startedAt)
    ),
    orderBy: desc(automationRuns.startedAt),
    columns: { status: true },
  });
  return !!prev && prev.status !== "completed";
}

// ── A run that did nothing ─────────────────────────────────────────────────────

/**
 * Step types that run and write nothing: the dry run's read-only ones, and a
 * delay (it only waited), but never a `loop`. The executor runs a loop's body
 * inside the loop step and then records the body's nodes `skipped`, so a loop
 * whose body wrote leaves no completed row of its own: the loop itself is
 * counted as an effect.
 */
const NO_EFFECT_STEP_TYPES: ReadonlySet<string> = new Set(
  [...READ_ONLY_NODE_TYPES, "delay"].filter((t) => t !== "loop")
);

/**
 * Did this run do nothing? True when every step it recorded was either not
 * reached (`skipped`) or ran as a step that writes nothing: it read, branched
 * and stopped. A step whose node the flow no longer has, or any other status,
 * counts as an effect, so an unclear run is still narrated.
 *
 * On the founder's pod (24 h to 21 Dec 2026, 01:45 UTC) 11,660 of 14,759 completed
 * runs were such runs, and run summaries were 14,883 of its 15,330 messages.
 */
export function ranWithoutEffect(
  steps: ReadonlyArray<Pick<AutomationStepRun, "nodeId" | "status">>,
  flowDefinition: unknown
): boolean {
  const nodes = (flowDefinition as { nodes?: unknown } | null | undefined)
    ?.nodes;
  const typeOf = new Map<string, string>();
  if (Array.isArray(nodes)) {
    for (const n of nodes as Array<{ id?: unknown; type?: unknown }>) {
      if (typeof n?.id === "string" && typeof n.type === "string") {
        typeOf.set(n.id, n.type);
      }
    }
  }
  return steps.every(
    (st) =>
      st.status === "skipped" ||
      (st.status === "completed" &&
        NO_EFFECT_STEP_TYPES.has(typeOf.get(st.nodeId) ?? ""))
  );
}

// ── The door ───────────────────────────────────────────────────────────────────

/**
 * Post the run-narration summary for a terminal run. Idempotent, non-throwing.
 * Self-loads the run, automation, and step rows; resolves the run channel; and
 * respects the automation's `narrationMode`.
 */
export async function postRunSummary(
  runId: string,
  opts: PostRunSummaryOptions = {}
): Promise<void> {
  try {
    const run = await db.query.automationRuns.findFirst({
      where: eq(automationRuns.id, runId),
    });
    if (!run) return;
    // Cheap short-circuit; the claim below is the real exactly-once guard.
    if (run.summaryMessageId) return;
    // Only narrate a TERMINAL run. The defensive-finalizer site calls us right
    // after a guarded UPDATE that is a no-op for a delay-suspended run (row stays
    // `running`) — never narrate that as a failure. The reaper always stamps the
    // row terminal before calling, so its `timeout` path still passes here.
    // `waiting_on_you` is not terminal either — it is parked on the person.
    if (isLiveRunStatus(run.status)) return;
    // A precondition-`skipped` run (Wave 4.V3) did no work and is not a failure —
    // narrate it quietly (the skipped run row itself is the record in the runs
    // UI); posting a chat summary would be noise, and classifying it below would
    // wrongly land it in the "failure" bucket.
    if (run.status === "skipped") return;

    const automation = await db.query.automations.findFirst({
      where: eq(automations.id, run.automationId),
    });
    if (!automation) return;

    // Classify the terminal event. The reaper's timeout stamps the row `failed`,
    // so the explicit `reason` — not the row status — decides the timeout class.
    const status: SummaryStatus =
      opts.reason === "timeout"
        ? "timeout"
        : run.status === "completed"
          ? "success"
          : run.status === "blocked_by_policy"
            ? "blocked"
            : "failure";
    // A policy-block, like a failure/timeout, still needs a human's eye — it posts
    // under the same `failures`/`changes` noise gates.
    const isFailureClass = status !== "success";

    // ── Noise control (3.N2) ──────────────────────────────────────────────
    const mode = resolveNarrationMode(automation.metadata);
    if (mode === "off") return;
    if (mode === "failures" && !isFailureClass) return;
    // Back to green: news in every mode, and said as such.
    const recovered =
      !isFailureClass && (await isFirstSuccessAfterFailure(run));
    if (mode === "changes" && !isFailureClass && !recovered) return;

    // Load step rows once — used for entity harvest, failure detail, and counts.
    const storedSteps = await db.query.automationStepRuns.findMany({
      where: eq(automationStepRuns.runId, runId),
      orderBy: (t, { asc }) => asc(t.startedAt),
    });

    // A success that did nothing is not news: no message (the run row and its
    // steps stay the record in the runs UI). Failures narrate, and so does a
    // recovery that did nothing: else the room's last word stays the failure. Classified against the flow that RAN (the run's snapshot).
    if (
      status === "success" &&
      !recovered &&
      ranWithoutEffect(
        storedSteps,
        (run.definitionSnapshot as { flowDefinition?: unknown } | null)
          ?.flowDefinition ?? automation.flowDefinition
      )
    ) {
      return;
    }

    // A subject's room and the channel that triggered it have their own readers,
    // who were not judged able to read the run's content: they get the reason
    // code, never an error text or a record's name. The rule's own feed is its
    // owner's (and who they named there).
    const shared =
      selectRunChannelBranch({
        routing: resolveResultRouting(automation.metadata),
        hasSubject: Boolean(run.subjectEntityId),
        triggerChannelId: (
          automation.triggerConfig as AutomationTriggerConfig | null
        )?.channelId,
      }).branch !== "automation_run_channel";
    const told = shared
      ? { run: withoutTexts(run), steps: storedSteps.map(withoutTexts) }
      : { run, steps: storedSteps };
    const { steps } = told;
    const content = renderSummary({
      automation,
      run: told.run,
      steps,
      status,
      recovered,
    }).trim();
    if (!content) return;

    // ── Exactly-once claim ────────────────────────────────────────────────
    // Resolve the channel and render BEFORE claiming so a late throw can't burn
    // the idempotency slot without a post. Only the DB insert + emit follow.
    const channelId = await resolveRunChannel(automation, run);

    const messageId = randomUUID();
    const messageHash = computeMessageHash(messageId, content);
    // Structured card payload for Room/Companion — plain content stays for
    // back-compat clients and feed search.
    const messageMetadata = buildSummaryCardMeta({
      automation,
      run: told.run,
      steps,
      status,
    });

    // Claim + insert in ONE transaction: a failed message insert must roll the
    // claim back, or the slot is burned forever with no message ever written
    // (nothing retries once summary_message_id is non-NULL).
    let claimedWon = false;
    await db.transaction(async (tx) => {
      // A run that held its steps is told ONCE per automation, not once per
      // delivery: each run row keeps the reason. The automation's row is
      // locked first, so two such runs ending together tell it once.
      if (
        run.status === "blocked_by_policy" &&
        run.errorMessage === UNVERIFIED_STEP_REASON
      ) {
        await tx
          .select({ id: automations.id })
          .from(automations)
          .where(eq(automations.id, automation.id))
          .for("no key update");
        const [told] = await tx
          .select({ id: automationRuns.id })
          .from(automationRuns)
          .where(
            and(
              eq(automationRuns.automationId, automation.id),
              eq(automationRuns.status, "blocked_by_policy"),
              eq(automationRuns.errorMessage, UNVERIFIED_STEP_REASON),
              isNotNull(automationRuns.summaryMessageId)
            )
          )
          .limit(1);
        if (told) return;
      }
      const claimed = await tx
        .update(automationRuns)
        .set({ summaryMessageId: messageId })
        .where(and(eq(automationRuns.id, runId), SUMMARY_MESSAGE_UNCLAIMED))
        .returning({ id: automationRuns.id });
      if (claimed.length === 0) return; // another site already narrated this run.
      claimedWon = true;

      await tx.insert(messages).values({
        id: messageId,
        channelId,
        role: MessageRole.SYSTEM,
        authorType: MessageAuthorType.BOT,
        messageCategory: MessageCategory.SYSTEM_NOTIFICATION,
        content,
        userId: automation.createdBy,
        previousHash: "",
        hash: messageHash,
        metadata: messageMetadata as (typeof messages.$inferInsert)["metadata"],
      });
    });
    if (!claimedWon) return;

    emitRealtimeEvent({
      event: EventNames.CHAT_MESSAGE,
      data: {
        threadId: channelId,
        message: {
          id: messageId,
          threadId: channelId,
          role: MessageRole.SYSTEM,
          authorType: MessageAuthorType.BOT,
          content,
          userId: automation.createdBy,
          timestamp: new Date(),
          previousHash: "",
          hash: messageHash,
          metadata: messageMetadata,
        },
        userId: automation.createdBy,
      },
      channelId,
      userId: automation.createdBy,
    });

    logger.info(
      { runId, automationId: automation.id, status, channelId, messageId },
      "Run summary posted"
    );
  } catch (err) {
    logger.warn({ err, runId }, "Failed to post run summary (non-fatal)");
  }
}
