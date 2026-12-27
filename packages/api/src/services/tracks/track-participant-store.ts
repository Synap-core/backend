/**
 * WHO IS ON A GOAL — the reads and the authority rules (work model W3, 0348).
 *
 *   loadTrackParticipantViews — the participants every track READ returns
 *                               (`TrackView.participants`), with "silent since"
 *                               for delegates who still owe something.
 *   loadGoalJudge             — THE judge of a goal (`goalJudge`,
 *                               @synap-core/types/units): the judge row, else
 *                               the owner. Every authority check reads it.
 *   assertGoalEnder           — only the judge applies a move into done, only
 *                               the owner or the judge one into lost
 *                               (`goalMayDrop`). Called by `applyTrackStatus`
 *                               — the one status write both `setTrackStatus`
 *                               and the `track/update` approval replay run (a
 *                               replay acts as the APPROVER, so the approver
 *                               must hold the seat).
 *   seedGoalOwner             — the owner row a new goal is born with.
 *
 * Kept apart from the doors (`track-participants.ts`) so `tracks-service.ts`
 * can import it without a cycle. A participant row grants NO read (D5-A): the
 * views are read only for goals the caller already read through the access
 * layer.
 */

import { TRPCError } from "@trpc/server";
import {
  and,
  eq,
  getDb,
  inArray,
  isNotNull,
  focusSessions,
  trackParticipants,
  users,
} from "@synap/database";
import type { ProjectTrack, TrackParticipantRow } from "@synap/database/schema";
import { actorDisplayName } from "../../routers/proposals/helper-functions.js";
import { loadActorRows } from "../activity/activity-actors.js";
import {
  goalJudge,
  goalMayDrop,
  goalOwner,
  isOpenCommitment,
  trackStatusCategory,
  type TrackParticipant,
  type TrackParticipantRole,
} from "@synap-core/types/units";

/** The pod db, or the transaction the caller holds. */
type Reader = Pick<Awaited<ReturnType<typeof getDb>>, "select">;

/** The stored rows of ONE goal — read only AFTER the goal's own floor passed. */
export async function goalParticipantRows(
  trackId: string,
  reader?: Reader
): Promise<TrackParticipantRow[]> {
  const db = reader ?? (await getDb());
  return db
    .select()
    .from(trackParticipants)
    .where(eq(trackParticipants.trackId, trackId));
}

/** THE judge of `track` — its judge row, else its owner. */
export async function loadGoalJudge(
  track: Pick<ProjectTrack, "id" | "userId">
): Promise<string> {
  return goalJudge(await goalParticipantRows(track.id), track);
}

/**
 * THE judges of many goals in ONE read — `goalJudge` per goal, keyed by its
 * id (every goal has an entry). What a list's derivation passes to
 * `deriveGoalCriteria`, so a person's grade accepts only when it is the
 * judge's (code-core F2).
 */
export async function loadGoalJudges(
  tracks: ReadonlyArray<Pick<ProjectTrack, "id" | "userId">>
): Promise<Map<string, string>> {
  const seats = await loadGoalSeats(tracks);
  return new Map([...seats].map(([id, s]) => [id, s.judge]));
}

/**
 * THE owner and judge of many goals in ONE read — `goalOwner` and `goalJudge`
 * per goal, keyed by its id (every goal has an entry).
 */
export async function loadGoalSeats(
  tracks: ReadonlyArray<Pick<ProjectTrack, "id" | "userId">>
): Promise<Map<string, { owner: string; judge: string }>> {
  const out = new Map<string, { owner: string; judge: string }>();
  if (tracks.length === 0) return out;
  const db = await getDb();
  const rows = await db
    .select({
      trackId: trackParticipants.trackId,
      role: trackParticipants.role,
      principalId: trackParticipants.principalId,
    })
    .from(trackParticipants)
    .where(
      and(
        inArray(
          trackParticipants.trackId,
          tracks.map((t) => t.id)
        ),
        inArray(trackParticipants.role, ["owner", "judge"])
      )
    );
  for (const t of tracks) {
    const own = rows.filter((r) => r.trackId === t.id);
    out.set(t.id, { owner: goalOwner(own, t), judge: goalJudge(own, t) });
  }
  return out;
}

/** THE owner of `track` — its owner row, else its starter (`goalOwner`). */
export async function loadGoalOwner(
  track: Pick<ProjectTrack, "id" | "userId">
): Promise<string> {
  return goalOwner(await goalParticipantRows(track.id), track);
}

