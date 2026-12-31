/**
 * Pod hygiene CLEANUP PACK — the scanner half: a reviewable pack PROPOSED to the
 * human, never applied.
 *
 * Per human owner, ONE pending `pod_hygiene/cleanup_pack` proposal (schema 3,
 * the item model in `@synap-core/types/pod-hygiene`, `origin: "scan"`) listing:
 *   - `close_session`  work sessions the reaper already marked `stale`, with no
 *                      activity for STALE_SESSION_DAYS;
 *   - `withdraw_ask`   asks the person still owes on a session that ENDED
 *                      (closed, failed) or went STALE, last active over
 *                      ENDED_ASK_DAYS ago: nothing else ever retires them (a
 *                      cancel does, a close does not). A stale session's asks
 *                      need not wait for it to be closed first (founder
 *                      decision a93a7086, Q8);
 *   - `archive_automation` the automation-health warden folded in (W-B4): an
 *                      enabled, producer-backed automation past the warden's
 *                      grace that never ran (`findZeroRunAutomations`). An
 *                      agent's one is packed for the person who made the agent;
 *   - `retire_profile` active, non-system kinds older than KIND_MIN_AGE_DAYS with
 *                      zero live entities pod-wide AND a retire preflight that
 *                      passes — a kind it would refuse is counted, never packed,
 *                      so a reviewer never approves a guaranteed refusal;
 *   - `retire_agent`   (why `same_place`, 0530) each agent that shares its place
 *                      with an OLDER agent of the same person and program, while
 *                      the pod keeps 0395's identity index because of them
 *                      (`samePlaceCandidates`), measured by the action's own
 *                      `inspect`. Only those: the idle reasons stay an
 *                      analysis's to file.
 * Old proposals are NOT packed: an expiry cannot be taken back (FD1).
 *
 * An agent files its own pack of what its analysis found through
 * `pod_hygiene.propose_pack` (`./propose-pack.ts`, `origin: "analysis"`). The
 * don't-nag rule below reads every pack, whoever filed it; the cron's
 * supersede only ever recalls its OWN (scan) packs.
 *
 * Lives in @synap/api because the session KIND is an api-owned SSOT; the jobs
 * worker reaches it through the `registerCleanupPackRunner` IoC slot.
 *
 * ── Why ONE pack with per-item reject, not N proposals ───────────────────────
 * The reviewer's unit of work is "tidy my pod", and `proposals.rejectItem` is
 * generic over any proposal's `data`. A pack only retires, each item is
 * independent, and one refused item must not undo the others — so the
 * composite plan machinery (all-or-none compensation for creates) does not fit.
 *
 * ── Don't nag (item-level, modelled on the automation-health warden) ─────────
 * Refs are id-keyed (`stableItemRef`), so a decision about an object outlives
 * the pack it was made in. See `suppressedRefs` for the rule.
 *
 * ── Supersede ────────────────────────────────────────────────────────────────
 * A pack left undecided for SUPERSEDE_AFTER_DAYS is WITHDRAWN — the filer
 * recalling its own stale ask — with `data.supersededBy`, WITHOUT `reviewedAt`,
 * and whatever is still worth tidying is refiled fresh.
 *
 * Owner rule: the session's `userId`; a workspace kind's workspace OWNER, a
 * user-scoped kind's `userId`. Shared kinds with no home workspace have no single
 * human owner and are NOT packed (counted). Agent principals never own a pack.
 */

