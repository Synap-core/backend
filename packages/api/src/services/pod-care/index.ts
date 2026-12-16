/**
 * Pod care — the self-heal question card, producer side (decision 9c39c3b4,
 * variant B; slice one of the scope: disk only, remedies that can run now).
 *
 *   the pod health tick (`runPodHealthCheck`, every 2 min)
 *     → `runPodCare`: for each disk alert at warning or critical, ONE owed
 *       card for the pod OWNER (admins keep the bell notice), on one pod-care
 *       session of theirs (metadata `podCareFor`), kept up to date, never
 *       twinned; and the watcher: a running fix reads the host's answer and
 *       runs its next step, then ends done or failed;
 *     and, for a failure the pod cannot fix itself (a backup, a TimescaleDB
 *     job, the TimescaleDB extension: `notices.ts`), ONE notice card that
 *     says what failed and the steps that fix it, retired when it clears;
 *   the owner's answer (`slot_answered`)
 *     → `applyPodCareAnswer`: re-reads the stored answer, runs NOTHING unless
 *       the pod owner tapped it themselves, then asks the host for the
 *       remedy's first action (`requestHostAction`, one request at a time).
 *
 * "Not now" is the ask's refusal (`{ type: "declined" }`): the card asks
 * again only at the NEXT level (warning → critical) or in a new episode (the
 * alert cleared first). A finished fix settles its level the same way.
 *
 * Durable state: the session's `metadata.podCare` (per alert metric: level,
 * card, settled level, the run). Its writes and the host request happen
 * under the session row lock (`withCareLock`), so the tick and an answer
 * never both start a step. The card itself is a slot written through
 * `updateExpectedOutputsLocked` (keys, transitions).
 *
 * Nothing here throws to the tick or the reactor bus.
 */

import { createLogger } from "@synap-core/core";
import {
  and,
  db,
  drizzleSql,
  eq,
  focusSessions,
  inArray,
} from "@synap/database";
import { users } from "@synap/database/schema";
import { registerReactor, type Reactor } from "@synap/events";
import type { ExpectedOutput, SlotAnswer } from "@synap/playbooks";
import { OPEN_SESSION_STATUSES } from "@synap-core/types/focus-sessions";
import { isUuid } from "@synap-core/types/property-render";
import { askOptionKey } from "@synap-core/types/ask";
import { formatBytes } from "@synap-core/types/value-format";
import { deliverableOwedBy } from "@synap-core/types/units";
import { resolvePodOwnerUserId } from "../capabilities/pod-owner.js";
import { updateExpectedOutputsLocked } from "../focus-sessions/delegate-output.js";
import { fileAskList } from "../focus-sessions/file-ask-list.js";
import { reconcileOwedSince } from "../focus-sessions/update-session.js";
import {
  readHostActionsStatus,
  requestHostAction,
  type HostAction,
  type HostActionRefusal,
  type HostActionsStatus,
  type CleanRequest,
} from "../pod-health/clean-request.js";
import type { Evaluation } from "../pod-health/evaluate.js";
import type { HostReadingsRead } from "../pod-health/host-readings.js";
import {
  readStorageUsage,
  type StorageUsage,
} from "../pod-health/storage-usage.js";
import { podCareText, type PodCareCopyKey } from "./copy.js";
import {
  cardSignature,
  diskAsk,
  diskConditionsOf,
  diskWhy,
  levelAbove,
  offeredRemedies,
  type CareLevel,
  type DiskCondition,
} from "./plan.js";
import {
  noticeAsk,
  noticeConditionsOf,
  noticeSignature,
  type NoticeCondition,
} from "./notices.js";
import {
  declarationFor,
  POD_CARE_DECLARATIONS,
  type PodCareRemedy,
} from "./remedies.js";

const logger = createLogger({ module: "pod-care" });

/** The card's kind: the answer reactor matches on it. */
export const POD_CARE_SLOT_KIND = "pod_care_choice";
/**
 * A notice card's kind (an `act` ask: steps for the person). The answer
 * reactor does not match it: nothing runs on its answer.
 */
export const POD_CARE_NOTICE_KIND = "pod_care_notice";
/** The running fix's output (the agent's, never the person's). */
export const POD_CARE_RUN_KIND = "pod_care_run";
/** Marks the owner's pod-care session (value = the owner's id). */
export const POD_CARE_SESSION_KEY = "podCareFor";
const STATE_KEY = "podCare";
/** A step the host has not answered in this long has failed. */
export const POD_CARE_STEP_TIMEOUT_MIN = 30;