/**
 * THE agent a goal's next run is handed to (plan v5 T2: "goals name who works
 * them") — an AGENT delegate whose commitment is still open: one that
 * ACCEPTED first, else the one asked first (`proposed` / `countered`). Never a
 * delegate who declined, reported the work impossible or is done. `null` when
 * no agent is on the goal. Pure.
 */
export function goalWorkerAgent(
  rows: ReadonlyArray<
    Pick<
      TrackParticipantRow,
      "role" | "principalKind" | "principalId" | "commitmentState" | "createdAt"
    >
  >
): string | null {
  const open = rows
    .filter(
      (r) =>
        r.role === "delegate" &&
        r.principalKind === "agent" &&
        isOpenCommitment(r.commitmentState)
    )
    .sort(
      (a, b) =>
        Number(b.commitmentState === "accepted") -
          Number(a.commitmentState === "accepted") ||
        a.createdAt.getTime() - b.createdAt.getTime()
    );
  return open[0]?.principalId ?? null;
}

/** THE agent `track`'s next run is handed to — {@link goalWorkerAgent}. */
export async function loadGoalWorkerAgent(
  track: Pick<ProjectTrack, "id">
): Promise<string | null> {
  return goalWorkerAgent(await goalParticipantRows(track.id));
}

/** A person's display name, for a sentence — `null` when they have none. */
export async function personName(
  userId: string,
  reader?: Reader
): Promise<string | null> {
  const db = reader ?? (await getDb());
  const [row] = await db
    .select({ name: users.name })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row?.name?.trim() || null;
}

/**
 * Who may END a goal. Only its JUDGE applies a move into done (a close); only
 * its OWNER or JUDGE one into lost (a drop — `goalMayDrop`, the rule every
 * surface's Drop reads). `deciderUserId` is the person whose act it is: the
 * actor on the direct path, the APPROVER on an approval replay. Every other
 * move keeps W1's rule (a person with write access). An agent's close or drop
 * never reaches here unreviewed: it is a proposal (`lifecycleMove` humanOnly
 * for a close, `forcePropose` for a drop), and its approval is checked here
 * against the approver.
 */
export async function assertGoalEnder(
  track: Pick<ProjectTrack, "id" | "userId" | "name">,
  to: string,
  deciderUserId: string,
  reader?: Reader
): Promise<void> {
  const category = trackStatusCategory(to);
  if (category !== "done" && category !== "lost") return;
  const rows = await goalParticipantRows(track.id, reader);
  const judge = goalJudge(rows, track);
  if (category === "done") {
    if (judge === deciderUserId) return;
    const who = (await personName(judge, reader)) ?? "Its judge";
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `Only this goal's judge can close it. ${who} judges "${track.name}" — ask them to close it, or to approve the close.`,
    });
  }
  const may = goalMayDrop({
    track,
    participants: rows,
    viewerId: deciderUserId,
    viewerIsAgent: false,
  });
  if (may === "allowed") return;
  const owner = goalOwner(rows, track);
  const ownerName = (await personName(owner, reader)) ?? "its owner";
  const judgeName =
    judge === owner ? null : ((await personName(judge, reader)) ?? "its judge");
  throw new TRPCError({
    code: "FORBIDDEN",
    message: `Only this goal's owner or judge can drop it. Ask ${ownerName}${judgeName ? ` or ${judgeName}` : ""} to drop "${track.name}", or to approve the drop.`,
  });
}

/**
 * The PERSON who owns a goal started by `starterId`: the starter, unless the
 * starter is an AGENT (a pod-wide agent key started it) — then the person the
 * agent belongs to, else the project's owner. The same rule 0348's backfill
 * applies to existing goals.
 */
export async function resolveGoalOwnerPerson(
  starterId: string,
  projectOwnerId: string
): Promise<string> {
  const db = await getDb();
  const [starter] = await db
    .select({ userType: users.userType, createdBy: users.createdByUserId })
    .from(users)
    .where(eq(users.id, starterId))
    .limit(1);
  if (starter?.userType !== "agent") return starterId;
  if (starter.createdBy) {
    const [creator] = await db
      .select({ userType: users.userType })
      .from(users)
      .where(eq(users.id, starter.createdBy))
      .limit(1);
    if (creator?.userType === "human") return starter.createdBy;
  }
  return projectOwnerId;
}

/**
 * The owner row a NEW goal is born with (`startTrack`, on creation only).
 * Idempotent: a goal that already has its owner keeps it. `ownerPersonId` —
 * a goal made from an entity ("Make it a goal") is owned by the person behind
 * the entity, already resolved and checked (`assertGoalSource`); the person
 * who started it is then who decided the row.
 */
