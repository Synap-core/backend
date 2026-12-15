/**
 * THE REVIEW BUNDLE of ONE output of a session (orchestration W2, "Review a
 * result"): what a person reads before approving a result, in one read.
 *
 *   - `changed`: what changed. For a CODE output (a pull request or branch the
 *     session recorded), its work unit with the state the pod recorded about
 *     the PR; for a POD-DATA output, the records produced for it (the
 *     outcome's evidence) and the proposals that claim it.
 *   - `checks`: the criteria that check this output (with their verdicts), the
 *     PR's checks as the pod recorded them, and the session's devbox jobs.
 *   - `run`: how the run went: its newest runner (verdict, exit, model,
 *     provider), the session's completion summary and the room's last lines.
 *   - `decision`: what is left for the person: the pending proposals that
 *     claim this output (each title says what approving it does) and the
 *     grades owed on it.
 *
 * A COMPOSITION, never a twin: every section is read through the reader the
 * session read already uses (`readSessionOutcomesSection`, `workUnitsSection`
 * + `withPullRequestStates`, `readSessionDevboxJobs`, `loadSessionRunners`,
 * `readSessionRoom`, `readLastCompletion`). The one read of its own is the
 * proposals that claim the output: the claim proposals already carry
 * (`data.expectedKey` / `data.expectedLabel`, written by governance,
 * `permission-check.ts`), matched by THE rule an approval uses
 * (`findClaimedSlotIndex`), never a SQL copy of it.
 *
 * Every read runs at once (`Promise.all`); a section that fails is
 * `{status:'unavailable', reason}`, never an empty one, and never takes the
 * other sections down. The row must already be read through
 * `sessionReadableWhere` by the door.
 */

import {
  and,
  db,
  desc,
  asc,
  drizzleSql,
  eq,
  focusSessions,
  inArray,
  or,
  proposals,
  isNotNull,
} from "@synap/database";
import { buildObjectActionTitle } from "@synap-core/types/vocabulary";
import {
  outcomeSlotKeys,
  type OutcomeCriterion,
  type SessionInput,
  type SessionOutcome,
} from "@synap-core/types/units";
import { createLogger } from "@synap-core/core";
import type { SessionReader } from "../../access/session-visibility.js";
import { extractProposalName } from "../proposals/fingerprint.js";
import { proposalNameDataSql } from "../proposals/proposal-name-sql.js";
import {
  readLastCompletion,
  sessionSlots,
  withPullRequestStates,
  workUnitsSection,
  type ContinuationPacket,
  type PacketSection,
  type PacketWorkUnitItem,
} from "./continuation-packet.js";
import { readSessionRoom, type PacketRoomMessage } from "./room-messages.js";
import { readSessionOutcomesSection } from "./session-outputs.js";
import {
  readSessionDevboxJobs,
  type PacketDevboxJobsSection,
} from "./session-notify.js";
import { loadSessionRunners } from "./session-runners.js";
import { findClaimedSlotIndex } from "./slot-keys.js";

const logger = createLogger({ module: "review-bundle" });

/** At most this many proposals claiming the output are listed (`total` counts all). */
export const REVIEW_PROPOSALS_MAX = 10;
/**
 * At most this many of the session's claim-bearing proposals are read
 * (newest first) to find the ones of the output; past it `truncated` is true
 * and the totals count only those read.
 */
export const REVIEW_CLAIMS_READ = 500;
/** The room's newest lines the bundle carries. */
export const REVIEW_ROOM_LAST = 5;

type Database = typeof db;
type SessionRow = typeof focusSessions.$inferSelect;

export type ReviewSection<T> =
  ({ status: "ok" } & T) | { status: "unavailable"; reason: string };

/** A proposal that claims the output: what approving it does, and where it stands. */
export interface ReviewProposalItem {
  id: string;
  /** Imperative, through the vocabulary: what approving it WILL do. */
  title: string;
  proposalType: string;
  /** pending | approved | rejected | … (the proposal's own status). */
  status: string;
  createdAt: string | null;
  reviewedAt: string | null;
}

