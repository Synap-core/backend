/**
 * Activity Router — per-unit aggregates for the Activity telescope.
 *
 * `summary` returns the "needs attention" count (pending proposals) for the unit
 * cards shown at a given altitude:
 *   - no projectId → pod scope: one count per PROJECT (proposals.projectId)
 *   - projectId    → project scope: one count per SESSION (proposals.sessionId)
 *
 * Cheap + migration-free: proposals already carry indexed `projectId` (migration
 * 0138) and `sessionId` (0119) columns, so this is a single GROUP BY. Per-unit
 * run/event totals and egress ("left pod") are DEFERRED — the events table has
 * no project/session column and egress has no per-unit attribution yet (see the
 * Activity spec). Only the count that is both cheap and high-value ships here.
 *
 * Auth: protectedProcedure, USER-floored via `userVisibleWhere` (the SAME access
 * predicate `proposals.list` uses) so no other workspace's pending queue leaks.
 *
 * `list` is "what happened, filtered" — one ledger over proposals, decisions,
 * runs and session lifecycles, filtered and cursor-paged in SQL. Contract:
 * `@synap-core/types/activity`; see `services/activity/list-activity.ts`.
 */

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import {
  ACTIVITY_DAILY_MAX_DAYS,
  ACTIVITY_DEFAULT_LIMIT,
  ACTIVITY_MAX_LIMIT,
  ACTIVITY_OUTCOMES,
  ACTIVITY_SOURCES,
  parseActivityActorFilter,
} from "@synap-core/types/activity";
import {
  happenedWiderWith,
  happenedWindowMaxDays,
  timeCapRefusal,
} from "@synap-core/types/cell-bridge";
import { router, protectedProcedure } from "../trpc.js";
import { AccessContext } from "../access/index.js";
import { rosterReadFor } from "../access/session-visibility.js";
import {
  dailyActivity,
  listActivity,
} from "../services/activity/list-activity.js";
import { requireUserId } from "../utils/user-scoped.js";
import { PROPOSAL_SUBJECT_KINDS } from "../services/proposals/object-subject.js";
import { proposalUserFloor } from "./proposals/scope-conditions.js";
import { db, proposals, and, eq, isNotNull, count } from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A `list` read with a `since` is a WINDOW of what happened, `[since, until
 * or now)`, and takes THE time cap of its scope (`TIME_READ_CAPS.happened`):
 * one object's history a year, one session or one goal a quarter, anything
 * wider a month. Without `since` it is a history paged by its cursor from
 * now back (an object's or a session's whole history), and no cap applies.
 * Null when the window may be read; the refusal (the cap, and how to read
 * more) otherwise.
 */
export function activityWindowRefusal(input: {
  since?: string;
  until?: string;
  subject?: unknown;
  sessionId?: string;
  trackId?: string;
}): string | null {
  if (!input.since) return null;
  const since = Date.parse(input.since);
  const until = input.until ? Date.parse(input.until) : Date.now();
  const maxDays = happenedWindowMaxDays({
    subjectIds: input.subject ? 1 : 0,
    subjectTypes: Boolean(input.subject),
    // A goal narrows like a session: its sessions' acts.
    sessionId: Boolean(input.sessionId || input.trackId),
  });
  if (until - since <= maxDays * DAY_MS) return null;
  return timeCapRefusal(
    maxDays,
    happenedWiderWith(maxDays, {
      narrowed: "a sessionId or a trackId",
      named: "one subject",
    })
  );
}

