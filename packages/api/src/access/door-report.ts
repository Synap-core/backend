/**
 * REPORT MODE of the decision point ("one decision point", step 2): at the
 * outermost door that declares a rule, compute what `decideDoor` would answer,
 * let the door do what it does today, and count the two together ("would
 * refuse, but went through").
 *
 * IT REFUSES NOTHING: `reportDoor` always runs the door and returns its own
 * result, whatever the verdict, and a failure in here is counted or dropped,
 * never thrown.
 *
 * Seams: app actions ({@link doorReportMiddleware}), Hub routes
 * (`routers/hub-protocol/_middleware/door-report.ts`), AI tools
 * (`routers/mcp/door-report.ts`) and automation output steps
 * (`step-door-report.ts`).
 *
 * WHAT IS KEPT, and where: counts per door, verdict, reason, kind of caller and
 * outcome, plus a few samples a day per door and reason, IDS ONLY. They are
 * summed in memory and written every {@link FLUSH_MS} as ONE row of
 * `health_snapshots` (metric {@link DOOR_REPORT_KEY}): each row holds what this
 * process counted since its last one, so a period is the SUM of its rows. That
 * table keeps every row 14 days, then one a day.
 *
 * NOT COUNTED: a door with no written rule, a caller not signed in, and an
 * action called inside the server (`createCaller` from a Hub route or an AI
 * tool): the door that built that call is the one to judge.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { createLogger } from "@synap-core/core";
import {
  db,
  getDelegatedTurnAgent,
  getRequestGrant,
  healthSnapshots,
  podSettings,
  runWithWriteSessionLedger,
} from "@synap/database";
import { APP_PERSON_KEY_TYPE } from "@synap/database/schema";
import { isUuid } from "@synap-core/types/property-render";
import { calendarDayIn } from "@synap-core/types/time";
import { TRPCError } from "@trpc/server";
import { t } from "../init-trpc.js";
import {
  isCodedRefusal,
  isSynapLikeError,
  statusCodeToTRPCCode,
} from "../utils/error-mappers.js";
import type {
  DoorCaller,
  DoorCallerKind,
  DoorDecision,
} from "./decide-door.js";
import type { DoorRule } from "./door-rule.js";
import { isServedRequest } from "./guest-containment.js";

const logger = createLogger({ module: "door-report" });

export const DOOR_REPORT_KEY = "doors.report";
export const FLUSH_MS = 15 * 60_000;
/** A decision slower than this is given up: a door never waits longer for it. */
export const DECIDE_TIMEOUT_MS = 2_000;
const SETTING_TTL_MS = 60_000;

/** What the door really did. */
export type DoorOutcome =
  "went through" | "became a request" | "refused" | "not found" | "failed";

export interface ReportedDoor {
  kind: "app action" | "hub route" | "ai tool" | "automation step";
  /** As `docs/reference/doors.json` names it. */
  name: string;
  rule: DoorRule;
}

// ── Counting ────────────────────────────────────────────────────────────────

/** Ids only: never an input, a title or a field's value. */
export interface DoorSample {
  at: string;
  door: string;
  verdict: string;
  reason: string;
  outcome: DoorOutcome;
  userId: string | null;
  agentUserId: string | null;
  rowIds: string[];
}

const MAX_TUPLES = 2_000;
const MAX_SAMPLES_A_DAY = 500;
export const SAMPLES_PER_DOOR_AND_REASON = 3;
const MAX_SAMPLED_ROWS = 3;

const idOf = (v: string | null | undefined) => (isUuid(v) ? v : null);

export interface DoorReportBatch {
  since: Date;
  calls: number;
  /** Calls a verdict of "refuse" let through (or filed as a request). */
  refusedButDone: number;
  /** `kind|door|verdict|reason|caller|outcome` → calls. */
  counts: Record<string, number>;
  samples: DoorSample[];
  /** Time spent deciding, which the doors waited for. */
  decideMs: { total: number; max: number };
  /** Calls not counted: too many distinct tuples since the last write. */
  dropped: number;
}