/** Proposals of the output: `total` counts every match, `items` the first ones. */
export type ReviewProposalsSection = ReviewSection<{
  total: number;
  /** More claim-bearing proposals than {@link REVIEW_CLAIMS_READ}: totals are a floor. */
  truncated: boolean;
  items: ReviewProposalItem[];
}>;

/** The newest run of the session, as its runner said. */
export interface ReviewRunItem {
  harness: string;
  agentUserId: string | null;
  /** Where it ran, as a person reads it; null = unknown. */
  computer: string | null;
  model: string | null;
  provider: string | null;
  /** What it says it is doing now (`ended` once over). */
  state: string | null;
  live: boolean;
  /** `RUN_VERDICTS` (done | blocked | failed); null = it said none. */
  verdict: string | null;
  exitCode: string | null;
  lastSeenAt: string;
}

export interface SessionReviewBundle {
  version: 1;
  sessionId: string;
  /** The output under review: its key and declared label (from the row). */
  output: {
    key: string;
    label: string;
    kind: string;
    /**
     * `code` = the output is a pull request or branch the session recorded;
     * `pod_data` = anything else (records, documents, decisions).
     */
    reviewKind: "code" | "pod_data";
    /** The outcome as every surface reads it (met, metBy, state, evidence). */
    outcome: ReviewSection<{ outcome: SessionOutcome | null }>;
  };
  changed: {
    /** The output's work unit with the pod's PR facts; `total: 0` for pod data. */
    workUnits: PacketSection<PacketWorkUnitItem>;
    /** The records produced for it (the outcome's evidence). */
    records: ReviewSection<{ items: SessionOutcome["evidence"] }>;
    /** Every proposal that claims it, pending first, newest first. */
    proposals: ReviewProposalsSection;
  };
  checks: {
    /** The criteria that check this output, each with its current verdict. */
    criteria: ReviewSection<{ items: OutcomeCriterion[] }>;
    /** The session's devbox jobs (session-wide: jobs name no output). */
    devboxJobs: PacketDevboxJobsSection;
  };
  run: {
    /** The newest runner; `run: null` = none ever attached. */
    latest: ReviewSection<{ run: ReviewRunItem | null }>;
    /** The session's completion record; null = never completed. */
    completion: ContinuationPacket["lastCompletion"];
    room: ReviewSection<{
      channelId: string | null;
      /** Newest first, at most {@link REVIEW_ROOM_LAST}. */
      last: PacketRoomMessage[];
      hasMore: boolean;
    }>;
  };
  decision: {
    /** The pending proposals that claim the output (their titles say what Approve does). */
    pending: ReviewProposalsSection;
    /** Grades and inputs owed to the person on this output. */
    owed: ReviewSection<{ items: SessionInput[] }>;
  };
}

function iso(v: Date | string | null | undefined): string | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

function unavailable(
  sessionId: string,
  section: string,
  reason: string
): (err: unknown) => { status: "unavailable"; reason: string } {
  return (err) => {
    logger.warn({ err, sessionId, section }, "review bundle: section failed");
    return { status: "unavailable", reason };
  };
}

/**
 * The proposals of the session that CLAIM the slot at `index` of `slots`
 * (the row's raw `expected_outputs`): a proposal claims the slot its
 * `data.expectedKey` / `data.expectedLabel` resolve to under THE rule an
 * approval stamps by (`findClaimedSlotIndex`: key first, then label, then a
 * label that is a key), so a stale key falls back to the label exactly as
 * there. Reads the claim fields of the session's claim-bearing proposals
 * (bounded, {@link REVIEW_CLAIMS_READ}), then the name fields of the first
 * {@link REVIEW_PROPOSALS_MAX} matches only. Pending first, then newest.
 * THROWS on a failed read.
 */