// ── Durable state ──────────────────────────────────────────────────────────

export interface CareRun {
  remedy: string;
  actions: HostAction[];
  /** The step running now (0-based). */
  step: number;
  /** The host request of that step; null = not accepted yet (host busy). */
  requestId: string | null;
  stepRequestedAt: string;
  /** Per finished step, what the host said it freed (null = not said). */
  freed: Array<number | null>;
  status: "running" | "done" | "failed";
  outputLabel: string;
  requestedBy: string;
}

export interface CareCondition {
  level: CareLevel;
  /** The latest card's label (open, or answered). */
  cardLabel: string | null;
  cardSignature: string | null;
  /** The answer already applied (its `answeredAt`): applied once. */
  appliedAnswerAt: string | null;
  /** "Not now", or a finished fix, at this level: ask again only above it. */
  settledAt: CareLevel | null;
  /** The open card is a retry: its why is this failure, kept as said. */
  failure: string | null;
  run: CareRun | null;
}

export interface CareState {
  version: 1;
  conditions: Record<string, CareCondition>;
}

function parseCareState(raw: unknown): CareState {
  const r = raw as Partial<CareState> | null;
  return r &&
    r.version === 1 &&
    r.conditions &&
    typeof r.conditions === "object"
    ? { version: 1, conditions: { ...r.conditions } }
    : { version: 1, conditions: {} };
}

// ── The slot writes a pass owes, applied after the state commits ──────────

type SlotOp =
  | { op: "file"; slot: ExpectedOutput }
  | { op: "refresh"; label: string; why: string; ask?: Record<string, unknown> }
  | { op: "retire"; label: string }
  | { op: "run"; label: string; why: string }
  | { op: "runDone"; label: string; doneLabel: string; why: string };

const isOpenCard = (o: ExpectedOutput) =>
  (o?.kind === POD_CARE_SLOT_KIND || o?.kind === POD_CARE_NOTICE_KIND) &&
  deliverableOwedBy(o) === "you" &&
  !o.answer &&
  !o.retiredAt;

function applySlotOps(
  current: ExpectedOutput[],
  ops: SlotOp[],
  now: Date
): ExpectedOutput[] | null {
  let next = [...current];
  let changed = false;
  for (const op of ops) {
    if (op.op === "file") {
      next.push(op.slot);
      changed = true;
      continue;
    }
    const i = next.findIndex((o) => o?.label === op.label);
    if (i < 0) continue;
    const o = next[i]!;
    if (op.op === "refresh") {
      // Only a card still open: an answer in flight is never rewritten.
      if (!isOpenCard(o)) continue;
      if (o.why === op.why && !op.ask) continue;
      next[i] = {
        ...o,
        why: op.why,
        ...(op.ask ? { ask: op.ask as unknown as ExpectedOutput["ask"] } : {}),
      };
    } else if (op.op === "retire") {
      if (
        o.retiredAt ||
        ((o.kind === POD_CARE_SLOT_KIND || o.kind === POD_CARE_NOTICE_KIND) &&
          !isOpenCard(o))
      )
        continue;
      next[i] = {
        ...o,
        retiredAt: now.toISOString(),
        retiredReason: "withdrawn",
      };
    } else if (op.op === "run") {
      if (o.why === op.why) continue;
      next[i] = { ...o, why: op.why };
    } else {
      // A claim the host's own report backs, never a person's sign-off.
      next[i] = { ...o, label: op.doneLabel, why: op.why, claimedDone: true };
    }
    changed = true;
  }
  if (!changed) return null;
  next = next.filter(Boolean);
  return next;
}

// ── Dependencies (injected in tests) ───────────────────────────────────────

export interface PodCareDeps {
  now(): Date;
  owner(): Promise<string | null>;
  request(input: {
    action: HostAction;
    requestedBy: string;
  }): Promise<
    | { ok: true; request: CleanRequest }
    | { ok: false; reason: HostActionRefusal }
  >;
  readHost(): Promise<HostActionsStatus>;
  /** Storage › What uses the disk's figures (`readStorageUsage`). */
  readStorage(): Promise<StorageUsage | null>;
}

export const defaultPodCareDeps: PodCareDeps = {
  now: () => new Date(),
  owner: resolvePodOwnerUserId,
  request: (input) => requestHostAction(input),
  readHost: () => readHostActionsStatus(),
  readStorage: () => readStorageUsage(),
};

