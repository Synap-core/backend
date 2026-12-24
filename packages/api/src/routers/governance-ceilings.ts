/**
 * Governance Ceilings Router
 *
 * CRUD over `governance_ceilings` (schema 0236) — the sibling of
 * `governance_rules` for NUMERIC governance limits. Where a rule stores an
 * auto/propose VERDICT, a ceiling stores a numeric LIMIT. First slice ships ONE
 * axis — `daily_write_count`: a per-agent (or pod-wide) cap on how many writes
 * an agent may AUTO-EXECUTE per UTC day. The resolver that *consumes* these rows
 * (rung 2.56 in `decideAgentPolicy`) already exists; with no row it falls back
 * to `DEFAULT_DAILY_WRITE_CEILING`, which is `null`: NO limit (founder,
 * 2026-10-27). The ceiling is opt-in, and this router is how a person sets one
 * (per agent, per space or pod-wide).
 *
 * Scoping and gating MIRROR `governanceRulesRouter` exactly (this is a
 * copy-adapt of that router): a ceiling TIGHTENS governance, so creating or
 * revoking one is itself gated —
 *   - scopeKind "pod"       -> pod-admin only (assertPodAdmin)
 *   - scopeKind "workspace" -> editor/admin/owner membership in that workspace
 *   - principalKind "agent" -> caller must own the agent (users.createdByUserId)
 *                              or be pod-admin; otherwise FORBIDDEN
 * There is no verdict/target here — the axis IS the target and the value is
 * numeric.
 */

import { z } from "zod";
import { router, protectedProcedure } from "../trpc.js";
import { isPodAdmin } from "../utils/workspace-role.js";
import { assertWorkspaceWrite } from "../utils/workspace-write-access.js";
import { TRPCError } from "@trpc/server";
import { db, eq, and, or, isNull, gt, desc, inArray } from "@synap/database";
import {
  GOVERNANCE_PRINCIPAL_CLASSES,
  governanceCeilings,
  users,
} from "@synap/database/schema";
import {
  countAgentWritesTodayUtc,
  resolveDailyWriteCeiling,
} from "@synap/database/agent-governance";
import { CEILING_DEFAULTS } from "@synap/governance-policy";
import { userVisibleWhere } from "../utils/user-visible-where.js";
import { ScopeFilterShape, resolveScope } from "../utils/scope-filter.js";
import type { Lens } from "../access/context.js";

type GovernanceCeilingRow = typeof governanceCeilings.$inferSelect;

/**
 * Map raw ceiling rows to the wire DTO used by `list`, resolving
 * each agent-principal ceiling's display label in ONE batched lookup. Shared so
 * the two listing doors never drift on shape.
 */
async function mapCeilingsWithAgentLabels(rows: GovernanceCeilingRow[]) {
  const agentIds = Array.from(
    new Set(
      rows
        .filter((r) => r.principalKind === "agent" && r.agentUserId)
        .map((r) => r.agentUserId as string)
    )
  );

  const agentLabels = new Map<string, string>();
  if (agentIds.length > 0) {
    const agents = await db
      .select({
        id: users.id,
        name: users.name,
        agentType: users.agentType,
      })
      .from(users)
      .where(inArray(users.id, agentIds));
    for (const a of agents) {
      agentLabels.set(a.id, a.name ?? a.agentType ?? a.id);
    }
  }

  return rows.map((r) => ({
    id: r.id,
    axis: r.axis,
    principalKind: r.principalKind,
    agentUserId: r.agentUserId,
    /** `class` only: which class — "machine" = "for all computers". */
    principalClass: r.principalClass,
    agentLabel: r.agentUserId
      ? (agentLabels.get(r.agentUserId) ?? r.agentUserId)
      : null,
    scopeKind: r.scopeKind,
    workspaceId: r.workspaceId,
    limitValue: r.limitValue,
    createdAt: r.createdAt,
    createdBy: r.createdBy,
    sourceProposalId: r.sourceProposalId,
    expiresAt: r.expiresAt,
  }));
}

/** Active-ceiling predicate: not revoked, not expired. Shared by every read door. */
function activeCeilingPredicate() {
  return and(
    isNull(governanceCeilings.revokedAt),
    or(
      isNull(governanceCeilings.expiresAt),
      gt(governanceCeilings.expiresAt, new Date())
    )
  );
}

/**
 * Shared gate for both `create` and `revoke` — a ceiling's authority to
 * exist/be-undone is determined by its scope + principal, never by who is
 * asking. Throws FORBIDDEN when the caller isn't allowed. Mirrors
 * `assertCanManageRule` in governance-rules.ts exactly.
 */
