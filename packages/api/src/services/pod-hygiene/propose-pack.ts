/**
 * The AGENT'S filing door for a cleanup pack (pod health W2): what an agent's
 * analysis found, filed as ONE pending `pod_hygiene/cleanup_pack` for the
 * person, `origin: "analysis"`. Reached through the self-gated system verb
 * `pod_hygiene.propose_pack` (`synap_run_capability`); it files a proposal
 * under every verdict and applies nothing.
 *
 * Nothing the agent says is trusted as a measurement. For each candidate:
 *
 *   1. its ref is derived from what it does (`cleanupItemQualifier`); a
 *      qualifier the caller sent that does not match is refused;
 *   2. a ref the don't-nag rule suppresses (`suppressedRefs`: open in ANY
 *      pack, the cron's included, kept, accepted, refused, rejected whole) is
 *      reported as suppressed, never re-filed;
 *   3. the action's `inspect` re-measures the subject from the database (a
 *      registered handler, else the scan's own rules for the four v2
 *      actions); a refusal is reported with its reason. Name, evidence,
 *      facts and snapshot are the inspection's, never the caller's;
 *   4. what survives is capped like the cron's pack (`MAX_ITEMS_PER_ACTION`,
 *      `MAX_ITEMS_PER_PACK`; asks on their own budget, `MAX_ASKS_PER_PACK`),
 *      the rest counted in `truncated`.
 *
 * Who may file: the pod owner or an admin, or an agent acting for one (a
 * plain member is refused, founder Q4). An analysis pack the same filer left
 * undecided for SUPERSEDE_AFTER_DAYS is withdrawn in favour of the new one,
 * the way the cron supersedes its own.
 */