import {
  db,
  and,
  eq,
  lt,
  gte,
  ne,
  or,
  inArray,
  drizzleSql,
  focusSessions,
  proposals,
  profiles,
  entities,
  workspaces,
  users,
  ProposalStatus,
  ProfileScope,
  agentPlaceGroups,
  insertPendingProposal,
  owedSlotWhere,
  transitionProposal,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import {
  CLEANUP_PACK_SCHEMA,
  CLEANUP_PACK_ACTIONS,
  CLEANUP_ACTION_SUBJECT_KIND,
  CLEANUP_ACTION_REVERSIBLE,
  KEEP_DAYS,
  MAX_ASKS_PER_PACK,
  MAX_ITEMS_PER_ACTION,
  MAX_ITEMS_PER_PACK,
  maxItemsForAction,
  SUPERSEDE_AFTER_DAYS,
  describeCleanupAction,
  readPackItems,
  stableItemRef,
  type CleanupItemOrigin,
  type CleanupPackAction,
  type CleanupPackItem,
} from "@synap-core/types/pod-hygiene";
import {
  isItemAccepted,
  readItemDispositions,
} from "@synap-core/types/proposals/item-pack";
import { shortenTitle } from "@synap-core/types/titles";
import {
  resolveSessionTitle,
  type SessionStatus,
} from "@synap-core/types/focus-sessions";
import { discardProposalSourceBlob } from "../../utils/store-entity-source-blob.js";
import { markProposalNotificationsActioned } from "../../notifications/mark-proposal-notifications-actioned.js";
import { sessionKindWhere } from "../focus-sessions/session-kind.js";
import { owedAsks } from "../discover/loose-ends.js";
import { findZeroRunAutomations } from "../proposals/automation-health.js";
import {
  inspectProfileRetirement,
  profilesWithPendingRetire,
} from "./retire-profile.js";

const logger = createLogger({ module: "pod-hygiene-cleanup-pack" });

export const STALE_SESSION_DAYS = 30;
/** Read by the diagnose section. Old proposals are not packed: an expiry cannot be taken back. */
export const OLD_PROPOSAL_DAYS = 30;
export const KIND_MIN_AGE_DAYS = 30;
/**
 * An ended or idle session's leftover asks settle this long (since its last
 * activity) before they are packed.
 */
export const ENDED_ASK_DAYS = 7;
/**
 * The session statuses whose owed asks a pack may withdraw: ended (`closed`,
 * `failed`) or `stale` — the reapers' "quiet past its window", which a write
 * reopens (founder decision a93a7086, Q8: one approval retires the questions
 * of ended or stale sessions). Read by the scan, the agent's filing door and
 * the approval, so the three cannot fork. A stale session that is reopened
 * reads what was withdrawn and may ask again.
 */
export const ASK_SETTLED_SESSION_STATUSES: readonly SessionStatus[] = [
  "closed",
  "failed",
  "stale",
];
/** Ended or idle sessions read for leftover asks in one scan. */
const ENDED_ASK_SESSIONS_CAP = 500;
/** A refused item is left to settle this long before it is proposed again. */
export const REFUSED_SETTLE_DAYS = 7;
/** A pack rejected whole silences every item in it this long. */
export const REJECTED_PACK_SILENCE_DAYS = 30;
/** Safety cap: packs filed in one run. */
export const MAX_PACKS_PER_RUN = 100;

const DAY_MS = 24 * 60 * 60 * 1000;

const PACK_REASONING =
  "Found by the pod hygiene scan. Nothing is applied until you approve, and every item is checked again when you do. Leaving an item out keeps it: it will not be proposed again for a while.";

/** One packable item and the human who reviews it. */
export interface CleanupCandidate {
  item: CleanupPackItem;
  ownerUserId: string;
}

/** The stored `data` of a schema-3 pack — no `changeType`, no `properties`. */
export interface CleanupPackData {
  schema: typeof CLEANUP_PACK_SCHEMA;
  /** Who found its items: the cron (`scan`) or an agent's analysis. */
  origin: CleanupItemOrigin;
  /** An analysis pack: the agent that filed it and the session it ran in. */
  filedBy?: { agentUserId: string | null; sessionId: string | null };
  sourceId: string;
  summary: string;
  reasoning: string;
  items: CleanupPackItem[];
  truncated: Record<CleanupPackAction, number>;
  thresholds: {
    staleSessionDays: number;
    endedAskDays: number;
    kindMinAgeDays: number;
    keepDays: typeof KEEP_DAYS;
    refusedSettleDays: number;
    rejectedPackSilenceDays: number;
    supersedeAfterDays: number;
  };
  generatedAt: string;
}

// ── Pure ─────────────────────────────────────────────────────────────────────

const iso = (value: Date | string): string => new Date(value).toISOString();

/** Longest-idle first: last activity when known, else creation. */
function idleSince(item: CleanupPackItem): number {
  return Date.parse(item.evidence.lastActivityAt ?? item.evidence.createdAt);
}

/**
 * PURE: candidates → the pack's items. At most `maxItemsForAction` per action
 * (`MAX_ITEMS_PER_ACTION`, a light one-line action may fill the pack) and
 * `MAX_ITEMS_PER_PACK` in all — except `withdraw_ask`, up to MAX_ASKS_PER_PACK
 * on its own budget (a backlog of moot questions retires in one approval,
 * founder decision a93a7086 Q8; why asks and only asks: `MAX_ASKS_PER_PACK`).
 * Everything cut is counted in `truncated`, never dropped silently, and its
 * refs come back in `cutRefs` so a filer can queue exactly those for the next
 * pack.
 *
 * `order`: `oldest-first` (the cron's: the longest-idle thing goes first) or
 * `as-filed` (an agent's analysis: the filer already put its strongest first,
 * so a cut takes the tail, not the newest).
 */
export function buildCleanupPackItems(
  candidates: readonly CleanupCandidate[],
  order: "oldest-first" | "as-filed" = "oldest-first"
): {
  items: CleanupPackItem[];
  truncated: Record<CleanupPackAction, number>;
  cutRefs: string[];
} {
  const items: CleanupPackItem[] = [];
  const cutRefs: string[] = [];
  const truncated = {} as Record<CleanupPackAction, number>;
  // Items the person judges one by one: every action but `withdraw_ask`.
  let judged = 0;
  for (const action of CLEANUP_PACK_ACTIONS) {
    const filed = candidates
      .map((c) => c.item)
      .filter((i) => i.action === action);
    const mine =
      order === "as-filed"
        ? filed
        : [...filed].sort((a, b) => idleSince(a) - idleSince(b));
    const asks = action === "withdraw_ask";
    const take = asks
      ? Math.min(mine.length, MAX_ASKS_PER_PACK)
      : Math.min(
          mine.length,
          maxItemsForAction(action),
          MAX_ITEMS_PER_PACK - judged
        );
    if (!asks) judged += take;
    truncated[action] = mine.length - take;
    items.push(...mine.slice(0, take));
    cutRefs.push(...mine.slice(take).map((i) => i.ref));
  }
  return { items, truncated, cutRefs };
}

/** PURE: the pack title, one shared-vocabulary clause per non-empty group. */
export function buildCleanupPackSummary(
  items: readonly CleanupPackItem[]
): string {
  const clauses = CLEANUP_PACK_ACTIONS.map(
    (action) =>
      [action, items.filter((i) => i.action === action).length] as const
  )
    .filter(([, n]) => n > 0)
    .map(([action, n], i) => {
      const clause = describeCleanupAction(action, n);
      return i === 0
        ? clause
        : clause.charAt(0).toLowerCase() + clause.slice(1);
    });
  return `Tidy your pod: ${clauses.join(", ")}`;
}

/** A stored pack row, as the don't-nag rule and the supersede read it. */
export interface PackRow {
  status: string;
  createdAt: Date;
  reviewedAt: Date | null;
  data: unknown;
}

export type SuppressionReason = "open" | "kept" | "refused" | "rejectedPack";

/** PURE: who filed a stored pack. A pack with no `origin` is the cron's (v1, v2). */
export function packOrigin(data: unknown): CleanupItemOrigin {
  return data &&
    typeof data === "object" &&
    (data as { origin?: unknown }).origin === "analysis"
    ? "analysis"
    : "scan";
}

/** PURE: an undecided pack this old is superseded instead of left to block. */
export function isSupersedable(row: PackRow, now: Date): boolean {
  return (
    row.status === ProposalStatus.PENDING &&
    row.createdAt.getTime() < now.getTime() - SUPERSEDE_AFTER_DAYS * DAY_MS
  );
}

/**
 * PURE — THE don't-nag RULE: which item refs must not be proposed again, and why.
 *
 *   kept          left out as ACCEPTED (reason code `accepted`, "keep it as
 *                 it is") in ANY pack, whatever its status or age: no expiry
 *   open          named in a pending pack that is not yet supersedable
 *   rejectedPack  in a pack REJECTED whole within REJECTED_PACK_SILENCE_DAYS
 *   kept          left out (`dispositions[ref].status === "reject"`) in a pack
 *                 decided within KEEP_DAYS for the item's subject kind, or
 *                 applied and then undone on its own (`reverted`) in it
 *   refused       refused at apply in a pack decided within REFUSED_SETTLE_DAYS
 *
 * "Decided" is a STATUS (approved / rejected) with `reviewedAt` inside the
 * window — never `reviewedAt` alone, because the proposer withdraw door stamps
 * it too. Expired and withdrawn packs buy no silence: an expiry is not a
 * decision. v1 packs carry positional refs that name no object, so they buy
 * none either.
 *
 * The SQL read that feeds this only bounds the rows. This function is the rule,
 * so deleting any arm of it is visible to a test (the warden's lesson: a guard
 * living only in a WHERE clause is invisible to every mocked query).
 */
export function suppressedRefs(
  rows: readonly PackRow[],
  now: Date
): Map<string, SuppressionReason> {
  const out = new Map<string, SuppressionReason>();
  const mark = (ref: string, reason: SuppressionReason) => {
    if (!out.has(ref)) out.set(ref, reason);
  };
  const within = (at: Date | null, days: number) =>
    at instanceof Date && at.getTime() >= now.getTime() - days * DAY_MS;

  for (const row of rows) {
    const items = readPackItems(row.data).items.filter((i) => !i.legacy);
    if (items.length === 0) continue;

    // A person's "keep it as it is" outlives the pack it was said in.
    for (const i of items) {
      if (isItemAccepted(row.data, i.ref)) mark(i.ref, "kept");
    }

    if (row.status === ProposalStatus.PENDING) {
      if (isSupersedable(row, now)) continue;
      for (const i of items) mark(i.ref, "open");
      continue;
    }

    const decided =
      row.status === ProposalStatus.APPROVED ||
      row.status === ProposalStatus.REJECTED;
    if (!decided) continue;

    const data = (row.data ?? {}) as {
      dispositions?: Record<string, { status?: string } | undefined>;
      outcomes?: unknown;
    };
    const outcomes =
      data.outcomes &&
      typeof data.outcomes === "object" &&
      !Array.isArray(data.outcomes)
        ? (data.outcomes as Record<string, { outcome?: string } | undefined>)
        : undefined;
    for (const i of items) {
      if (
        row.status === ProposalStatus.REJECTED &&
        within(row.reviewedAt, REJECTED_PACK_SILENCE_DAYS)
      ) {
        mark(i.ref, "rejectedPack");
        continue;
      }
      const keepDays =
        KEEP_DAYS[CLEANUP_ACTION_SUBJECT_KIND[i.action as CleanupPackAction]];
      if (
        data.dispositions?.[i.ref]?.status === "reject" &&
        within(row.reviewedAt, keepDays)
      ) {
        mark(i.ref, "kept");
        continue;
      }
      if (
        outcomes?.[i.ref]?.outcome === "reverted" &&
        within(row.reviewedAt, keepDays)
      ) {
        mark(i.ref, "kept");
        continue;
      }
      if (
        outcomes?.[i.ref]?.outcome === "refused" &&
        within(row.reviewedAt, REFUSED_SETTLE_DAYS)
      ) {
        mark(i.ref, "refused");
      }
    }
  }
  return out;
}

/**
 * PURE: every item ref a person left out as ACCEPTED ("keep it as it is"),
 * across the rows given. The metric twin of the don't-nag rule's first arm.
 */
export function acceptedRefsOf(
  rows: readonly { data: unknown }[]
): Set<string> {
  const out = new Set<string>();
  for (const row of rows) {
    for (const [ref, d] of Object.entries(readItemDispositions(row.data))) {
      if (d?.status === "reject" && d.reasonCode === "accepted") out.add(ref);
    }
  }
  return out;
}

// ── DB tier ──────────────────────────────────────────────────────────────────

/** SQL: the pack holds at least one item left out as accepted. */
const HAS_ACCEPTED_ITEM = drizzleSql`jsonb_path_exists(${proposals.data}, '$.dispositions.* ? (@.reasonCode == "accepted")')`;

/**
 * Every cleanup pack item a person left out as ACCEPTED, pod-wide or for one
 * owner — for metrics ("how much did the person keep as it is"). Reads every
 * pack that holds one, whatever its age or status.
 */
export async function acceptedItemRefs(
  opts: { ownerUserId?: string } = {}
): Promise<Set<string>> {
  const rows = await db
    // Only the key this reads (rule read-performance): never the whole
    // `data` over every pack that ever kept an item.
    .select({
      data: drizzleSql<unknown>`jsonb_build_object('dispositions', ${proposals.data} -> 'dispositions')`,
    })
    .from(proposals)
    .where(
      and(
        eq(proposals.targetType, "pod_hygiene"),
        eq(proposals.proposalType, "cleanup_pack"),
        HAS_ACCEPTED_ITEM,
        ...(opts.ownerUserId
          ? [eq(proposals.subjectUserId, opts.ownerUserId)]
          : [])
      )
    );
  return acceptedRefsOf(rows);
}

export function cutoffIso(now: Date, days: number): string {
  // postgres.js: never bind a Date — bind the ISO string.
  return new Date(now.getTime() - days * DAY_MS).toISOString();
}

export interface StoredPack extends PackRow {
  id: string;
  ownerUserId: string;
  /** The agent that filed an analysis pack; null for the cron's. */
  agentUserId: string | null;
}

/**
 * Every pack the don't-nag rule or a supersede can act on — SQL-bounded only.
 * Read by the cron and by the agent filing door (`propose-pack.ts`).
 */
export async function loadPackRows(now: Date): Promise<StoredPack[]> {
  const widest = Math.max(
    ...Object.values(KEEP_DAYS),
    REFUSED_SETTLE_DAYS,
    REJECTED_PACK_SILENCE_DAYS
  );
  const rows = await db
    .select({
      id: proposals.id,
      status: proposals.status,
      createdAt: proposals.createdAt,
      reviewedAt: proposals.reviewedAt,
      // The keys the don't-nag rule and the supersede read, never the whole
      // `data` (rule read-performance). `items` is whole: the shared reader
      // validates each item before its ref counts (at most
      // MAX_ITEMS_PER_PACK + MAX_ASKS_PER_PACK per pack).
      data: drizzleSql<unknown>`jsonb_build_object(
        'schema', ${proposals.data} -> 'schema',
        'origin', ${proposals.data} -> 'origin',
        'items', ${proposals.data} -> 'items',
        'dispositions', ${proposals.data} -> 'dispositions',
        'outcomes', ${proposals.data} -> 'outcomes'
      )`,
      subjectUserId: proposals.subjectUserId,
      targetId: proposals.targetId,
      agentUserId: proposals.agentUserId,
    })
    .from(proposals)
    .where(
      and(
        eq(proposals.targetType, "pod_hygiene"),
        eq(proposals.proposalType, "cleanup_pack"),
        or(
          eq(proposals.status, ProposalStatus.PENDING),
          // An accepted item is kept with no expiry: its pack is read at any age.
          HAS_ACCEPTED_ITEM,
          and(
            inArray(proposals.status, [
              ProposalStatus.APPROVED,
              ProposalStatus.REJECTED,
            ]),
            gte(
              proposals.reviewedAt,
              drizzleSql`${cutoffIso(now, widest)}::timestamptz`
            )
          )
        )
      )
    );
  return rows.map((r) => ({
    id: r.id,
    ownerUserId: r.subjectUserId ?? r.targetId,
    agentUserId: r.agentUserId ?? null,
    status: r.status,
    createdAt: new Date(r.createdAt),
    reviewedAt: r.reviewedAt ? new Date(r.reviewedAt) : null,
    data: r.data,
  }));
}

/** A zero-entity kind before its retire preflight has run. */
export interface KindCandidate {
  profileId: string;
  name: string;
  ownerUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface GatheredCandidates {
  sessions: CleanupCandidate[];
  asks: CleanupCandidate[];
  automations: CleanupCandidate[];
  /** Agents sharing a place with an older one (0530, `retire_agent` same_place). */
  agents: CleanupCandidate[];
  kinds: KindCandidate[];
  /** Found but not packable: no single human owner. */
  unowned: { sharedKinds: number; automations: number };
}

export async function gatherCleanupCandidates(
  now: Date
): Promise<GatheredCandidates> {
  const sessions: CleanupCandidate[] = [];
  const asks: CleanupCandidate[] = [];
  const automationItems: CleanupCandidate[] = [];
  const kinds: KindCandidate[] = [];
  const unowned = { sharedKinds: 0, automations: 0 };

  const sessionRows = await db
    .select({
      id: focusSessions.id,
      userId: focusSessions.userId,
      title: focusSessions.title,
      goal: focusSessions.goal,
      createdAt: focusSessions.createdAt,
      updatedAt: focusSessions.updatedAt,
    })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.status, "stale"),
        lt(
          focusSessions.updatedAt,
          drizzleSql`${cutoffIso(now, STALE_SESSION_DAYS)}::timestamptz`
        ),
        sessionKindWhere("work")
      )
    );
  for (const s of sessionRows) {
    sessions.push({
      ownerUserId: s.userId,
      item: {
        ref: stableItemRef("close_session", s.id),
        action: "close_session",
        subject: {
          kind: CLEANUP_ACTION_SUBJECT_KIND.close_session,
          id: s.id,
          name: s.title ?? shortenTitle(s.goal, 120),
        },
        evidence: {
          createdAt: iso(s.createdAt ?? s.updatedAt),
          lastActivityAt: iso(s.updatedAt),
        },
        reversible: CLEANUP_ACTION_REVERSIBLE.close_session,
        risk: "low",
        // Apply-time re-validation: the session must still be idle SINCE this.
        snapshot: { updatedAt: iso(s.updatedAt) },
        origin: "scan",
      },
    });
  }

  // Asks left owed on ENDED or STALE sessions, one item per ask.
  const endedRows = await db
    .select({
      id: focusSessions.id,
      userId: focusSessions.userId,
      title: focusSessions.title,
      goal: focusSessions.goal,
      createdAt: focusSessions.createdAt,
      updatedAt: focusSessions.updatedAt,
      expectedOutputs: focusSessions.expectedOutputs,
    })
    .from(focusSessions)
    .where(
      and(
        inArray(focusSessions.status, [...ASK_SETTLED_SESSION_STATUSES]),
        lt(
          focusSessions.updatedAt,
          drizzleSql`${cutoffIso(now, ENDED_ASK_DAYS)}::timestamptz`
        ),
        owedSlotWhere()
      )
    )
    // SESSION-KIND-LENS-EXEMPT: an ask is owed whatever its session's kind.
    .limit(ENDED_ASK_SESSIONS_CAP);
  for (const s of endedRows) {
    const sessionTitle = resolveSessionTitle(s);
    for (const ask of owedAsks(s.expectedOutputs)) {
      asks.push({
        ownerUserId: s.userId,
        item: {
          ref: stableItemRef("withdraw_ask", s.id, ask.key),
          action: "withdraw_ask",
          subject: {
            kind: CLEANUP_ACTION_SUBJECT_KIND.withdraw_ask,
            id: s.id,
            name: `${shortenTitle(ask.label, 80)} · ${sessionTitle}`,
          },
          slot: { key: ask.key },
          evidence: {
            createdAt: iso(ask.owedSince ?? s.createdAt ?? s.updatedAt),
            lastActivityAt: iso(s.updatedAt),
          },
          reversible: CLEANUP_ACTION_REVERSIBLE.withdraw_ask,
          risk: "low",
          snapshot: { updatedAt: iso(s.updatedAt) },
          origin: "scan",
        },
      });
    }
  }

  // Never-run automations: the warden's one rule. An agent's automation is
  // packed for the person who made that agent.
  const findings = await findZeroRunAutomations(now);
  const authorIds = [...new Set(findings.map((f) => f.createdBy))];
  const agentMaker = new Map(
    authorIds.length === 0
      ? []
      : (
          await db
            .select({ id: users.id, maker: users.createdByUserId })
            .from(users)
            .where(
              and(inArray(users.id, authorIds), eq(users.userType, "agent"))
            )
        ).map((u) => [u.id, u.maker] as const)
  );
  for (const f of findings) {
    const owner = agentMaker.has(f.createdBy)
      ? agentMaker.get(f.createdBy)
      : f.createdBy;
    if (!owner) {
      unowned.automations += 1;
      continue;
    }
    automationItems.push({
      ownerUserId: owner,
      item: {
        ref: stableItemRef("archive_automation", f.automationId),
        action: "archive_automation",
        subject: {
          kind: CLEANUP_ACTION_SUBJECT_KIND.archive_automation,
          id: f.automationId,
          name: f.name,
        },
        evidence: { createdAt: f.createdAt, lastActivityAt: null },
        reversible: CLEANUP_ACTION_REVERSIBLE.archive_automation,
        risk: "low",
        snapshot: { updatedAt: f.createdAt },
        origin: "scan",
      },
    });
  }

  const kindRows = await db
    .select({
      id: profiles.id,
      slug: profiles.slug,
      displayName: profiles.displayName,
      scope: profiles.scope,
      userId: profiles.userId,
      workspaceId: profiles.workspaceId,
      ownerId: workspaces.ownerId,
      createdAt: profiles.createdAt,
      updatedAt: profiles.updatedAt,
    })
    .from(profiles)
    .leftJoin(workspaces, eq(workspaces.id, profiles.workspaceId))
    .where(
      and(
        eq(profiles.isActive, true),
        ne(profiles.scope, ProfileScope.SYSTEM),
        eq(profiles.profileKind, "kind"),
        lt(
          profiles.createdAt,
          drizzleSql`${cutoffIso(now, KIND_MIN_AGE_DAYS)}::timestamptz`
        ),
        drizzleSql`NOT EXISTS (SELECT 1 FROM ${entities} e WHERE e.profile_id = ${profiles.id} AND e.deleted_at IS NULL)`
      )
    );
  const alreadyRetiring = await profilesWithPendingRetire(
    kindRows.map((k) => k.id)
  );
  for (const k of kindRows) {
    if (alreadyRetiring.has(k.id)) continue;
    const owner = k.workspaceId
      ? k.ownerId
      : k.scope === "user"
        ? k.userId
        : null;
    if (!owner) {
      unowned.sharedKinds += 1;
      continue;
    }
    kinds.push({
      profileId: k.id,
      name: k.displayName,
      ownerUserId: owner,
      createdAt: iso(k.createdAt),
      updatedAt: iso(k.updatedAt),
    });
  }

  // Agent principals never own a pack — an agent cannot approve one anyway
  // (the review ladder's agent-class floor), so a pack for it is a dead row.
  const ownerIds = [
    ...new Set([
      ...sessions.map((c) => c.ownerUserId),
      ...asks.map((c) => c.ownerUserId),
      ...automationItems.map((c) => c.ownerUserId),
      ...kinds.map((k) => k.ownerUserId),
    ]),
  ];
  const agentIds =
    ownerIds.length === 0
      ? new Set<string>()
      : new Set(
          (
            await db
              .select({ id: users.id })
              .from(users)
              .where(
                and(inArray(users.id, ownerIds), eq(users.userType, "agent"))
              )
          ).map((u) => u.id)
        );

  const byHuman = <T extends { ownerUserId: string }>(list: T[]) =>
    list.filter((c) => !agentIds.has(c.ownerUserId));
  return {
    sessions: byHuman(sessions),
    asks: byHuman(asks),
    automations: byHuman(automationItems),
    agents: byHuman(await samePlaceCandidates()),
    kinds: byHuman(kinds),
    unowned,
  };
}