export class DoorReportCounter {
  private batch = emptyBatch();
  private tuples = 0;
  private day = "";
  private sampled = new Map<string, number>();
  private sampledToday = 0;

  record(
    door: Pick<ReportedDoor, "kind" | "name">,
    caller: DoorCaller,
    decision: DoorDecision,
    outcome: DoorOutcome,
    ms: number,
    at = new Date()
  ): void {
    const b = this.batch;
    const { verdict, reason } = decision;
    const name = `${door.kind}|${door.name}`;
    const key = [name, verdict, reason, caller.kind, outcome].join("|");
    if (!(key in b.counts)) {
      if (this.tuples >= MAX_TUPLES) {
        b.dropped += 1;
        return;
      }
      this.tuples += 1;
      b.counts[key] = 0;
    }
    b.counts[key]! += 1;
    b.calls += 1;
    b.decideMs.total += ms;
    b.decideMs.max = Math.max(b.decideMs.max, ms);
    const done = outcome === "went through" || outcome === "became a request";
    if (verdict === "refuse" && done) b.refusedButDone += 1;
    // Worth a look: anything but "go ahead, and it did".
    if (verdict === "go ahead" && done) return;

    const day = calendarDayIn(at.getTime(), "UTC");
    if (day !== this.day) {
      this.day = day;
      this.sampled.clear();
      this.sampledToday = 0;
    }
    const slot = `${name}|${reason}`;
    const taken = this.sampled.get(slot) ?? 0;
    if (
      taken >= SAMPLES_PER_DOOR_AND_REASON ||
      this.sampledToday >= MAX_SAMPLES_A_DAY
    )
      return;
    this.sampled.set(slot, taken + 1);
    this.sampledToday += 1;
    b.samples.push({
      at: at.toISOString(),
      door: name,
      verdict,
      reason,
      outcome,
      userId: idOf(caller.userId),
      agentUserId: idOf(caller.agentUserId),
      rowIds: (decision.rows ?? [])
        .filter((r) => r.verdict === verdict)
        .slice(0, MAX_SAMPLED_ROWS)
        .map((r) => r.id)
        .filter(isUuid),
    });
  }

  /** What was counted since the last drain, or null for nothing. */
  drain(): DoorReportBatch | null {
    const out = this.batch;
    if (out.calls === 0 && out.dropped === 0) return null;
    this.batch = emptyBatch();
    this.tuples = 0;
    return out;
  }

  /** Put a batch back (its write failed), beside what was counted since. */
  restore(old: DoorReportBatch): void {
    const now = this.batch;
    for (const [key, n] of Object.entries(now.counts))
      old.counts[key] = (old.counts[key] ?? 0) + n;
    old.calls += now.calls;
    old.refusedButDone += now.refusedButDone;
    old.dropped += now.dropped;
    old.samples = [...old.samples, ...now.samples].slice(0, MAX_SAMPLES_A_DAY);
    old.decideMs.total += now.decideMs.total;
    old.decideMs.max = Math.max(old.decideMs.max, now.decideMs.max);
    this.batch = old;
    this.tuples = Object.keys(old.counts).length;
  }
}

function emptyBatch(): DoorReportBatch {
  return {
    since: new Date(),
    calls: 0,
    refusedButDone: 0,
    counts: {},
    samples: [],
    decideMs: { total: 0, max: 0 },
    dropped: 0,
  };
}

/** A batch as its `health_snapshots` row. */
async function writeBatch(b: DoorReportBatch): Promise<void> {
  await db.insert(healthSnapshots).values({
    metricKey: DOOR_REPORT_KEY,
    section: "doors",
    value: b.refusedButDone,
    numerator: b.refusedButDone,
    denominator: b.calls,
    exact: b.dropped === 0,
    mark: "neutral",
    reason: `${b.refusedButDone} of ${b.calls} calls would be refused by their door's rule, and were done or filed.`,
    detail: {
      since: b.since.toISOString(),
      breakdown: b.counts,
      sample: b.samples,
      decideMs: b.decideMs,
      dropped: b.dropped,
    },
  });
}

