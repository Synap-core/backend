/**
 * `measure.check`'s READ: run one cell-bridge read op server-side, through the
 * SAME tRPC procedure each page host maps it to (pod-admin
 * `html-bridge-reads.ts`, the desktop's Hub REST twins), and compare the one
 * number it yields with the criterion's bar. Never a second query engine.
 *
 * WHO READS: `ctx.userId` in a person context (no agent, not the hub door),
 * exactly like `lens.page`. In an evaluation that is the session OWNER
 * (`evaluate.ts` passes the owner as the run's user), so a measure sees what
 * the owner sees and never more. THE SPACE is the run's (`ctx.workspaceId`:
 * the session's), stamped here; a measure's params never carry it
 * (`pickBridgeParams` drops it). A pod-wide run reads the owner's floor.
 *
 * A check that names a GOAL (`trackId`) has no space: it reads the goal's
 * project across every space the owner may read. A run sits in the project's
 * home space while the records live in their kinds' spaces, so the run's space
 * counted 0 there: "two invoices are paid" never passed, "none is overdue"
 * always did. When the project holds things the owner may not read and they
 * could turn the result around, the check is refused: unmeasured, never met.
 *
 * Every refusal is a thrown error, so the evaluator records the criterion as
 * UNMEASURED with the reason, never as a failure (`capabilityVerdict`).
 */

import { TRPCError } from "@trpc/server";
import { db } from "@synap/database";
import {
  TIME_READ_CAPS,
  pickBridgeParams,
} from "@synap-core/types/cell-bridge";
import type { Context } from "../../context.js";
import type { BuiltinVerbContext } from "./builtin-verbs.js";
import {
  LATE_NAMES_MAX,
  MEASURE_CHECK_VERB,
  compareMeasure,
  measureCheckParams,
  measureValue,
  moreCouldChange,
  type MeasureDetail,
  type MeasureOp,
} from "./measure-check.js";

type Params = Record<string, string | number | boolean>;

const str = (v: unknown): string | undefined =>
  typeof v === "string" ? v : undefined;
const bool = (v: unknown): boolean | undefined =>
  typeof v === "boolean" ? v : undefined;
function int(v: unknown, min: number, max: number): number | undefined {
  if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
  return Math.min(max, Math.max(min, Math.trunc(v)));
}
function defined<T extends Record<string, unknown>>(input: T): T {
  return Object.fromEntries(
    Object.entries(input).filter(([, v]) => v !== undefined)
  ) as T;
}

/** The read ran and no number can be trusted from it: never a failed read. */
export class NotMeasurable extends Error {}

/** What a pod read refuses BY NAME. tRPC wraps a plain failure in another code. */
const REFUSED: ReadonlySet<TRPCError["code"]> = new Set([
  "BAD_REQUEST",
  "FORBIDDEN",
  "NOT_FOUND",
  "PRECONDITION_FAILED",
]);

/**
 * Did the check get an ANSWER it cannot be measured (a status that is gone,
 * records out of reach), or did the read FAIL (the database was away)? Only
 * the first says anything about the check.
 */
export function isNotMeasurable(err: unknown): err is Error {
  return (
    err instanceof NotMeasurable ||
    (err instanceof TRPCError && REFUSED.has(err.code))
  );
}

/** The answer of one measure op, read as `userId` in `workspaceId`. */
async function readOp(
  op: MeasureOp,
  p: Params,
  lens: { userId: string; workspaceId: string | null }
): Promise<unknown> {
  const callerCtx = {
    db,
    authenticated: true,
    userId: lens.userId,
    workspaceId: null,
    agentUserId: null,
    isHubProtocol: false,
    // A criterion is graded right after its run's own writes: the needs-you
    // count must read them, never an answer kept from before.
    freshAttention: true,
  } as unknown as Context;
  const ws = str(p.trackId) ? undefined : (lens.workspaceId ?? undefined);
  switch (op) {
    case "entities.list": {
      const { entitiesRouter } = await import("../../routers/entities.js");
      const entities = entitiesRouter.createCaller(callerCtx);
      // `total` counts every match; one row is enough to get it.
      return entities.list(
        defined({
          profileSlug: str(p.profileSlug),
          facetSlug: str(p.facetSlug),
          includeDescendants: bool(p.includeDescendants),
          limit: 1,
          offset: 0,
          workspaceId: ws,
        })
      );
    }
    case "lifecycle.board": {
      const { lifecycleRouter } = await import("../../routers/lifecycle.js");
      const lifecycle = lifecycleRouter.createCaller(callerCtx);
      const days = int(p.windowDays, 1, TIME_READ_CAPS.dated.narrowedDays);
      return lifecycle.board(
        defined({
          profileSlug: str(p.profileSlug)!,
          trackId: str(p.trackId),
          window: days ? { days } : undefined,
          // Counts only: no cards.
          firstN: 0,
          column: str(p.column),
          limit: str(p.column) ? 1 : undefined,
          workedBy: bool(p.workedBy),
          workspaceId: ws,
        })
      );
    }
    case "lifecycle.throughput": {
      const { lifecycleRouter } = await import("../../routers/lifecycle.js");
      const lifecycle = lifecycleRouter.createCaller(callerCtx);
      const bucket = str(p.bucket);
      const count = int(p.count, 1, 366);
      return lifecycle.throughput(
        defined({
          profileSlug: str(p.profileSlug)!,
          trackId: str(p.trackId),
          period:
            bucket || count
              ? {
                  // The procedure validates it (day | week | month).
                  bucket: (bucket ?? "week") as "day" | "week" | "month",
                  count: count ?? 12,
                }
              : undefined,
          workspaceId: ws,
        })
      );
    }
    case "attention.count": {
      const { signalsRouter } = await import("../../routers/signals.js");
      const signals = signalsRouter.createCaller(callerCtx);
      return signals.count(
        defined({
          profileSlug: str(p.profileSlug),
          trackId: str(p.trackId),
          workspaceId: ws,
        })
      );
    }
  }
}