async function assertCanManageCeiling(
  userId: string,
  ceiling: {
    scopeKind: "workspace" | "pod";
    workspaceId?: string | null;
    principalKind: "agent" | "any" | "class";
    agentUserId?: string | null;
  }
): Promise<void> {
  const podAdmin = await isPodAdmin(userId);

  if (ceiling.scopeKind === "pod") {
    if (!podAdmin) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "Pod admin required for pod-scope (global) governance ceilings",
      });
    }
  } else {
    if (!ceiling.workspaceId) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "workspaceId is required for workspace-scope ceilings",
      });
    }
    if (!podAdmin) {
      await assertWorkspaceWrite(db, userId, {
        workspaceId: ceiling.workspaceId,
      });
    }
  }

  if (ceiling.principalKind === "agent") {
    if (!ceiling.agentUserId) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "agentUserId is required for agent-scoped ceilings",
      });
    }
    if (!podAdmin) {
      const agent = await db.query.users.findFirst({
        where: and(
          eq(users.id, ceiling.agentUserId),
          eq(users.userType, "agent")
        ),
        columns: { createdByUserId: true },
      });
      if (!agent) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "agentUserId must be an existing agent user",
        });
      }
      if (agent.createdByUserId !== userId) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "You do not own this agent — cannot manage its ceilings",
        });
      }
    }
  }
}

/**
 * The authority "allow today" needs, checked BEFORE the approval it rides:
 * the same as authoring an agent's pod-scope ceiling row by hand.
 */
export async function assertCanAllowAgentToday(
  userId: string,
  agentUserId: string
): Promise<void> {
  await assertCanManageCeiling(userId, {
    scopeKind: "pod",
    principalKind: "agent",
    agentUserId,
  });
}

/** `governance_ceilings.limit_value` is a Postgres `integer`. */
const LIMIT_VALUE_MAX = 2_147_483_647;

/** The end of the current UTC day: the next 00:00:00.000Z. */
export function endOfUtcDay(now: Date = new Date()): Date {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
  );
}

/** What "allow today" raised the agent's daily write ceiling to. */
export interface AllowedToday {
  ceilingId: string;
  agentUserId: string;
  /** The limit in force for the rest of the UTC day. */
  limit: number;
  /** The limit it was raised from (what applies again from `expiresAt`). */
  previousLimit: number;
  /** ISO time the raise ends: the next 00:00 UTC. */
  expiresAt: string;
  /** True when an earlier "allow today" had already raised it for today. */
  alreadyAllowed: boolean;
}

/**
 * F3 (founder, 2026-10-27) — "Approve and allow today": the PERSON approving
 * an agent's held-writes pack also lifts that agent's daily write ceiling for
 * the rest of the current UTC day, so the next writes past the limit do not
 * open a new pack. One `governance_ceilings` row: agent principal, pod scope,
 * axis `daily_write_count`, 2x the limit in force now, `expires_at` = the next
 * 00:00 UTC (the resolver drops it then and the base limit applies again).
 *
 * The person's act only: an agent caller is refused here as well as at the
 * approve door, and the caller needs the same authority as authoring the row
 * by hand (`assertCanManageCeiling`: pod admin for a pod-scope row). Only the
 * volume cap moves; every floor and rule still decides each write.
 *
 * Idempotent per day: a second "allow today" while one is in force returns it
 * instead of doubling again.
 *
 * NO LIMIT IN FORCE (no ceiling row — the default since 2026-10-27): there is
 * nothing to lift, so nothing is written and this returns `null`; the pack's
 * approval stands as a plain approve. Never a made-up row: doubling "no limit"
 * would invent one. The raised limit is capped at the column's integer maximum
 * (a pod-wide "unlimited" row is stored as 2147483647; doubling it overflows).
 */