/**
 * The extra agents of each place that holds several (0530): every agent of a
 * group but its oldest (the one every finder takes), measured by the
 * `retire_agent` handler's own `inspect` and kept only when it says
 * `same_place`. None once the place index holds: no place can hold two.
 */
export async function samePlaceCandidates(): Promise<CleanupCandidate[]> {
  const groups = await agentPlaceGroups(db);
  if (groups.length === 0) return [];
  const { getCleanupAction } = await import("./actions/index.js");
  const handler = getCleanupAction("retire_agent");
  if (!handler) return [];
  const out: CleanupCandidate[] = [];
  for (const g of groups) {
    for (const extra of g.agents.slice(1)) {
      const inspection = await handler.inspect({
        ownerUserId: g.personId,
        subjectId: extra.id,
        qualifier: null,
        params: {} as never,
      });
      if (!inspection.ok) continue;
      const why = inspection.evidence.facts?.find((f) => f.key === "why");
      if (why?.value !== "same_place") continue;
      out.push({
        ownerUserId: g.personId,
        item: {
          ref: stableItemRef("retire_agent", extra.id),
          action: "retire_agent",
          subject: {
            kind: CLEANUP_ACTION_SUBJECT_KIND.retire_agent,
            id: extra.id,
            name: inspection.subjectName,
          },
          evidence: inspection.evidence,
          reversible: CLEANUP_ACTION_REVERSIBLE.retire_agent,
          risk: inspection.risk ?? "low",
          snapshot: inspection.snapshot,
          origin: "scan",
        },
      });
    }
  }
  return out;
}