// ── Session and lock ───────────────────────────────────────────────────────

async function openCareSession(ownerId: string): Promise<string | null> {
  const [row] = await db
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.userId, ownerId),
        inArray(focusSessions.status, [...OPEN_SESSION_STATUSES]),
        drizzleSql`${focusSessions.metadata}->>${POD_CARE_SESSION_KEY} = ${ownerId}`
      )
    )
    .limit(1);
  return row?.id ?? null;
}

async function createCareSession(ownerId: string): Promise<string> {
  const { createFocusSession } =
    await import("../focus-sessions/create-session.js");
  const res = await createFocusSession({
    userId: ownerId,
    title: podCareText("podCare.session.title"),
    goal: podCareText("podCare.session.goal"),
  });
  if (res.status !== "created" && res.status !== "deduped")
    throw new Error(
      `the pod-care session could not be created (${res.status})`
    );
  await db
    .update(focusSessions)
    .set({
      metadata: drizzleSql`coalesce(${focusSessions.metadata}, '{}'::jsonb) || ${JSON.stringify(
        { [POD_CARE_SESSION_KEY]: ownerId }
      )}::jsonb`,
    })
    .where(eq(focusSessions.id, res.session.id));
  return res.session.id;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

interface LockedSession {
  /** Reads under the lock go through this transaction, never `db`. */
  tx: Tx;
  userId: string;
  outputs: ExpectedOutput[];
  state: CareState;
}

/**
 * Runs `fn` with the session row locked and writes the state it returns.
 * The host request happens inside `fn`, so two passes never both start one.
 */
async function withCareLock<T>(
  sessionId: string,
  fn: (s: LockedSession) => Promise<{ state: CareState | null; result: T }>
): Promise<T | null> {
  return await db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        userId: focusSessions.userId,
        metadata: focusSessions.metadata,
        outputs: focusSessions.expectedOutputs,
      })
      .from(focusSessions)
      .where(eq(focusSessions.id, sessionId))
      .for("update");
    if (!row) return null;
    const meta = (row.metadata ?? {}) as Record<string, unknown>;
    const { state, result } = await fn({
      tx,
      userId: row.userId,
      outputs: Array.isArray(row.outputs)
        ? (row.outputs as ExpectedOutput[])
        : [],
      state: parseCareState(meta[STATE_KEY]),
    });
    if (state) {
      await tx
        .update(focusSessions)
        .set({
          metadata: drizzleSql`coalesce(${focusSessions.metadata}, '{}'::jsonb) || ${JSON.stringify(
            { [STATE_KEY]: state }
          )}::jsonb`,
        })
        .where(eq(focusSessions.id, sessionId));
    }
    return result;
  });
}

async function writeSlots(
  sessionId: string,
  ownerId: string,
  ops: SlotOp[],
  now: Date
): Promise<void> {
  if (ops.length === 0) return;
  const write: { before: ExpectedOutput[]; after: ExpectedOutput[] | null } = {
    before: [],
    after: null,
  };
  await updateExpectedOutputsLocked(sessionId, (current) => {
    write.before = current;
    const next = applySlotOps(current, ops, now);
    write.after = next && fileAskList(current, next, { door: "pod_care" });
    return write.after;
  });
  // A card nobody was watching for: the owner is told once. Keeping it
  // current is not news (`newlyOwedSlots` counts only a NEW card).
  if (write.after) {
    const { notifySessionNeedsYou } =
      await import("../focus-sessions/notify-needs-you.js");
    await notifySessionNeedsYou({
      sessionId,
      byAgent: true,
      recipientUserId: ownerId,
      reason: { kind: "slots", before: write.before, after: write.after },
    });
  }
}

// ── Card words ─────────────────────────────────────────────────────────────

function uniqueLabel(
  base: string,
  disk: string,
  outputs: ExpectedOutput[],
  again: PodCareCopyKey = "podCare.disk.labelAgain"
): string {
  const taken = new Set(outputs.map((o) => o?.label));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const l = podCareText(again, { disk, n });
    if (!taken.has(l)) return l;
  }
}