export async function allowAgentForRestOfUtcDay(input: {
  userId: string;
  /** The agent whose ceiling is lifted (the pack's agent). */
  agentUserId: string;
  /** Set when the CALLER is an agent: always refused. */
  actingAgentUserId?: string | null;
  /** The held-writes pack this rides on. */
  sourceProposalId: string;
  now?: Date;
}): Promise<AllowedToday | null> {
  if (input.actingAgentUserId) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Only a person can allow an agent more writes today; an agent cannot raise its own limit.",
    });
  }
  const now = input.now ?? new Date();
  const expiresAt = endOfUtcDay(now);
  const scope = {
    scopeKind: "pod" as const,
    principalKind: "agent" as const,
    agentUserId: input.agentUserId,
  };
  await assertCanManageCeiling(input.userId, scope);

  const [existing] = await db
    .select()
    .from(governanceCeilings)
    .where(
      and(
        eq(governanceCeilings.axis, "daily_write_count"),
        eq(governanceCeilings.principalKind, "agent"),
        eq(governanceCeilings.agentUserId, input.agentUserId),
        eq(governanceCeilings.scopeKind, "pod"),
        isNull(governanceCeilings.revokedAt),
        eq(governanceCeilings.expiresAt, expiresAt)
      )
    )
    .orderBy(desc(governanceCeilings.createdAt))
    .limit(1);
  if (existing) {
    return {
      ceilingId: existing.id,
      agentUserId: input.agentUserId,
      limit: existing.limitValue,
      previousLimit: Math.floor(existing.limitValue / 2),
      expiresAt: expiresAt.toISOString(),
      alreadyAllowed: true,
    };
  }

  const previousLimit = await resolveDailyWriteCeiling({
    db,
    agentUserId: input.agentUserId,
    workspaceId: null,
  });
  if (previousLimit === null) return null;
  const [row] = await db
    .insert(governanceCeilings)
    .values({
      axis: "daily_write_count",
      ...scope,
      principalClass: null,
      workspaceId: null,
      limitValue: Math.min(previousLimit * 2, LIMIT_VALUE_MAX),
      sourceProposalId: input.sourceProposalId,
      createdBy: input.userId,
      expiresAt,
    })
    .returning();
  return {
    ceilingId: row!.id,
    agentUserId: input.agentUserId,
    limit: row!.limitValue,
    previousLimit,
    expiresAt: expiresAt.toISOString(),
    alreadyAllowed: false,
  };
}

/**
 * The axes a person sets by hand here (pod admin, Approvals › Limits): the
 * daily writes an agent runs on its own (opt-in, no default), and how many of
 * an agent's read-only recipe runs may be open at once (0467, default 5). The
 * other axes have their own doors (a worker's, an automation's, an account's).
 */
export const PERSON_SET_CEILING_AXES = [
  "daily_write_count",
  "read_recipe_open_runs",
] as const;

const CreateInputSchema = z
  .object({
    /** Which limit; omitted = the daily write limit (the first axis). */
    axis: z.enum(PERSON_SET_CEILING_AXES).optional(),
    principalKind: z.enum(["agent", "any", "class"]),
    agentUserId: z.string().min(1).optional(),
    /** `class` only: which class — "machine" = "for all computers". */
    principalClass: z.enum(GOVERNANCE_PRINCIPAL_CLASSES).optional(),
    scopeKind: z.enum(["workspace", "pod"]),
    workspaceId: z.string().uuid().optional(),
    limitValue: z.number().int().positive(),
    sourceProposalId: z.string().uuid().optional(),
    expiresAt: z.coerce.date().optional(),
  })
  .refine((v) => v.principalKind !== "agent" || !!v.agentUserId, {
    message: "agentUserId is required when principalKind is 'agent'",
    path: ["agentUserId"],
  })
  .refine((v) => (v.principalKind === "class") === !!v.principalClass, {
    message:
      "principalClass is required when (and only when) principalKind is 'class'",
    path: ["principalClass"],
  })
  .refine((v) => v.scopeKind !== "workspace" || !!v.workspaceId, {
    message: "workspaceId is required when scopeKind is 'workspace'",
    path: ["workspaceId"],
  });

/**
 * Translate a resolved workspace `Lens` into an ADDITIONAL narrowing predicate
 * for a ceiling read. Returns `undefined` (no narrow) for the floor states, so
 * the caller's `userVisibleWhere` floor stands alone.
 *
 * Pod-scope ceilings are global, so they ride along with every workspace lens —
 * except `null`, which means "pod-scope only" and therefore excludes the
 * workspace half entirely.
 */
function ceilingScopeLens(lens: Lens) {
  const podOnly = eq(governanceCeilings.scopeKind, "pod");

  if (lens === null) return podOnly;

  if (Array.isArray(lens)) {
    // Empty array = no narrow (the floor) — never silently match zero rows.
    if (lens.length === 0) return undefined;
    return or(
      podOnly,
      and(
        eq(governanceCeilings.scopeKind, "workspace"),
        inArray(governanceCeilings.workspaceId, lens)
      )
    );
  }

  if (typeof lens === "string") {
    return or(
      podOnly,
      and(
        eq(governanceCeilings.scopeKind, "workspace"),
        eq(governanceCeilings.workspaceId, lens)
      )
    );
  }

  return undefined;
}

