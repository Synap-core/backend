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
 * (`data.expectedKey`, else `data.expectedLabel`, written by governance,
 * `permission-check.ts`), filtered in SQL, bounded, under the session's id.
 *
 * Every read runs at once (`Promise.all`); a section that fails is
 * `{status:'unavailable', reason}`, never an empty one, and never takes the
 * other sections down. The row must already be read through
 * `sessionReadableWhere` by the door.
 */

import {
  and,
  asc,
  count,
  desc,
  eq,
  focusSessions,
  or,
  proposals,
  db,
  drizzleSql,
  type SQL,
} from "@synap/database";
import { buildObjectActionTitle } from "@synap-core/types/vocabulary";
import type {
  OutcomeCriterion,
  SessionInput,
  SessionOutcome,
} from "@synap-core/types/units";
import { createLogger } from "@synap-core/core";
import type { SessionReader } from "../../access/session-visibility.js";
import { extractProposalName } from "../proposals/fingerprint.js";
import {
  readLastCompletion,
  sessionSlots,
  withPullRequestStates,
  workUnitsSection,
  type ContinuationPacket,
  type PacketSection,
  type PacketWorkUnitItem,
} from "./continuation-packet.js";
import { normalizeExpectedLabel } from "./expected-label.js";
import { readSessionRoom, type PacketRoomMessage } from "./room-messages.js";
import { readSessionOutcomesSection } from "./session-outputs.js";
import {
  readSessionDevboxJobs,
  type PacketDevboxJobsSection,
} from "./session-notify.js";
import { loadSessionRunners } from "./session-runners.js";
import { deriveSlotKeys } from "./slot-keys.js";

const logger = createLogger({ module: "review-bundle" });