export async function readOutputProposals(
  database: Database,
  sessionId: string,
  slots: readonly unknown[],
  index: number
): Promise<{
  total: number;
  pending: number;
  truncated: boolean;
  items: ReviewProposalItem[];
}> {
  const expectedKey = drizzleSql<
    string | null
  >`${proposals.data}->>'expectedKey'`;
  const expectedLabel = drizzleSql<
    string | null
  >`${proposals.data}->>'expectedLabel'`;
  const claims = await database
    .select({
      id: proposals.id,
      status: proposals.status,
      proposalType: proposals.proposalType,
      targetType: proposals.targetType,
      createdAt: proposals.createdAt,
      reviewedAt: proposals.reviewedAt,
      expectedKey,
      expectedLabel,
    })
    .from(proposals)
    .where(
      and(
        eq(proposals.sessionId, sessionId),
        or(isNotNull(expectedKey), isNotNull(expectedLabel))
      )
    )
    .orderBy(desc(proposals.createdAt), asc(proposals.id))
    .limit(REVIEW_CLAIMS_READ);
  const matched = claims.filter(
    (c) =>
      findClaimedSlotIndex(slots, {
        key: c.expectedKey,
        label: c.expectedLabel,
      }) === index
  );
  const isPending = (c: { status: unknown }) => String(c.status) === "pending";
  // Pending first; the read order (newest first) is kept within each.
  const ordered = [
    ...matched.filter(isPending),
    ...matched.filter((c) => !isPending(c)),
  ];
  const top = ordered.slice(0, REVIEW_PROPOSALS_MAX);
  const names =
    top.length === 0
      ? []
      : await database
          .select({ id: proposals.id, nameData: proposalNameDataSql() })
          .from(proposals)
          .where(
            inArray(
              proposals.id,
              top.map((c) => c.id)
            )
          );
  const nameOf = new Map(
    names.map((n) => [n.id, extractProposalName(n.nameData) ?? null])
  );
  return {
    total: matched.length,
    pending: matched.filter(isPending).length,
    truncated: claims.length >= REVIEW_CLAIMS_READ,
    items: top.map((c) => ({
      id: c.id,
      title: buildObjectActionTitle({
        action: c.proposalType,
        objectKind: c.targetType,
        objectName: nameOf.get(c.id) ?? null,
        mood: "imperative",
      }),
      proposalType: c.proposalType,
      status: String(c.status),
      createdAt: iso(c.createdAt),
      reviewedAt: iso(c.reviewedAt),
    })),
  };
}

/**
 * The review bundle of the output `outputKey` of `row`. `null` when the
 * session declares no OUTCOME with that key (a param or criterion slot is an
 * input, not a result: `outcomeSlotKeys`); the door answers not found.
 */