/**
 * Run the retire preflight for a kind and build its item from the evidence.
 * `null` when the preflight would refuse — that kind is counted, never packed.
 */
export async function preflightKindItem(
  k: KindCandidate
): Promise<CleanupPackItem | null> {
  const inspection = await inspectProfileRetirement(k.profileId);
  if (!inspection || inspection.decision.verdict !== "retirable") return null;
  const d = inspection.dependents;
  return {
    ref: stableItemRef("retire_profile", k.profileId),
    action: "retire_profile",
    subject: {
      kind: CLEANUP_ACTION_SUBJECT_KIND.retire_profile,
      id: k.profileId,
      name: k.name,
    },
    evidence: {
      createdAt: k.createdAt,
      lastActivityAt: null,
      records: d.entities,
      dependents: {
        views: d.views,
        automations: d.automations,
        relationTypes: d.profileRelations,
        facets: d.liveFacets,
      },
    },
    reversible: CLEANUP_ACTION_REVERSIBLE.retire_profile,
    risk: "low",
    snapshot: { updatedAt: k.updatedAt },
    origin: "scan",
  };
}

/**
 * Withdraw an undecided pack the filer is replacing. `withdrawn` is "retracted by
 * its own proposer" — here the filer recalling its own stale ask. `reviewedAt`
 * is deliberately NOT set: a supersede is not a decision and buys no silence.
 * PENDING is re-asserted, so a pack the owner decided meanwhile is never touched.
 */