function cardSlot(p: {
  label: string;
  why: string;
  ask: Record<string, unknown>;
  now: Date;
  notice?: boolean;
}): ExpectedOutput {
  return reconcileOwedSince(
    {
      kind: p.notice ? POD_CARE_NOTICE_KIND : POD_CARE_SLOT_KIND,
      label: p.label,
      status: "pending",
      owner: "human",
      // A notice is a step only the person can take on the host.
      blockedReason: p.notice ? "capability" : "decision",
      why: p.why,
      unblocks: podCareText(
        p.notice ? "podCare.notice.unblocks" : "podCare.disk.unblocks"
      ),
      ask: p.ask as unknown as ExpectedOutput["ask"],
    } as ExpectedOutput,
    p.now
  ) as ExpectedOutput;
}

const actionWords = (a: HostAction) =>
  podCareText(`podCare.action.${a}` as PodCareCopyKey);

function runWhy(run: CareRun): string {
  const params = {
    step: run.step + 1,
    total: run.actions.length,
    action: actionWords(run.actions[run.step]!),
  };
  return run.requestId
    ? podCareText("podCare.run.step", params)
    : podCareText("podCare.run.waiting", params);
}

const REFUSAL_KEY: Record<HostActionRefusal, PodCareCopyKey> = {
  busy: "podCare.failed.busy",
  not_ready: "podCare.failed.not_ready",
  unavailable: "podCare.failed.unavailable",
  service_not_allowed: "podCare.failed.service_not_allowed",
};

/** The card filed again after a failure: the failure is its why. */
function retryCard(
  metric: string,
  c: CareCondition,
  failure: string,
  outputs: ExpectedOutput[],
  seen: ReturnType<typeof diskConditionsOf> | null,
  now: Date,
  /** The options the failed card offered, with the words they had. */
  previous?: ReadonlyArray<{
    label: string;
    value?: string;
    description?: string;
  }>
): { slot: ExpectedOutput; signature: string } | null {
  const decl = declarationFor(metric);
  const condition = seen?.conditions.find((x) => x.metric === metric);
  const disk = condition?.label ?? metric.slice(metric.indexOf(":") + 1);
  if (!decl) return null;
  const said = new Map(
    (previous ?? []).map((o) => [askOptionKey(o), o.description])
  );
  const offered =
    condition && seen?.facts
      ? offeredRemedies(condition, seen.facts, decl, now)
      : decl.remedies
          .filter((r) => !previous || said.has(r.key))
          .map((remedy) => ({
            remedy,
            estimate: null,
            description:
              said.get(remedy.key) ?? podCareText("podCare.option.unknown"),
          }))
          .sort(
            (a, b) =>
              Number(b.remedy.recommended) - Number(a.remedy.recommended)
          );
  if (offered.length === 0) return null;
  c.failure = failure;
  const label = uniqueLabel(
    podCareText("podCare.disk.labelRetry", { disk }),
    disk,
    outputs
  );
  return {
    slot: cardSlot({ label, why: failure, ask: diskAsk(offered), now }),
    signature: cardSignature(c.level, offered),
  };
}

// ── The watcher: a running fix, one step at a time ────────────────────────