/** What is late by its date, or its named refusal (`NotMeasurable`). */
async function readLate(
  params: Params,
  ctx: Pick<BuiltinVerbContext, "userId" | "workspaceId">
) {
  const { readLateThings } = await import("../lifecycle/late-things.js");
  const trackId = str(params.trackId);
  const late = await readLateThings(
    {
      profileSlug: str(params.profileSlug)!,
      column: str(params.column)!,
      ...(trackId
        ? { trackId }
        : ctx.workspaceId
          ? { workspaceId: ctx.workspaceId }
          : {}),
    },
    { userId: ctx.userId }
  );
  if ("reason" in late) throw new NotMeasurable(late.reason);
  return late;
}

/**
 * The verb: parse the measure, read the op, compare. Returns
 * `{ passed, detail: { value, threshold, comparator, op } }`.
 */
export async function runMeasureCheck(
  raw: Record<string, unknown>,
  ctx: Pick<BuiltinVerbContext, "userId" | "workspaceId">
): Promise<{ passed: boolean; detail: MeasureDetail }> {
  const parsed = measureCheckParams.safeParse(raw);
  if (!parsed.success) {
    // Stored by an older version, or edited by hand: no later try reads it.
    throw new NotMeasurable(
      `The check's own settings cannot be read: ${parsed.error.issues
        .map((i) => `${i.path.join(".") || "check"} ${i.message}`)
        .join("; ")}.`
    );
  }
  const spec = parsed.data;
  const comparator = spec.comparator ?? "gte";
  const params = pickBridgeParams(spec.op, spec.params ?? {});
  const trackId = str(params.trackId);
  const late =
    spec.params?.orLate === true ? await readLate(params, ctx) : undefined;
  const measured = late
    ? { value: late.things.length }
    : measureValue(
        spec.op,
        await readOp(spec.op, params, {
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
        }),
        params
      );
  if ("reason" in measured) throw new NotMeasurable(measured.reason);
  if (
    trackId &&
    // What waits on the person is theirs alone: nothing of it is hidden.
    spec.op !== "attention.count" &&
    moreCouldChange(measured.value, comparator, spec.threshold)
  ) {
    const { goalCountOf, goalsHoldingUnread } =
      await import("../tracks/goal-count-reader.js");
    const profileSlug = str(params.profileSlug)!;
    const count = goalCountOf({
      capability: MEASURE_CHECK_VERB,
      params: spec,
    })!;
    const unread = await goalsHoldingUnread(
      late ? late.statuses.map((status) => ({ ...count, status })) : [count],
      ctx.userId
    );
    if (unread.size > 0) {
      throw new NotMeasurable(
        `Not all of it can be seen: this project holds "${profileSlug}" records that the owner of this run may not read.`
      );
    }
  }
  return {
    passed: compareMeasure(measured.value, comparator, spec.threshold),
    detail: {
      value: measured.value,
      threshold: spec.threshold,
      comparator,
      op: spec.op,
      ...(trackId ? { scope: "project" as const } : {}),
      ...(late
        ? {
            late: {
              things: late.things.slice(0, LATE_NAMES_MAX),
              undated: late.undated,
              column: str(params.column)!,
              dateProperty: late.dateProperty,
            },
          }
        : {}),
    },
  };
}