export async function readSessionReviewBundle(
  row: SessionRow,
  outputKey: string,
  ctx: { userId: string; roster?: boolean; database?: Database }
): Promise<SessionReviewBundle | null> {
  const database = ctx.database ?? db;
  const reader: SessionReader = { userId: ctx.userId, roster: ctx.roster };

  // The output, from the row alone: the outcome slot with that key.
  const raw: readonly unknown[] = Array.isArray(row.expectedOutputs)
    ? row.expectedOutputs
    : [];
  const found = outcomeSlotKeys(raw).find((o) => o.key === outputKey);
  if (!found) return null;
  const slot = raw[found.index] as { label?: unknown; kind?: unknown };
  const label = typeof slot.label === "string" ? slot.label : outputKey;
  const kind = typeof slot.kind === "string" ? slot.kind : "output";

  // Its work unit (pure over the row): a PR or branch makes it a code output.
  const unitsOfSession = workUnitsSection(sessionSlots(row), {
    uncapped: true,
  });
  const ownItems =
    unitsOfSession.status === "ok"
      ? unitsOfSession.items.filter((u) => u.key === outputKey)
      : [];
  const ownUnits: PacketSection<PacketWorkUnitItem> = {
    status: "ok",
    total: ownItems.length,
    items: ownItems,
  };
  const reviewKind = ownItems.length > 0 ? "code" : "pod_data";

  const [outcomes, workUnits, proposalsRead, devboxJobs, runners, room] =
    await Promise.all([
      // Never throws: a failed read is its own `unavailable`.
      readSessionOutcomesSection({
        db: database,
        userId: ctx.userId,
        roster: ctx.roster,
        sessionId: row.id,
      }),
      // A failed PR read marks the unit's `prState` unavailable, never drops it.
      withPullRequestStates(ownUnits, reader, database, {
        sessionsCreatedAt: [row.createdAt],
      }),
      readOutputProposals(database, row.id, raw, found.index)
        .then((r) => ({ status: "ok" as const, ...r }))
        .catch(
          unavailable(
            row.id,
            "proposals",
            "The proposals for this result could not be read."
          )
        ),
      readSessionDevboxJobs(database, reader, row)
        .then((r): PacketDevboxJobsSection => ({ status: "ok", ...r }))
        .catch(
          unavailable(
            row.id,
            "devboxJobs",
            "This session's devbox jobs could not be read."
          )
        ),
      // The newest runner only: most recently seen first.
      loadSessionRunners(row.id, { database, limit: 1 })
        .then((rs): SessionReviewBundle["run"]["latest"] => {
          const r = rs[0];
          return {
            status: "ok",
            run: r
              ? {
                  harness: r.harness,
                  agentUserId: r.agentUserId,
                  computer: r.computer ?? null,
                  model: r.model,
                  provider: r.provider,
                  state: r.state,
                  live: r.live,
                  verdict: r.verdict ?? null,
                  exitCode: r.exitCode ?? null,
                  lastSeenAt: r.lastSeenAt,
                }
              : null,
          };
        })
        .catch(
          unavailable(
            row.id,
            "run",
            "How this session's run went could not be read."
          )
        ),
      readSessionRoom(database, {
        channelId: row.channelId ?? null,
        sessionUserId: row.userId,
        viewerId: ctx.userId,
        limit: REVIEW_ROOM_LAST,
      }).catch(
        unavailable(
          row.id,
          "room",
          "This session's room could not be read, or is not visible to you."
        )
      ),
    ]);

  const outcome =
    outcomes.status === "ok"
      ? (outcomes.outcomes.find((o) => o.key === outputKey) ?? null)
      : null;
  const outcomesFailed = {
    status: "unavailable" as const,
    reason: "This result's outcome could not be read.",
  };

  return {
    version: 1,
    sessionId: row.id,
    output: {
      key: outputKey,
      label,
      kind,
      reviewKind,
      outcome:
        outcomes.status === "ok" ? { status: "ok", outcome } : outcomesFailed,
    },
    changed: {
      workUnits,
      records:
        outcomes.status === "ok"
          ? { status: "ok", items: outcome?.evidence ?? [] }
          : outcomesFailed,
      proposals:
        proposalsRead.status === "ok"
          ? {
              status: "ok",
              total: proposalsRead.total,
              truncated: proposalsRead.truncated,
              items: proposalsRead.items,
            }
          : proposalsRead,
    },
    checks: {
      criteria:
        outcomes.status === "ok"
          ? { status: "ok", items: outcome?.criteria ?? [] }
          : outcomesFailed,
      devboxJobs,
    },
    run: {
      latest: runners,
      completion: readLastCompletion(row),
      room:
        room.status === "ok"
          ? {
              status: "ok",
              channelId: room.channelId,
              last: room.items,
              hasMore: room.hasMore,
            }
          : room,
    },
    decision: {
      pending:
        proposalsRead.status === "ok"
          ? {
              status: "ok",
              total: proposalsRead.pending,
              truncated: proposalsRead.truncated,
              items: proposalsRead.items.filter((p) => p.status === "pending"),
            }
          : proposalsRead,
      owed:
        outcomes.status === "ok"
          ? {
              status: "ok",
              items: outcomes.inputs.filter(
                (i) => i.open && i.blocksOutcomeKey === outputKey
              ),
            }
          : outcomesFailed,
    },
  };
}