async function advanceRun(
  metric: string,
  c: CareCondition,
  host: HostActionsStatus,
  deps: PodCareDeps,
  now: Date
): Promise<{ ops: SlotOp[]; failure: string | null }> {
  const run = c.run!;
  const action = run.actions[run.step]!;
  const fail = (failure: string) => {
    run.status = "failed";
    return {
      ops: [{ op: "retire" as const, label: run.outputLabel }],
      failure,
    };
  };
  const timedOut =
    now.getTime() - Date.parse(run.stepRequestedAt) >
    POD_CARE_STEP_TIMEOUT_MIN * 60_000;

  if (run.requestId === null) {
    // The host was busy with another action: ask again.
    const res = await deps.request({ action, requestedBy: run.requestedBy });
    if (res.ok) {
      run.requestId = res.request.id;
      run.stepRequestedAt = now.toISOString();
      return {
        ops: [{ op: "run", label: run.outputLabel, why: runWhy(run) }],
        failure: null,
      };
    }
    if (res.reason === "busy" && !timedOut) return { ops: [], failure: null };
    return fail(
      res.reason === "busy"
        ? podCareText("podCare.failed.timeout", {
            action: actionWords(action),
            minutes: POD_CARE_STEP_TIMEOUT_MIN,
          })
        : podCareText(REFUSAL_KEY[res.reason])
    );
  }

  const result =
    host.last.read === "ok" && host.last.result.id === run.requestId
      ? host.last.result
      : null;
  if (!result) {
    const waiting =
      host.pending?.id === run.requestId ||
      host.last.read === "unreadable" ||
      host.last.read === "not_ready";
    if (waiting && !timedOut) return { ops: [], failure: null };
    return fail(
      waiting
        ? podCareText("podCare.failed.timeout", {
            action: actionWords(action),
            minutes: POD_CARE_STEP_TIMEOUT_MIN,
          })
        : podCareText("podCare.failed.lost", { action: actionWords(action) })
    );
  }
  if (result.status !== "done") {
    // The host's own words, verbatim: a refused or failed step is a failed
    // fix, never "done".
    const detail = result.detail ?? podCareText("podCare.failed.noDetail");
    return fail(
      podCareText(
        result.status === "refused"
          ? "podCare.failed.refused"
          : "podCare.failed.failed",
        { action: actionWords(action), detail }
      )
    );
  }
  run.freed.push(result.freedBytes);
  if (run.step + 1 < run.actions.length) {
    // The next step only once the host answered this one: one at a time.
    run.step += 1;
    run.requestId = null;
    run.stepRequestedAt = now.toISOString();
    return advanceRun(metric, c, host, deps, now);
  }
  run.status = "done";
  c.settledAt = c.level;
  const known = run.freed.filter((f): f is number => f !== null);
  const total = known.reduce((a, b) => a + b, 0);
  const disk = metric.slice(metric.indexOf(":") + 1);
  const [doneLabel, why] =
    known.length === 0
      ? [
          podCareText("podCare.run.doneUnknownLabel", { disk }),
          podCareText("podCare.run.doneUnknownWhy"),
        ]
      : known.length < run.freed.length
        ? [
            podCareText("podCare.run.doneAtLeastLabel", {
              disk,
              freed: formatBytes(total),
            }),
            podCareText("podCare.run.doneAtLeastWhy"),
          ]
        : [
            podCareText("podCare.run.doneLabel", {
              disk,
              freed: formatBytes(total),
            }),
            podCareText("podCare.run.doneWhy"),
          ];
  return {
    ops: [{ op: "runDone", label: run.outputLabel, doneLabel, why }],
    failure: null,
  };
}

// ── The tick ───────────────────────────────────────────────────────────────

export interface PodCareReport {
  owner: string | null;
  sessionId: string | null;
  filed: string[];
  retired: string[];
  runs: Array<{ metric: string; status: CareRun["status"] }>;
  failed: Array<{ what: string; reason: string }>;
}

/**
 * The tick's pass: watch the running fixes, then keep one card per alerting
 * disk current. `read` is the evaluation the tick just made.
 */