/** The process's counter: written on a timer, and on shutdown (apps/api). */
export function createDoorReport(
  write: (b: DoorReportBatch) => Promise<void> = writeBatch
) {
  const counter = new DoorReportCounter();
  let timer: ReturnType<typeof setInterval> | undefined;
  let writing: Promise<void> | undefined;

  const flushNow = async (): Promise<void> => {
    while (writing) await writing;
    const batch = counter.drain();
    if (!batch) return;
    writing = write(batch)
      .catch((err: unknown) => {
        counter.restore(batch);
        logger.error({ err }, "door report not written; kept for the next one");
      })
      .finally(() => {
        writing = undefined;
      });
    await writing;
  };

  return {
    record(...args: Parameters<DoorReportCounter["record"]>): void {
      counter.record(...args);
      if (timer) return;
      timer = setInterval(() => void flushNow(), FLUSH_MS);
      timer.unref?.();
    },
    flushNow,
    stop(): void {
      if (timer) clearInterval(timer);
      timer = undefined;
    },
  };
}

export const doorReport = createDoorReport();

// ── The setting ─────────────────────────────────────────────────────────────

let setting: { at: number; on: Promise<boolean> } | null = null;

/** Drop the kept setting (tests). */
export function forgetDoorReportSetting(): void {
  setting = null;
}

/** `pod_settings.settings.doorReport`, read at most once a minute. Off when it cannot be read. */
function reportIsOn(): Promise<boolean> {
  if (!setting || Date.now() - setting.at >= SETTING_TTL_MS) {
    const read = async () => {
      const [pod] = await db
        .select({ settings: podSettings.settings })
        .from(podSettings)
        .orderBy(podSettings.createdAt)
        .limit(1);
      return pod?.settings?.doorReport?.enabled !== false;
    };
    setting = { at: Date.now(), on: read().catch(() => false) };
  }
  return setting.on;
}

// ── The seam ────────────────────────────────────────────────────────────────

/** Entered by the outermost door with a rule: the ones inside it inherit. */
const insideDoor = new AsyncLocalStorage<true>();

/** What a transport knows of its caller. */
export interface DoorCallerFacts {
  userId: string;
  agentUserId?: string | null;
  apiKeyId?: string | null;
  keyType?: string | null;
  keyWorkspaceId?: string | null;
  sessionId?: string | null;
  /** Automation steps only: {@link DoorCaller.asksFirst}. */
  asksFirst?: boolean;
}

/** The caller as `decideDoor` reads it: these facts and the request's grant. */
export function doorCallerOf(facts: DoorCallerFacts): DoorCaller {
  const agentUserId =
    facts.agentUserId ?? getDelegatedTurnAgent()?.agentUserId ?? undefined;
  const grant = getRequestGrant() ?? null;
  const keyed = !!facts.keyType || !!facts.apiKeyId;
  const kind: DoorCallerKind = agentUserId
    ? "agent"
    : facts.userId === "system" || facts.keyType === "is_internal"
      ? "system"
      : facts.keyType === APP_PERSON_KEY_TYPE || grant?.clientId
        ? "app"
        : keyed
          ? "key"
          : "person";
  return {
    kind,
    userId: facts.userId,
    agentUserId,
    grant,
    ...(keyed
      ? {
          key: {
            userId: agentUserId ?? facts.userId,
            workspaceId: facts.keyWorkspaceId ?? null,
          },
        }
      : {}),
    sessionId: facts.sessionId ?? null,
    ...(facts.asksFirst ? { asksFirst: true } : {}),
  };
}