export const governanceCeilingsRouter = router({
  /**
   * List active ceilings (not revoked, not expired) visible to the caller:
   * pod-scope ceilings (global) plus workspace-scope ceilings for the workspace
   * the caller passes (defaults to ctx.workspaceId). Newest first.
   */
  /**
   * List active ceilings (not revoked, not expired) visible to the caller.
   *
   * ONE floor-first door — the `.list`/`.listAll` split was collapsed (tripwire
   * `read-scoping.tripwire.test.ts`: "the two-door split may only collapse,
   * never re-expand"). The FLOOR is `userVisibleWhere` on `workspace_id`, which
   * admits pod-scope ceilings (NULL workspace = global) plus ceilings in every
   * workspace the caller can see. The `workspaceId` lens only ever NARROWS it.
   *
   * This also closes a widening the old two-door shape carried: the previous
   * `.list` filtered on the caller-supplied `input.workspaceId` with NO
   * `userVisibleWhere` floor, so a caller passing a workspace id they cannot see
   * read its ceilings. A lens applied INSIDE the floor cannot do that.
   *
   * Lens semantics (the canonical ScopeFilter contract):
   *   - absent      -> defaults to the active-workspace header, else the floor
   *   - `null`      -> pod-scope ceilings only
   *   - `"<id>"`    -> pod-scope + that workspace's ceilings
   *   - `["a","b"]` -> pod-scope + those workspaces' ceilings
   *   - `[]`        -> no narrow (the full floor — the old `listAll`)
   * Newest first.
   */
  list: protectedProcedure
    .input(z.object({ workspaceId: ScopeFilterShape.workspaceId }))
    .query(async ({ ctx, input }) => {
      const { workspaceLens } = resolveScope(ctx, input);

      const rows = await db.query.governanceCeilings.findMany({
        where: and(
          activeCeilingPredicate(),
          // The security boundary — never widened by the lens below.
          userVisibleWhere(governanceCeilings.workspaceId, ctx.userId),
          ceilingScopeLens(workspaceLens)
        ),
        orderBy: [desc(governanceCeilings.createdAt)],
      });

      return {
        ceilings: await mapCeilingsWithAgentLabels(rows),
        // What each axis a person sets here is with no row: `null` = no limit.
        defaults: PERSON_SET_CEILING_AXES.map((axis) => ({
          axis,
          value: CEILING_DEFAULTS[axis] as number | null,
        })),
      };
    }),

  /**
   * The acting agent's current daily-write usage against its resolved ceiling —
   * powers a "N / limit writes today" gauge. Read-only: reuses the SAME resolver
   * functions rung 2.56 uses (`countAgentWritesTodayUtc` +
   * `resolveDailyWriteCeiling`), never re-deriving the count. `limit: null` =
   * no daily limit for this agent (no ceiling row: the default).
   */
  usageToday: protectedProcedure
    .input(
      z.object({
        agentUserId: z.string().min(1),
        workspaceId: z.string().uuid().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const workspaceId = input.workspaceId ?? ctx.workspaceId ?? undefined;
      const [count, limit] = await Promise.all([
        countAgentWritesTodayUtc(db, input.agentUserId),
        resolveDailyWriteCeiling({
          db,
          agentUserId: input.agentUserId,
          workspaceId,
        }),
      ]);
      return { count, limit };
    }),

  /**
   * Create one ceiling — the "cap this agent's daily auto-writes" door, and
   * the read-only recipe runs one agent may have open at once
   * (`read_recipe_open_runs`, 0467). `axis` omitted = the daily write limit.
   */
  create: protectedProcedure
    .input(CreateInputSchema)
    .mutation(async ({ ctx, input }) => {
      await assertCanManageCeiling(ctx.userId, input);

      const [ceiling] = await db
        .insert(governanceCeilings)
        .values({
          axis: input.axis ?? "daily_write_count",
          principalKind: input.principalKind,
          agentUserId:
            input.principalKind === "agent" ? input.agentUserId : null,
          principalClass:
            input.principalKind === "class" ? input.principalClass : null,
          scopeKind: input.scopeKind,
          workspaceId:
            input.scopeKind === "workspace" ? input.workspaceId : null,
          limitValue: input.limitValue,
          sourceProposalId: input.sourceProposalId ?? null,
          createdBy: ctx.userId,
          expiresAt: input.expiresAt ?? null,
        })
        .returning();

      return { ceiling };
    }),

  /**
   * Revoke a ceiling (soft — sets revokedAt). Gated identically to `create`:
   * whoever could have created this ceiling may undo it.
   */
  revoke: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const existing = await db.query.governanceCeilings.findFirst({
        where: eq(governanceCeilings.id, input.id),
      });

      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Ceiling not found",
        });
      }
      if (existing.revokedAt) {
        return { ceiling: existing };
      }

      await assertCanManageCeiling(ctx.userId, existing);

      const [ceiling] = await db
        .update(governanceCeilings)
        .set({ revokedAt: new Date() })
        .where(eq(governanceCeilings.id, input.id))
        .returning();

      return { ceiling };
    }),
});