export async function runPodCare(
  read: { evaluation: Evaluation; host: HostReadingsRead },
  deps: PodCareDeps = defaultPodCareDeps
): Promise<PodCareReport> {
  const report: PodCareReport = {
    owner: null,
    sessionId: null,
    filed: [],
    retired: [],
    runs: [],
    failed: [],
  };
  try {
    const now = deps.now();
    const owner = await deps.owner();
    report.owner = owner;
    if (!owner) return report;
    const seen = diskConditionsOf(read);
    const facts = seen.facts;
    const notices = noticeConditionsOf(read.evaluation, now);
    const needsCard = (c: DiskCondition) =>
      facts !== null &&
      c.level !== "ok" &&
      offeredRemedies(c, facts, declarationFor(c.metric)!, now).length > 0;

    let sessionId = await openCareSession(owner);
    if (!sessionId) {
      if (
        !seen.conditions.some(needsCard) &&
        !notices.some((n) => n.level !== "ok" && n.card)
      )
        return report;
      sessionId = await createCareSession(owner);
    }
    report.sessionId = sessionId;
    const host = await deps.readHost();
    // What uses each disk (Storage's figures): the why names the biggest. A
    // failed read says "not measured", never stops the pass.
    const storage = facts ? await deps.readStorage().catch(() => null) : null;

    const ops = await withCareLock(sessionId, async (s) => {
      const state = s.state;
      const out: SlotOp[] = [];
      // 1. Running fixes.
      for (const [metric, c] of Object.entries(state.conditions)) {
        if (c.run?.status !== "running") continue;
        const step = await advanceRun(metric, c, host, deps, now);
        out.push(...step.ops);
        report.runs.push({ metric, status: c.run.status });
        if (step.failure) {
          const retry = retryCard(
            metric,
            c,
            step.failure,
            s.outputs,
            seen,
            now
          );
          if (retry) {
            out.push({ op: "file", slot: retry.slot });
            c.cardLabel = retry.slot.label;
            c.cardSignature = retry.signature;
            report.filed.push(retry.slot.label);
          }
        }
      }
      // 2. Cards. Unbelievable readings move no card.
      if (facts) {
        // The stored slots plus those this pass filed (a retry above).
        const slotsSoFar = (): ExpectedOutput[] => [
          ...s.outputs,
          ...out.flatMap((o) => (o.op === "file" ? [o.slot] : [])),
        ];
        for (const cond of seen.conditions) {
          const c = state.conditions[cond.metric];
          const open =
            c?.cardLabel != null &&
            slotsSoFar().some((o) => o?.label === c.cardLabel && isOpenCard(o));
          if (cond.level === "ok") {
            if (!c) continue;
            if (open) {
              out.push({ op: "retire", label: c.cardLabel! });
              report.retired.push(c.cardLabel!);
            }
            // A new episode starts clean; a fix still running finishes first.
            if (c.run?.status !== "running")
              delete state.conditions[cond.metric];
            continue;
          }
          const level = cond.level;
          if (c?.run?.status === "running") {
            c.level = level;
            continue;
          }
          const decl = declarationFor(cond.metric)!;
          const offered = offeredRemedies(cond, facts, decl, now);
          const why = c?.failure ?? diskWhy(cond, storage);
          if (open) {
            const signature = cardSignature(level, offered);
            if (offered.length === 0) {
              out.push({ op: "retire", label: c!.cardLabel! });
              report.retired.push(c!.cardLabel!);
              c!.cardLabel = null;
            } else if (signature !== c!.cardSignature) {
              // The SAME card, kept current: never a second one.
              out.push({
                op: "refresh",
                label: c!.cardLabel!,
                why,
                ask: diskAsk(offered),
              });
              c!.cardSignature = signature;
            } else {
              out.push({ op: "refresh", label: c!.cardLabel!, why });
            }
            c!.level = level;
            continue;
          }
          // No open card: ask unless this level was already settled.
          if (c && c.settledAt && !levelAbove(level, c.settledAt)) {
            c.level = level;
            continue;
          }
          if (offered.length === 0) continue;
          const label = uniqueLabel(
            podCareText("podCare.disk.label", { disk: cond.label }),
            cond.label,
            slotsSoFar()
          );
          out.push({
            op: "file",
            slot: cardSlot({
              label,
              why: diskWhy(cond, storage),
              ask: diskAsk(offered),
              now,
            }),
          });
          report.filed.push(label);
          state.conditions[cond.metric] = {
            level,
            cardLabel: label,
            cardSignature: cardSignature(level, offered),
            appliedAnswerAt: null,
            settledAt: c?.settledAt ?? null,
            failure: null,
            run: c?.run ?? null,
          };
        }
      }
      // 3. Notices: one card per failure the pod cannot fix itself.
      out.push(...noticeOps(state, notices, s.outputs, report, now));
      return { state, result: out };
    });
    await writeSlots(sessionId, owner, ops ?? [], now);
  } catch (err) {
    logger.error(
      { err },
      "Pod care pass FAILED — nothing more was filed or run"
    );
    report.failed.push({
      what: "pass",
      reason: err instanceof Error ? err.message : String(err),
    });
  }
  if (
    report.filed.length ||
    report.retired.length ||
    report.runs.length ||
    report.failed.length
  )
    logger.info(report, "Pod care");
  return report;
}

/**
 * The notice cards of one pass, kept like the disk cards: one per condition,
 * never twinned; its words refreshed while it is open; retired when the alert
 * clears. A card the owner answered ("done") or that was withdrawn while the
 * failure goes on settles its level: it asks again only at a HIGHER level or
 * in a new episode (the alert cleared first), never every tick.
 */