import { TRPCError } from "@trpc/server";
import {
  db,
  eq,
  focusSessions,
  insertPendingProposal,
  users,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import {
  CLEANUP_ACTION_REVERSIBLE,
  CLEANUP_ACTION_SUBJECT_KIND,
  CLEANUP_PACK_ACTIONS,
  CLEANUP_PACK_SCHEMA,
  KEEP_DAYS,
  MAX_ASKS_PER_PACK,
  SUPERSEDE_AFTER_DAYS,
  cleanupItemQualifier,
  readPackItems,
  stableItemRef,
  type CleanupItemAnalysis,
  type CleanupPackAction,
  type CleanupPackItem,
} from "@synap-core/types/pod-hygiene";
import { emitSideEffects } from "@synap/events";
import { isPodAdmin } from "../../utils/workspace-role.js";
import {
  ENDED_ASK_DAYS,
  KIND_MIN_AGE_DAYS,
  REFUSED_SETTLE_DAYS,
  REJECTED_PACK_SILENCE_DAYS,
  STALE_SESSION_DAYS,
  buildCleanupPackItems,
  buildCleanupPackSummary,
  isSupersedable,
  loadPackRows,
  packOrigin,
  supersedePack,
  suppressedRefs,
  type CleanupCandidate,
  type CleanupPackData,
  type SuppressionReason,
} from "./cleanup-pack.js";
import {
  getCleanupAction,
  type CleanupInspectInput,
  type CleanupInspection,
} from "./actions/index.js";
import {
  createScanInspectors,
  isScanAction,
} from "./actions/scan-inspectors.js";

const logger = createLogger({ module: "pod-hygiene-propose-pack" });

/** Most candidates one call may name: one pack's ask budget. */
export const MAX_PROPOSE_CANDIDATES = MAX_ASKS_PER_PACK;

const ANALYSIS_REASONING =
  'Found by an agent\'s analysis. Every item was measured again by the pod when it was filed, and is checked again when you approve. Nothing is applied until you do. Leaving an item out keeps it: it will not be proposed again for a while; "Keep it as it is" keeps it for good.';

export interface ProposePackCandidate {
  action: CleanupPackAction;
  subjectId: string;
  /** Only `withdraw_ask` needs one (the ask's key); for the rest it is derived from `params`. */
  qualifier?: string;
  params?: Record<string, unknown>;
  analysis: CleanupItemAnalysis;
}

export interface ProposePackInput {
  /** The request's user: the person, or an unlinked agent's own row. */
  callerUserId: string;
  /** The acting agent, when an agent files it. */
  agentUserId: string | null;
  /**
   * The session the caller says the analysis ran in. Kept only when it is
   * the person's own session; otherwise ignored (`sessionIgnored`) and the
   * context session is used.
   */
  sessionId: string | null;
  /** The session the request is attributed to by the server (the run's). */
  contextSessionId?: string | null;
  items: readonly ProposePackCandidate[];
  now?: Date;
}

export interface ProposePackRefusal {
  ref: string;
  reason: string;
}

/** Every filing answers what it did not file, and why. */
interface ProposePackLeftOut {
  /** The pod measured it and said no (with the reason). */
  refused: ProposePackRefusal[];
  /** It could NOT be measured (a read failed): unknown, never a "no". */
  failed: ProposePackRefusal[];
  suppressed: Array<{ ref: string; reason: SuppressionReason }>;
  /** The caller's `sessionId` was not the person's: the context session was used. */
  sessionIgnored?: true;
}

export type ProposePackResult =
  | (ProposePackLeftOut & {
      status: "proposed";
      proposalId: string;
      /** Items filed in the pack. */
      filed: number;
      /** Packable but cut by the caps, per action. */
      truncated: Partial<Record<CleanupPackAction, number>>;
      /** Older analysis packs of this filer it replaced. */
      superseded: string[];
    })
  /** Every candidate was measured and none is packable. */
  | (ProposePackLeftOut & { status: "nothing_to_file" })
  /** Nothing filed, and at least one candidate could not be measured. */
  | (ProposePackLeftOut & { status: "inspect_failed" });

/** The human a filing is for: the caller, or the person who made the agent. */
async function resolvePerson(callerUserId: string): Promise<string | null> {
  const [row] = await db
    .select({ type: users.userType, maker: users.createdByUserId })
    .from(users)
    .where(eq(users.id, callerUserId));
  if (!row) return null;
  return row.type === "agent" ? (row.maker ?? null) : callerUserId;
}

type AnyInspect = (input: CleanupInspectInput) => Promise<CleanupInspection>;

/**
 * The session a filing is recorded on: the caller's, only when it is the
 * person's own; else the server's context session.
 */
async function resolveFilingSession(
  person: string,
  requested: string | null,
  context: string | null
): Promise<{ sessionId: string | null; ignored: boolean }> {
  if (!requested) return { sessionId: context, ignored: false };
  const [row] = await db
    .select({ userId: focusSessions.userId })
    .from(focusSessions)
    .where(eq(focusSessions.id, requested))
    .limit(1);
  return row?.userId === person
    ? { sessionId: requested, ignored: false }
    : { sessionId: context, ignored: true };
}

/** File one analysis pack for the person. Never applies anything. */
export async function proposeCleanupPack(
  input: ProposePackInput
): Promise<ProposePackResult> {
  const now = input.now ?? new Date();
  if (input.items.length > MAX_PROPOSE_CANDIDATES) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `At most ${MAX_PROPOSE_CANDIDATES} candidates per call.`,
    });
  }
  const person = await resolvePerson(input.callerUserId);
  if (!person || !(await isPodAdmin(person))) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Only the pod owner or an admin files a cleanup pack, or an agent acting for one.",
    });
  }

  const session = await resolveFilingSession(
    person,
    input.sessionId,
    input.contextSessionId ?? null
  );
  const packRows = await loadPackRows(now);
  const suppressedBy = suppressedRefs(packRows, now);
  const scan = createScanInspectors(now);

  const refused: ProposePackRefusal[] = [];
  const failed: ProposePackRefusal[] = [];
  const suppressed: Array<{ ref: string; reason: SuppressionReason }> = [];
  const candidates: CleanupCandidate[] = [];
  const seen = new Set<string>();

  for (const c of input.items) {
    const action = c.action;
    if (!(CLEANUP_PACK_ACTIONS as readonly string[]).includes(action)) {
      refused.push({
        ref: `${String(action)}:${c.subjectId}`,
        reason: "Not a cleanup action",
      });
      continue;
    }
    const qualifier = cleanupItemQualifier(action, c.params, c.qualifier);
    const ref = stableItemRef(action, c.subjectId, qualifier);
    if (c.qualifier !== undefined && c.qualifier !== qualifier) {
      refused.push({
        ref,
        reason: `Its qualifier is "${qualifier ?? ""}", derived from its params, not "${c.qualifier}"`,
      });
      continue;
    }
    if (seen.has(ref)) {
      refused.push({ ref, reason: "Listed twice in this call" });
      continue;
    }
    seen.add(ref);
    const why = suppressedBy.get(ref);
    if (why) {
      suppressed.push({ ref, reason: why });
      continue;
    }
    const handler = getCleanupAction(action);
    const inspect: AnyInspect | undefined = handler
      ? (handler.inspect as AnyInspect)
      : isScanAction(action)
        ? (scan[action] as unknown as AnyInspect)
        : undefined;
    if (!inspect) {
      refused.push({ ref, reason: "This pod cannot apply this action yet" });
      continue;
    }
    let inspection: CleanupInspection;
    try {
      inspection = await inspect({
        ownerUserId: person,
        subjectId: c.subjectId,
        qualifier: qualifier ?? null,
        params: (c.params ?? {}) as never,
      });
    } catch (err) {
      logger.warn({ err, ref }, "propose-pack: inspect failed");
      // A failed read is not a "no": it is reported apart, and a filing
      // that measured nothing never reads as "nothing to tidy".
      failed.push({ ref, reason: "It could not be measured" });
      continue;
    }
    if (!inspection.ok) {
      refused.push({ ref, reason: inspection.reason });
      continue;
    }
    const params = inspection.params as Record<string, unknown>;
    const item: CleanupPackItem = {
      ref,
      action,
      subject: {
        kind: CLEANUP_ACTION_SUBJECT_KIND[action],
        id: c.subjectId,
        name: inspection.subjectName,
      },
      ...(action === "withdraw_ask" && qualifier
        ? { slot: { key: qualifier } }
        : {}),
      evidence: inspection.evidence,
      reversible: CLEANUP_ACTION_REVERSIBLE[action],
      risk: inspection.risk ?? "low",
      snapshot: inspection.snapshot,
      ...(Object.keys(params).length > 0
        ? { params: params as CleanupPackItem["params"] }
        : {}),
      origin: "analysis",
      analysis: { verdict: c.analysis.verdict, claim: c.analysis.claim },
    };
    // The reader every surface uses must read it back: a handler that
    // measured a shape the model refuses files nothing.
    if (
      readPackItems({ schema: CLEANUP_PACK_SCHEMA, items: [item] }).unreadable
    ) {
      refused.push({
        ref,
        reason: "Its measured item is not a valid pack item",
      });
      continue;
    }
    candidates.push({ item, ownerUserId: person });
  }

  if (candidates.length === 0) {
    return {
      status: failed.length > 0 ? "inspect_failed" : "nothing_to_file",
      refused,
      failed,
      suppressed,
      ...(session.ignored ? { sessionIgnored: true as const } : {}),
    };
  }

  const { items, truncated } = buildCleanupPackItems(candidates);
  const data: CleanupPackData = {
    schema: CLEANUP_PACK_SCHEMA,
    origin: "analysis",
    filedBy: { agentUserId: input.agentUserId, sessionId: session.sessionId },
    sourceId: person,
    summary: buildCleanupPackSummary(items),
    reasoning: ANALYSIS_REASONING,
    items,
    truncated,
    thresholds: {
      staleSessionDays: STALE_SESSION_DAYS,
      endedAskDays: ENDED_ASK_DAYS,
      kindMinAgeDays: KIND_MIN_AGE_DAYS,
      keepDays: KEEP_DAYS,
      refusedSettleDays: REFUSED_SETTLE_DAYS,
      rejectedPackSilenceDays: REJECTED_PACK_SILENCE_DAYS,
      supersedeAfterDays: SUPERSEDE_AFTER_DAYS,
    },
    generatedAt: now.toISOString(),
  };
  const { proposal } = await insertPendingProposal({
    workspaceId: null,
    targetType: "pod_hygiene",
    targetId: person,
    proposalType: "cleanup_pack",
    data: data as unknown as Record<string, unknown>,
    // A person owns what an agent makes; the agent is only the actor
    // (`agentUserId`, 0442).
    createdBy: person,
    // The HUMAN filer, NULL for an agent-authored row.
    proposedByUserId: input.agentUserId ? null : person,
    agentUserId: input.agentUserId,
    sessionId: session.sessionId,
    // OWNER FLOOR (0248): the owner IS the subject of their own pack.
    subjectUserId: person,
  });
  void emitSideEffects({
    subjectType: "proposal",
    action: "created",
    subjectId: proposal.id,
    userId: person,
    data: { proposalStatus: "created", targetType: "pod_hygiene" },
  }).catch((err) => {
    logger.warn(
      { err, proposalId: proposal.id },
      "propose-pack: emitSideEffects failed (non-fatal)"
    );
  });

  // This filer's own undecided analysis packs, past the supersede age.
  const superseded: string[] = [];
  for (const row of packRows) {
    if (
      row.id !== proposal.id &&
      row.ownerUserId === person &&
      packOrigin(row.data) === "analysis" &&
      (row.agentUserId ?? null) === input.agentUserId &&
      isSupersedable(row, now) &&
      (await supersedePack(row.id, proposal.id, now))
    ) {
      superseded.push(row.id);
    }
  }

  const cut = Object.fromEntries(
    Object.entries(truncated).filter(([, n]) => n > 0)
  ) as Partial<Record<CleanupPackAction, number>>;
  return {
    status: "proposed",
    proposalId: proposal.id,
    filed: items.length,
    refused,
    failed,
    suppressed,
    ...(session.ignored ? { sessionIgnored: true as const } : {}),
    truncated: cut,
    superseded,
  };
}