export async function supersedePack(
  id: string,
  supersededBy: string | null,
  now: Date
): Promise<boolean> {
  // Why it ended is the stamp's reason (the end line says it); never a
  // sentence stored as `withdrawReason`, which reads as its author's words.
  const rows = await transitionProposal(db, {
    to: ProposalStatus.WITHDRAWN,
    ended: supersededBy
      ? { reason: "superseded", supersededBy }
      : { reason: "request_changed" },
    set: {
      updatedAt: now,
      data: drizzleSql`COALESCE(${proposals.data}, '{}'::jsonb) || jsonb_build_object('supersededBy', ${supersededBy}::text)`,
    },
    where: and(
      eq(proposals.id, id),
      eq(proposals.status, ProposalStatus.PENDING)
    ),
  }).returning({ id: proposals.id, data: proposals.data });
  if (rows.length === 0) return false;
  markProposalNotificationsActioned([id]);
  // WITHDRAWN is terminal: the same discard every terminal door makes. A no-op
  // for a pack (it stages no source blob); `null` because, like the expiry
  // scanners, the filer acts as no user.
  await discardProposalSourceBlob({
    database: db,
    userId: null,
    proposalData: rows[0]!.data,
  });
  return true;
}

export interface FileCleanupPacksResult {
  owners: number;
  filed: number;
  superseded: number;
  suppressed: Record<SuppressionReason, number>;
  capped: number;
  unowned: { sharedKinds: number; automations: number };
  notPacked: { refusedByPreflight: number };
}