function noticeOps(
  state: CareState,
  notices: NoticeCondition[],
  outputs: ExpectedOutput[],
  report: PodCareReport,
  now: Date
): SlotOp[] {
  const out: SlotOp[] = [];
  const slots = (): ExpectedOutput[] => [
    ...outputs,
    ...out.flatMap((o) => (o.op === "file" ? [o.slot] : [])),
  ];
  for (const n of notices) {
    const c = state.conditions[n.metric];
    const open =
      c?.cardLabel != null &&
      slots().some((o) => o?.label === c.cardLabel && isOpenCard(o));
    if (n.level === "ok") {
      if (!c) continue;
      if (open) {
        out.push({ op: "retire", label: c.cardLabel! });
        report.retired.push(c.cardLabel!);
      }
      delete state.conditions[n.metric];
      continue;
    }
    if (open) {
      // Unread this time (n.card null): the card stays as it is.
      if (n.card) {
        const signature = noticeSignature(n.level, n.card.steps);
        out.push({
          op: "refresh",
          label: c!.cardLabel!,
          why: n.card.why,
          ...(signature !== c!.cardSignature
            ? { ask: noticeAsk(n.card.steps) }
            : {}),
        });
        c!.cardSignature = signature;
      }
      c!.level = n.level;
      continue;
    }
    // Its card was answered or withdrawn while the failure goes on: settled.
    // (A card that is not there at all, a write that never landed, is filed
    // again below.)
    if (
      c?.cardLabel &&
      !c.settledAt &&
      slots().some((o) => o?.label === c.cardLabel)
    )
      c.settledAt = c.level;
    if (c?.settledAt && !levelAbove(n.level, c.settledAt)) {
      c.level = n.level;
      continue;
    }
    if (!n.card) continue;
    const label = uniqueNoticeLabel(n.card.label, slots());
    out.push({
      op: "file",
      slot: cardSlot({
        label,
        why: n.card.why,
        ask: noticeAsk(n.card.steps),
        now,
        notice: true,
      }),
    });
    report.filed.push(label);
    state.conditions[n.metric] = {
      level: n.level,
      cardLabel: label,
      cardSignature: noticeSignature(n.level, n.card.steps),
      appliedAnswerAt: null,
      settledAt: c?.settledAt ?? null,
      failure: null,
      run: null,
    };
  }
  return out;
}

function uniqueNoticeLabel(base: string, outputs: ExpectedOutput[]): string {
  const taken = new Set(outputs.map((o) => o?.label));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const l = podCareText("podCare.notice.labelAgain", { label: base, n });
    if (!taken.has(l)) return l;
  }
}

// ── The answer ─────────────────────────────────────────────────────────────

export type PodCareAnswerOutcome =
  | { ran: true; metric: string; remedy: string; requestId: string | null }
  | {
      ran: false;
      reason:
        | "no_session"
        | "no_answer"
        | "not_the_owner"
        | "agent"
        | "relayed"
        | "already_applied"
        | "unknown_card"
        | "not_now"
        | "not_offered"
        | "another_fix_running"
        | "host_refused";
    };

/**
 * Applies the owner's answer to a card. The STORED answer is the source of
 * truth, never the event's payload: it must be the pod owner's own tap (not
 * an admin, not another member, not an agent, not a relay waiting for their
 * tap), on a card this producer filed, picking an option the card offered.
 * Anything else runs nothing.
 */