export const activityRouter = router({
  /**
   * What happened, newest first. Every filter only narrows; a failed read
   * throws (never an empty page).
   *
   * Deliberately NOT rows (decided 2026-09-28):
   *   - an auto-approved `focus_session` receipt — the session's own
   *     lifecycle row already says it started / closed, once;
   *   - automation runs under any actor filter (a rule is neither an agent
   *     nor you) or a project / track filter (a rule is filed in neither).
   * A proposal filed in a colleague's session in a shared workspace IS a row
   * (the proposal floor admits it), but its session door is `null` unless the
   * viewer may read that session (decision D1). A proposal ABOUT a session
   * is titled through the same roster-aware read rule, so a roster member
   * sees a shared session's real name and anyone else the placeholder.
   */
  list: protectedProcedure
    .input(
      z.object({
        /** `all` | `agents` | `me` | `agent:<agentUserId>`. */
        actor: z.string().max(200).default("all"),
        projectId: z.string().uuid().optional(),
        /** Only acts inside this track's sessions. */
        trackId: z.string().uuid().optional(),
        /** Only acts inside this ONE session (a session lens's "Show all"). */
        sessionId: z.string().uuid().optional(),
        /**
         * Only acts ON this one object (an object page's history line): the
         * proposals about it and their decisions, the same derivation as
         * `proposals.list({ subject })`. No run or session row.
         */
        subject: z
          .object({
            kind: z.enum(PROPOSAL_SUBJECT_KINDS),
            id: z.string().uuid(),
          })
          .optional(),
        /**
         * Same three-state lens as `signals`: a string = that workspace,
         * `null` = pod-personal only, absent = the WHOLE floor (never the
         * active-workspace header).
         */
        workspaceId: z.string().nullish(),
        outcome: z.enum(ACTIVITY_OUTCOMES).optional(),
        source: z.enum(ACTIVITY_SOURCES).optional(),
        /** ISO instant: only acts at or after it. */
        since: z.string().datetime({ offset: true }).optional(),
        /** ISO instant: only acts strictly before it (a day's end). */
        until: z.string().datetime({ offset: true }).optional(),
        cursor: z.string().min(1).max(1000).optional(),
        limit: z
          .number()
          .int()
          .min(1)
          .max(ACTIVITY_MAX_LIMIT)
          .default(ACTIVITY_DEFAULT_LIMIT),
      })
    )
    .query(async ({ ctx, input }) => {
      requireUserId(ctx.userId);
      const actor = parseActivityActorFilter(input.actor);
      if (!actor) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "actor must be all | agents | me | agent:<id>",
        });
      }
      const tooWide = activityWindowRefusal(input);
      if (tooWide) {
        throw new TRPCError({ code: "BAD_REQUEST", message: tooWide });
      }
      return listActivity({
        access: AccessContext.from(ctx).withLens(input.workspaceId),
        workspaceLens: input.workspaceId,
        roster: rosterReadFor(ctx),
        actor,
        projectId: input.projectId,
        trackId: input.trackId,
        sessionId: input.sessionId,
        subject: input.subject,
        outcome: input.outcome,
        source: input.source,
        since: input.since,
        until: input.until,
        cursor: input.cursor,
        limit: input.limit,
      });
    }),

  /**
   * How alive is it — the `list` ledger counted per calendar day of the
   * VIEWER's time zone (`tz`, IANA), over the `days` days ending today there.
   * Same filters and the same visibility as `list` (one WHERE, two
   * projections: `dailyActivity`), so a day's count is exactly the rows `list`
   * returns for that day's `activityDayRange`. Sparse; a failed read throws.
   */
  daily: protectedProcedure
    .input(
      z.object({
        actor: z.string().max(200).default("all"),
        projectId: z.string().uuid().optional(),
        /** Same narrowing as `list` — a track / session lens's pulse. */
        trackId: z.string().uuid().optional(),
        sessionId: z.string().uuid().optional(),
        workspaceId: z.string().nullish(),
        source: z.enum(ACTIVITY_SOURCES).optional(),
        days: z.number().int().min(1).max(ACTIVITY_DAILY_MAX_DAYS).default(182),
        tz: z.string().min(1).max(100),
      })
    )
    .query(async ({ ctx, input }) => {
      requireUserId(ctx.userId);
      const actor = parseActivityActorFilter(input.actor);
      if (!actor) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "actor must be all | agents | me | agent:<id>",
        });
      }
      return dailyActivity({
        access: AccessContext.from(ctx).withLens(input.workspaceId),
        workspaceLens: input.workspaceId,
        roster: rosterReadFor(ctx),
        actor,
        projectId: input.projectId,
        trackId: input.trackId,
        sessionId: input.sessionId,
        source: input.source,
        days: input.days,
        tz: input.tz,
      });
    }),

  /**
   * Per-unit "needs attention" counts (pending proposals). Returns one entry per
   * unit that has ≥1 pending proposal; units with none are simply absent (the
   * caller treats a missing id as 0). `unit` tells the caller how to key `counts`.
   */
  summary: protectedProcedure
    .input(
      z.object({
        /** Set → count per SESSION within this project; omit → count per PROJECT. */
        projectId: z.string().uuid().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);

      // The access floor — the SAME predicate `proposals.list` builds
      // (`proposalUserFloor`), so this attention count and the queue it
      // summarizes can never disagree. It is LENS ∪ OWNERSHIP: the lens alone
      // dropped the caller's OWN pending rows whose workspace is orphaned or
      // unjoinable, which would make the badge under-report its own list.
      // Widens what is COUNTED, never what may be done — approve/reject stay
      // gated by `canReviewProposal`.
      const visible = proposalUserFloor(userId);
      const pending = eq(proposals.status, ProposalStatus.PENDING);

      if (input.projectId) {
        // Project scope → needs-attention per SESSION under this project.
        const rows = await db
          .select({ id: proposals.sessionId, needsAttention: count() })
          .from(proposals)
          .where(
            and(
              visible,
              pending,
              eq(proposals.projectId, input.projectId),
              isNotNull(proposals.sessionId)
            )
          )
          .groupBy(proposals.sessionId);
        return {
          unit: "session" as const,
          counts: rows
            .filter(
              (r): r is { id: string; needsAttention: number } => r.id != null
            )
            .map((r) => ({
              id: r.id,
              needsAttention: Number(r.needsAttention),
            })),
        };
      }

      // Pod scope → needs-attention per PROJECT.
      const rows = await db
        .select({ id: proposals.projectId, needsAttention: count() })
        .from(proposals)
        .where(and(visible, pending, isNotNull(proposals.projectId)))
        .groupBy(proposals.projectId);
      return {
        unit: "project" as const,
        counts: rows
          .filter(
            (r): r is { id: string; needsAttention: number } => r.id != null
          )
          .map((r) => ({ id: r.id, needsAttention: Number(r.needsAttention) })),
      };
    }),
});