/** At most this many proposals claiming the output are listed (`total` is exact). */
export const REVIEW_PROPOSALS_MAX = 10;
/** The room's newest lines the bundle carries. */
export const REVIEW_ROOM_LAST = 5;
/** The runners read to find the newest run (a session has a handful). */
const REVIEW_RUNNERS_READ = 20;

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
    proposals: PacketSection<ReviewProposalItem>;
  };
  checks: {
    /** The criteria that check this output, each with its current verdict. */
    criteria: ReviewSection<{ items: OutcomeCriterion[] }>;
    /** The session's devbox jobs (session-wide: jobs name no output). */
    devboxJobs: PacketDevboxJobsSection;
  };
  run: {
    latest: ReviewSection<{ run: ReviewRunItem | null; total: number }>;
    /** The session's completion record; null = never completed. */
    completion: ContinuationPacket["lastCompletion"];
    room: ReviewSection<{
      channelId: string | null;
      /** Newest first. */
      last: PacketRoomMessage[];
      hasMore: boolean;
    }>;
  };
  decision: {
    /** The pending proposals that claim the output (their titles say what Approve does). */
    pending: PacketSection<ReviewProposalItem>;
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
 * The part of `proposals.data` a proposal's NAME is read from
 * (`extractProposalName`): the envelope's `targetName`, and `title`, `name`,
 * `displayName` and `label` of its payload (the nested `data` object when
 * there is one, else the envelope itself), in the same shape.
 */
const NAME_KEYS = ["title", "name", "displayName", "label"] as const;
const nameKeysOf = (from: SQL) =>
  drizzleSql.join(
    NAME_KEYS.map((k) => drizzleSql`${k}::text, ${from}->${k}::text`),
    drizzleSql`, `
  );
const proposalNameDataSql = drizzleSql<unknown>`(case when jsonb_typeof(${proposals.data}->'data') = 'object'
  then jsonb_build_object('data', jsonb_build_object(${nameKeysOf(drizzleSql`${proposals.data}->'data'`)}))
  else jsonb_build_object(${nameKeysOf(drizzleSql`${proposals.data}`)})
  end) || jsonb_build_object('targetName', ${proposals.data}->'targetName')`;

/**
 * The proposals of the session that CLAIM the output: by its key
 * (`data.expectedKey`), else, for a proposal that carries no key, by its
 * declared label (`data.expectedLabel`, trim + casefold — the one label
 * comparison, `normalizeExpectedLabel`). Pending first, then newest. Two
 * bounded queries (the counts by status, the first rows). THROWS on a
 * failed read.
 */
export async function readOutputProposals(
  database: Database,
  sessionId: string,
  claim: { key: string; label: string }
): Promise<{ total: number; pending: number; items: ReviewProposalItem[] }> {
  const label = normalizeExpectedLabel(claim.label) ?? "";
  const where = and(
    eq(proposals.sessionId, sessionId),
    or(
      drizzleSql`${proposals.data}->>'expectedKey' = ${claim.key}`,
      and(
        drizzleSql`${proposals.data}->>'expectedKey' is null`,
        drizzleSql`lower(btrim(${proposals.data}->>'expectedLabel')) = ${label}`
      )
    )
  );
  const isPending = drizzleSql`(${proposals.status} = 'pending')`;
  const [byStatus, rows] = await Promise.all([
    database
      .select({ status: proposals.status, n: count() })
      .from(proposals)
      .where(where)
      .groupBy(proposals.status),
    database
      .select({
        id: proposals.id,
        proposalType: proposals.proposalType,
        targetType: proposals.targetType,
        // Only the keys `extractProposalName` reads, never the whole payload
        // (rule read-performance, `proposal-data-whole`).
        nameData: proposalNameDataSql,
        status: proposals.status,
        createdAt: proposals.createdAt,
        reviewedAt: proposals.reviewedAt,
      })
      .from(proposals)
      .where(where)
      .orderBy(desc(isPending), desc(proposals.createdAt), asc(proposals.id))
      .limit(REVIEW_PROPOSALS_MAX),
  ]);
  return {
    total: byStatus.reduce((n, r) => n + Number(r.n), 0),
    pending: Number(byStatus.find((r) => r.status === "pending")?.n ?? 0),
    items: rows.map((r) => ({
      id: r.id,
      title: buildObjectActionTitle({
        action: r.proposalType,
        objectKind: r.targetType,
        objectName: extractProposalName(r.nameData) ?? null,
        mood: "imperative",
      }),
      proposalType: r.proposalType,
      status: String(r.status),
      createdAt: iso(r.createdAt),
      reviewedAt: iso(r.reviewedAt),
    })),
  };
}

/**
 * The review bundle of the output `outputKey` of `row`. `null` when the
 * session declares no output with that key (the door answers not found).
 */
export async function readSessionReviewBundle(
  row: SessionRow,
  outputKey: string,
  ctx: { userId: string; roster?: boolean; database?: Database }
): Promise<SessionReviewBundle | null> {
  const database = ctx.database ?? db;
  const reader: SessionReader = { userId: ctx.userId, roster: ctx.roster };

  // The output, from the row alone: its declared slot by key.
  const all = sessionSlots(row);
  const index = deriveSlotKeys(all).indexOf(outputKey);
  const slot = index === -1 ? undefined : all[index];
  if (!slot) return null;
  const claim = { key: outputKey, label: slot.label };

  // Its work unit (pure over the row): a PR or branch makes it a code output.
  const unitsOfSession = workUnitsSection(all, { uncapped: true });
  const ownUnits: PacketSection<PacketWorkUnitItem> =
    unitsOfSession.status === "ok"
      ? (() => {
          const items = unitsOfSession.items.filter((u) => u.key === outputKey);
          return { status: "ok", total: items.length, items };
        })()
      : unitsOfSession;
  const reviewKind =
    ownUnits.status === "ok" && ownUnits.total > 0 ? "code" : "pod_data";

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
      readOutputProposals(database, row.id, claim)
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
      loadSessionRunners(row.id, { database, limit: REVIEW_RUNNERS_READ })
        .then((rs): SessionReviewBundle["run"]["latest"] => ({
          status: "ok",
          total: rs.length,
          run: rs[0]
            ? {
                harness: rs[0].harness,
                agentUserId: rs[0].agentUserId,
                computer: rs[0].computer ?? null,
                model: rs[0].model,
                provider: rs[0].provider,
                state: rs[0].state,
                live: rs[0].live,
                verdict: rs[0].verdict ?? null,
                exitCode: rs[0].exitCode ?? null,
                lastSeenAt: rs[0].lastSeenAt,
              }
            : null,
        }))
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
      label: slot.label,
      kind: slot.kind,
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
              last: room.items.slice(0, REVIEW_ROOM_LAST),
              hasMore: room.hasMore || room.items.length > REVIEW_ROOM_LAST,
            }
          : room,
    },
    decision: {
      pending:
        proposalsRead.status === "ok"
          ? {
              status: "ok",
              total: proposalsRead.pending,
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