/**
 * The scanner. Per owner: files ONE pack of the items no rule suppresses, and
 * withdraws that owner's supersedable packs in favour of it. At most
 * MAX_PACKS_PER_RUN owners per run. NEVER applies anything.
 */
export async function fileCleanupPacks(
  now: Date = new Date()
): Promise<FileCleanupPacksResult> {
  const packRows = await loadPackRows(now);
  const suppressed = suppressedRefs(packRows, now);
  const { sessions, asks, automations, agents, kinds, unowned } =
    await gatherCleanupCandidates(now);

  const suppressedCounts: Record<SuppressionReason, number> = {
    open: 0,
    kept: 0,
    refused: 0,
    rejectedPack: 0,
  };
  const isFree = (ref: string): boolean => {
    const why = suppressed.get(ref);
    if (why) suppressedCounts[why] += 1;
    return !why;
  };
  const pushTo = <T>(map: Map<string, T[]>, owner: string, value: T) => {
    const list = map.get(owner) ?? [];
    list.push(value);
    map.set(owner, list);
  };

  // Every candidate that needs no preflight: sessions, asks, automations.
  const readyByOwner = new Map<string, CleanupCandidate[]>();
  for (const c of [...sessions, ...asks, ...automations, ...agents]) {
    if (isFree(c.item.ref)) pushTo(readyByOwner, c.ownerUserId, c);
  }
  const kindsByOwner = new Map<string, KindCandidate[]>();
  for (const k of kinds) {
    if (isFree(stableItemRef("retire_profile", k.profileId))) {
      pushTo(kindsByOwner, k.ownerUserId, k);
    }
  }
  const stalePacksByOwner = new Map<string, StoredPack[]>();
  for (const row of packRows) {
    // The cron recalls only its own packs: an agent's analysis pack is that
    // agent's to supersede (`propose-pack.ts`).
    if (isSupersedable(row, now) && packOrigin(row.data) === "scan")
      pushTo(stalePacksByOwner, row.ownerUserId, row);
  }

  const owners = [
    ...new Set([
      ...readyByOwner.keys(),
      ...kindsByOwner.keys(),
      ...stalePacksByOwner.keys(),
    ]),
  ].sort();

  let filed = 0;
  let superseded = 0;
  let refusedByPreflight = 0;
  for (const ownerUserId of owners.slice(0, MAX_PACKS_PER_RUN)) {
    const candidates: CleanupCandidate[] = [
      ...(readyByOwner.get(ownerUserId) ?? []),
    ];
    // Kinds: preflight oldest first until the action cap is full. A kind the
    // retire preflight would refuse is counted and never packed.
    const ownerKinds = (kindsByOwner.get(ownerUserId) ?? []).sort(
      (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)
    );
    let packedKinds = 0;
    let checked = 0;
    for (const k of ownerKinds) {
      if (packedKinds >= MAX_ITEMS_PER_ACTION) break;
      checked += 1;
      const item = await preflightKindItem(k);
      if (!item) {
        refusedByPreflight += 1;
        continue;
      }
      candidates.push({ item, ownerUserId });
      packedKinds += 1;
    }
    const { items, truncated } = buildCleanupPackItems(candidates);
    truncated.retire_profile += ownerKinds.length - checked;

    let newPackId: string | null = null;
    if (items.length > 0) {
      const data: CleanupPackData = {
        schema: CLEANUP_PACK_SCHEMA,
        origin: "scan",
        sourceId: ownerUserId,
        summary: buildCleanupPackSummary(items),
        reasoning: PACK_REASONING,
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
      try {
        const { proposal } = await insertPendingProposal({
          workspaceId: null,
          targetType: "pod_hygiene",
          targetId: ownerUserId,
          proposalType: "cleanup_pack",
          data: data as unknown as Record<string, unknown>,
          createdBy: ownerUserId,
          proposedByUserId: null,
          // OWNER FLOOR (0248): the owner IS the subject of their own pack.
          subjectUserId: ownerUserId,
        });
        newPackId = proposal.id;
        filed += 1;
      } catch (err) {
        logger.error(
          { err, ownerUserId },
          "cleanup-pack: failed to file pack, skipping"
        );
        // Keep the old pack: the owner must never be left with nothing to decide.
        continue;
      }
    }

    for (const stale of stalePacksByOwner.get(ownerUserId) ?? []) {
      if (await supersedePack(stale.id, newPackId, now)) superseded += 1;
    }
  }

  return {
    owners: owners.length,
    filed,
    superseded,
    suppressed: suppressedCounts,
    capped: Math.max(0, owners.length - MAX_PACKS_PER_RUN),
    unowned,
    notPacked: { refusedByPreflight },
  };
}