export async function seedGoalOwner(
  track: Pick<ProjectTrack, "id" | "userId">,
  projectOwnerId: string,
  ownerPersonId?: string | null
): Promise<void> {
  const owner =
    ownerPersonId ??
    (await resolveGoalOwnerPerson(track.userId, projectOwnerId));
  const db = await getDb();
  await db
    .insert(trackParticipants)
    .values({
      trackId: track.id,
      principalKind: "person",
      principalId: owner,
      role: "owner",
      decidedBy: ownerPersonId ? track.userId : owner,
    })
    .onConflictDoNothing();
}

/**
 * WHO IS ON A REOPENED GOAL (R8, W5): the new version is born with the closed
 * one's people — never with whoever pressed "reopen" as its owner.
 *
 *   owner, judge  — copied as they were (the owner is resolved like a birth
 *                   when the old goal predates its owner row);
 *   delegates     — come back ASKED (`proposed`) with their commitment text:
 *                   they re-accept for the new version (what they accepted
 *                   was about the closed one's work);
 *   integrator    — copied (the shape CHECK gives no role but a delegate a
 *                   commitment state).
 *
 * Reports, counters, acknowledgements and escalations are NOT carried: they
 * were about the closed version. `decidedBy` is the person who reopened it.
 * Called by `startTrack` on creation only, instead of {@link seedGoalOwner};
 * idempotent on the role indexes.
 */
export async function carryGoalParticipants(
  from: Pick<ProjectTrack, "id" | "userId">,
  to: Pick<ProjectTrack, "id">,
  decidedBy: string,
  projectOwnerId: string
): Promise<void> {
  const rows = await goalParticipantRows(from.id);
  const owner =
    rows.find((r) => r.role === "owner")?.principalId ??
    (await resolveGoalOwnerPerson(from.userId, projectOwnerId));
  const carried = rows
    .filter((r) => r.role !== "owner")
    .map((r) => ({
      trackId: to.id,
      principalKind: r.principalKind,
      principalId: r.principalId,
      role: r.role,
      commitment: r.commitment,
      commitmentState: r.role === "delegate" ? ("proposed" as const) : null,
      decidedBy,
    }));
  const db = await getDb();
  await db
    .insert(trackParticipants)
    .values([
      {
        trackId: to.id,
        principalKind: "person",
        principalId: owner,
        role: "owner",
        decidedBy,
      },
      ...carried,
    ])
    .onConflictDoNothing();
}

const iso = (d: Date | string | null | undefined): string | null =>
  d ? new Date(d).toISOString() : null;

/**
 * One stored row as every read returns it (`silentSince` and `displayName`
 * filled by the caller — `null` = not known, never invented).
 */
export function toTrackParticipant(
  row: TrackParticipantRow,
  silentSince: string | null = null,
  displayName: string | null = null
): TrackParticipant {
  return {
    id: row.id,
    principalKind: row.principalKind,
    principalId: row.principalId,
    displayName,
    role: row.role,
    commitment: row.commitment ?? null,
    commitmentState: row.commitmentState ?? null,
    counterText: row.counterText ?? null,
    reportedReason: row.reportedReason ?? null,
    reportedAt: iso(row.reportedAt),
    acknowledgedAt: iso(row.acknowledgedAt),
    decidedBy: row.decidedBy,
    decidedAt: iso(row.decidedAt)!,
    createdAt: iso(row.createdAt)!,
    silentSince,
  };
}

const ROLE_ORDER: Record<TrackParticipantRole, number> = {
  owner: 0,
  judge: 1,
  delegate: 2,
  integrator: 3,
};

/**
 * "Silent since" for a delegate who still OWES the goal something (an open
 * commitment): the latest of — when they were added, their own last answer on
 * the commitment, and the last change of a session of this goal they work in
 * (a person: a session they own; an agent: a session whose roster names it).
 * A session's `updated_at` moves on anyone's touch, so it reads "the work they
 * are on moved", not a proof of their own act. `null` for every other row.
 */