export async function applyPodCareAnswer(
  p: { sessionId: string; expectedLabel: string },
  deps: PodCareDeps = defaultPodCareDeps
): Promise<PodCareAnswerOutcome> {
  if (!isUuid(p.sessionId)) return { ran: false, reason: "no_session" };
  const now = deps.now();
  const owner = await deps.owner();
  const res = await withCareLock<{
    outcome: PodCareAnswerOutcome;
    ops: SlotOp[];
    ownerId: string;
  }>(p.sessionId, async (s) => {
    const done = (
      outcome: PodCareAnswerOutcome,
      ops: SlotOp[] = [],
      state: CareState | null = null
    ) => ({
      state,
      result: { outcome, ops, ownerId: s.userId },
    });
    const slot = s.outputs.find(
      (o) => o?.label === p.expectedLabel && o.kind === POD_CARE_SLOT_KIND
    );
    const answer = slot?.answer as SlotAnswer | undefined;
    if (!slot || !answer) return done({ ran: false, reason: "no_answer" });
    const by = answer.answeredBy;
    if (!owner || !isUuid(by) || by !== owner || s.userId !== owner)
      return done({ ran: false, reason: "not_the_owner" });
    if (answer.via === "relayed")
      return done({ ran: false, reason: "relayed" });
    const [who] = await s.tx
      .select({ userType: users.userType })
      .from(users)
      .where(eq(users.id, by))
      .limit(1);
    if (!who || who.userType === "agent")
      return done({ ran: false, reason: "agent" });

    const state = s.state;
    const entry = Object.entries(state.conditions).find(
      ([, c]) => c.cardLabel === slot.label
    );
    if (!entry) return done({ ran: false, reason: "unknown_card" });
    const [metric, c] = entry;
    if (c.appliedAnswerAt === answer.answeredAt)
      return done({ ran: false, reason: "already_applied" });
    c.appliedAnswerAt = answer.answeredAt;

    const value = answer.value as
      { type?: string; chip?: { label: string; value?: string } } | undefined;
    if (value?.type === "declined") {
      c.settledAt = c.level;
      return done({ ran: false, reason: "not_now" }, [], state);
    }
    const key =
      value?.type === "chip" && value.chip ? askOptionKey(value.chip) : null;
    const snapshot = answer.askSnapshot as
      | {
          options?: Array<{
            label: string;
            value?: string;
            description?: string;
          }>;
        }
      | undefined;
    const offered = (snapshot?.options ?? []).map((o) => askOptionKey(o));
    const remedy: PodCareRemedy | undefined =
      key && offered.includes(key)
        ? declarationFor(metric, POD_CARE_DECLARATIONS)?.remedies.find(
            (r) => r.key === key
          )
        : undefined;
    if (!remedy) return done({ ran: false, reason: "not_offered" }, [], state);

    const disk = metric.slice(metric.indexOf(":") + 1);
    const failWith = (
      failure: string,
      reason: "another_fix_running" | "host_refused"
    ) => {
      const retry = retryCard(
        metric,
        c,
        failure,
        s.outputs,
        null,
        now,
        snapshot?.options
      );
      const ops: SlotOp[] = [];
      if (retry) {
        ops.push({ op: "file", slot: retry.slot });
        c.cardLabel = retry.slot.label;
        c.cardSignature = retry.signature;
      }
      return done({ ran: false, reason }, ops, state);
    };
    // One fix at a time on the pod: the host takes one request at a time,
    // and two interleaved sequences would read each other's answers.
    if (
      Object.values(state.conditions).some((x) => x.run?.status === "running")
    )
      return failWith(
        podCareText("podCare.failed.busy"),
        "another_fix_running"
      );

    const action = remedy.actions[0]!;
    const req = await deps.request({ action, requestedBy: by });
    if (!req.ok && req.reason !== "busy")
      return failWith(podCareText(REFUSAL_KEY[req.reason]), "host_refused");
    const outputLabel = uniqueLabel(
      podCareText("podCare.run.label", { disk }),
      disk,
      s.outputs,
      "podCare.run.labelAgain"
    );
    c.failure = null;
    c.run = {
      remedy: remedy.key,
      actions: [...remedy.actions],
      step: 0,
      requestId: req.ok ? req.request.id : null,
      stepRequestedAt: now.toISOString(),
      freed: [],
      status: "running",
      outputLabel,
      requestedBy: by,
    };
    const runSlot: ExpectedOutput = {
      kind: POD_CARE_RUN_KIND,
      label: outputLabel,
      owner: "agent",
      status: "pending",
      why: runWhy(c.run),
    };
    return done(
      { ran: true, metric, remedy: remedy.key, requestId: c.run.requestId },
      [{ op: "file", slot: runSlot }],
      state
    );
  });
  if (!res) return { ran: false, reason: "no_session" };
  await writeSlots(p.sessionId, res.ownerId, res.ops, now);
  return res.outcome;
}

export const podCareAnswerReactor: Reactor = {
  id: "pod-care-answer",
  match: (payload) =>
    payload.subjectType === "focus_session" &&
    payload.action === "slot_answered" &&
    payload.data?.kind === POD_CARE_SLOT_KIND,
  async handler(payload) {
    const label = payload.data?.expectedLabel;
    if (typeof label !== "string" || !payload.subjectId) return;
    try {
      const outcome = await applyPodCareAnswer({
        sessionId: payload.subjectId,
        expectedLabel: label,
      });
      logger.info(
        { sessionId: payload.subjectId, ...outcome },
        "Pod care answer"
      );
    } catch (err) {
      logger.error(
        { err, sessionId: payload.subjectId },
        "Applying the pod care answer FAILED — nothing ran; the answer is recorded"
      );
    }
  },
};

let registered = false;

/** Register the answer reactor. Called once at API boot. */
export function registerPodCareAnswerReactor(): void {
  if (registered) return;
  registered = true;
  registerReactor(podCareAnswerReactor);
}