async function decideInTime(
  caller: DoorCaller,
  rule: DoorRule,
  readInput: () => Promise<unknown>
): Promise<DoorDecision> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<DoorDecision>((resolve) => {
    timer = setTimeout(
      () => resolve({ verdict: "unknown", reason: "timed_out" }),
      DECIDE_TIMEOUT_MS
    );
  });
  const decided = async (): Promise<DoorDecision> => {
    const { decideDoor } = await import("./decide-door.js");
    return decideDoor(caller, rule, await readInput());
  };
  try {
    return await Promise.race([
      decided().catch((): DoorDecision => ({
        verdict: "unknown",
        reason: "reader_failed",
      })),
      late,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Run a door, and count what its rule would have answered. The answer is read
 * BEFORE the door runs: it is about the record as stored, which the door may
 * change or delete.
 */
export async function reportDoor<T>(
  door: ReportedDoor,
  facts: DoorCallerFacts,
  readInput: () => Promise<unknown>,
  run: () => Promise<T>,
  outcomeOf: (result: T) => DoorOutcome
): Promise<T> {
  if (insideDoor.getStore() || !(await reportIsOn())) return run();
  const caller = doorCallerOf(facts);
  const started = performance.now();
  const decision = await decideInTime(caller, door.rule, readInput);
  const ms = performance.now() - started;

  const { ledger, result } = insideDoor.run(true, () =>
    runWithWriteSessionLedger(run)
  );
  const done = await result;
  try {
    const outcome = outcomeOf(done);
    doorReport.record(
      door,
      caller,
      decision,
      outcome === "went through" && ledger.proposals.length > 0
        ? "became a request"
        : outcome,
      ms
    );
  } catch (err) {
    logger.warn({ err, door: door.name }, "door report: a call not counted");
  }
  return done;
}

// ── What an error was ───────────────────────────────────────────────────────

/**
 * The code an error reaches its caller with. An action's is read inside
 * `errorCatchingMiddleware`, where a service's refusal is still wrapped; an AI
 * tool's may be the service's own.
 */
function codeOf(error: unknown): TRPCError["code"] {
  if (error instanceof TRPCError && error.code !== "INTERNAL_SERVER_ERROR")
    return error.code;
  const own = error instanceof TRPCError ? error.cause : error;
  if (isSynapLikeError(own)) return statusCodeToTRPCCode(own.statusCode);
  return isCodedRefusal(own) ? own.code : "INTERNAL_SERVER_ERROR";
}

const OUTCOME_OF_CODE: Partial<Record<string, DoorOutcome>> = {
  FORBIDDEN: "refused",
  UNAUTHORIZED: "refused",
  NOT_FOUND: "not found",
} satisfies Partial<Record<TRPCError["code"], DoorOutcome>>;

export const outcomeOfCode = (code: string): DoorOutcome =>
  OUTCOME_OF_CODE[code] ?? "failed";

export const outcomeOfError = (error: unknown): DoorOutcome =>
  outcomeOfCode(codeOf(error));

// ── App actions ─────────────────────────────────────────────────────────────

/**
 * tRPC middleware, beside `podAccessReportMiddleware`: an action served over
 * HTTP that declares a rule (`.meta(doorMeta(…))`). Any other costs nothing.
 */
export const doorReportMiddleware = t.middleware((opts) => {
  const rule = (opts.meta as { door?: DoorRule } | undefined)?.door;
  const { ctx } = opts;
  if (!rule || !ctx.authenticated || !ctx.userId || !isServedRequest(ctx.req))
    return opts.next();
  const key = ctx as unknown as Pick<
    DoorCallerFacts,
    "apiKeyId" | "keyType" | "keyWorkspaceId"
  >;
  return reportDoor(
    { kind: "app action", name: opts.path, rule },
    {
      userId: ctx.userId,
      agentUserId: ctx.agentUserId,
      apiKeyId: key.apiKeyId,
      keyType: key.keyType,
      keyWorkspaceId: key.keyWorkspaceId,
      sessionId: ctx.sessionId,
    },
    () => opts.getRawInput(),
    () => opts.next(),
    (result) => (result.ok ? "went through" : outcomeOfError(result.error))
  );
});