export function silentSinceOf(
  row: TrackParticipantRow,
  sessions: ReadonlyArray<{
    userId: string;
    agentIds: string[] | null;
    updatedAt: Date | string;
  }>
): string | null {
  if (row.role !== "delegate" || !isOpenCommitment(row.commitmentState)) {
    return null;
  }
  let last = new Date(row.createdAt).getTime();
  if (row.decidedBy === row.principalId) {
    last = Math.max(last, new Date(row.decidedAt).getTime());
  }
  for (const s of sessions) {
    const theirs =
      row.principalKind === "agent"
        ? (s.agentIds ?? []).includes(row.principalId)
        : s.userId === row.principalId;
    if (theirs) last = Math.max(last, new Date(s.updatedAt).getTime());
  }
  return new Date(last).toISOString();
}

/**
 * The names of goal participants, for a whole list in one users read (plus
 * one read of the computers agents run on) — the same `actorDisplayName` the
 * session roster and the proposals use. An id with no users row, or a row
 * with nothing to name it by, is absent — never its id.
 */
export async function participantDisplayNames(
  principalIds: Iterable<string>
): Promise<Map<string, string>> {
  const rows = await loadActorRows(principalIds);
  if (rows.size === 0) return new Map();
  // Loaded on use: the computer roster pulls the permission ladder
  // (machine-connect), which this store — reached from goal-content and the
  // tracks service at init — must not drag into every importer.
  const { loadMachineNames } = await import("../machine-roster.js");
  const hostNames = await loadMachineNames(
    [...rows.values()].flatMap((r) => (r.hostUserId ? [r.hostUserId] : []))
  );
  const out = new Map<string, string>();
  for (const [id, row] of rows) {
    const name = actorDisplayName(
      row as Parameters<typeof actorDisplayName>[0],
      hostNames
    )?.trim();
    if (name) out.set(id, name);
  }
  return out;
}

/**
 * The participants of `tracks`, keyed by track id. `tracks` are rows the
 * caller already READ through the access layer (`getTrack` / `listTracks`):
 * a participant is exactly as visible as its goal (the `track_participants`
 * VisibilityRule says the same), so the rows are read by those ids. Every
 * goal has an entry; a goal with no stored rows reads `[]`.
 *
 * Each carries its `displayName`, named HERE for the whole list at once (one
 * users read, plus one read of the computers agents run on): the same
 * `actorDisplayName` the session roster and the proposals use, so a person
 * reads as on every other surface and an agent as "Claude Code on devbox".
 * A principal with no users row, or a row with nothing to name it by, reads
 * `null` — never its id.
 */
export async function loadTrackParticipantViews(
  tracks: ReadonlyArray<Pick<ProjectTrack, "id" | "status">>
): Promise<Map<string, TrackParticipant[]>> {
  const out = new Map<string, TrackParticipant[]>(
    tracks.map((t) => [t.id, []])
  );
  if (tracks.length === 0) return out;
  const ids = tracks.map((t) => t.id);
  const db = await getDb();
  const rows = await db
    .select()
    .from(trackParticipants)
    .where(inArray(trackParticipants.trackId, ids));
  const names = await participantDisplayNames(rows.map((r) => r.principalId));
  // An ENDED goal owes nothing more: its delegates are never "silent".
  const ended = new Set(
    tracks
      .filter((t) => {
        const c = trackStatusCategory(t.status);
        return c === "done" || c === "lost";
      })
      .map((t) => t.id)
  );
  const owing = rows.filter(
    (r) =>
      r.role === "delegate" &&
      isOpenCommitment(r.commitmentState) &&
      !ended.has(r.trackId)
  );
  // Only the TIMES of the goal's sessions are read, for "silent since" — never
  // their content, which keeps its own floor (`session-visibility.ts`).
  const sessions =
    owing.length === 0
      ? []
      : await db
          .select({
            trackId: focusSessions.trackId,
            userId: focusSessions.userId,
            agentIds: focusSessions.agentIds,
            updatedAt: focusSessions.updatedAt,
          })
          .from(focusSessions)
          .where(
            and(
              isNotNull(focusSessions.trackId),
              inArray(focusSessions.trackId, [
                ...new Set(owing.map((r) => r.trackId)),
              ])
            )
          );
  for (const row of rows) {
    const list = out.get(row.trackId);
    if (!list) continue;
    list.push(
      toTrackParticipant(
        row,
        ended.has(row.trackId)
          ? null
          : silentSinceOf(
              row,
              sessions.filter((s) => s.trackId === row.trackId)
            ),
        names.get(row.principalId) ?? null
      )
    );
  }
  for (const list of out.values()) {
    list.sort(
      (a, b) =>
        ROLE_ORDER[a.role] - ROLE_ORDER[b.role] ||
        a.createdAt.localeCompare(b.createdAt)
    );
  }
  return out;
}
