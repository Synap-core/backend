/**
 * WHAT A SESSION'S ROOM SHOWS OF ITS WORK (lane E of the channel wave,
 * founder 16 Dec 2026, plan b70cb81c; tRPC `focusSessions.room`, frame read
 * `sessions.room`, frame contract 49): the cards the ONE room (`RoomView`)
 * draws beside its messages, for the session the channel belongs to.
 *
 * It assembles the session's `RoomFacts` and hands them to the ONE
 * derivation (`roomCards`, `@synap-core/types/session-room`): this file reads,
 * it never decides what a card says.
 *
 *   proposals   the proposals filed on the session: the pending ones (oldest
 *               first, at most `SESSION_ROOM_MAX_PENDING_PROPOSALS`), then
 *               the last decided, withdrawn or expired ones (at most
 *               `SESSION_ROOM_MAX_DECIDED_PROPOSALS`), each with its review
 *               graph when it is a graph (`buildProposalGraph`): a plan's
 *               steps come from it;
 *   children    the sessions spawned from it (newest first, at most
 *               `SESSION_ROOM_MAX_CHILDREN`), each with its holder
 *               (`readSessionHolders`), its runners (`loadSessionRunnersFor`),
 *               the role it was handed (`metadata.handedRole`), its room's
 *               newest message and its declared slots;
 *   outcomes    the session's outcomes (`readSessionOutcomesSection`);
 *   workUnits   its recorded PRs and branches with the state the pod
 *               recorded (`readAllWorkUnits`).
 *
 * FLOOR: the channel through the viewer's channel rule (`scopedDb`), then
 * the session it names (`contextObjectType: "focus_session"`, the room's
 * own rule) through `sessionReadableWhere` (owner, or the room's roster on
 * the person's own door). A channel the viewer may not read, or one whose
 * session they may not read, is NOT_FOUND, never told apart from one that
 * does not exist. A channel that is no session's room answers
 * `sessionId: null` with no cards: not a failure. Inside, each section
 * keeps its own floor: the proposals the viewer's proposal floor admits
 * (`proposalUserFloor`, as `proposals.list`), the children they may read,
 * each child's last line only from a room they may read.
 *
 * EMPTY vs FAILED (rules/read-performance): each section is read on its own,
 * together (`Promise.all`); a failed section is `unavailable` with a stable
 * reason (`cards.unavailable`), never "no cards", and never fails the others.
 *
 * COST: the channel, the session, then ONE query per section (the children's
 * holders, runners and last lines each one batched read over at most
 * `SESSION_ROOM_MAX_CHILDREN` sessions): bounded whatever the session's size.
 */
import { TRPCError } from "@trpc/server";
import {
  and,
  asc,
  channels,
  db,
  desc,
  drizzleSql,
  eq,
  focusSessions,
  getRequestGrant,
  inArray,
  isNull,
  links,
  liveLinkWhere,
  messages,
  proposals,
  ProposalStatus,
  users,
  uuidFromTextSql,
  type SQL,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import {
  isCompositeProposalData,
  type StoredProposalData,
} from "@synap-core/types/proposals";
import { resolveSessionTitle } from "@synap-core/types/focus-sessions";
import {
  roomCards,
  SESSION_ROOM_MAX_CHILDREN,
  SESSION_ROOM_MAX_DECIDED_PROPOSALS,
  SESSION_ROOM_MAX_PENDING_PROPOSALS,
  type RoomChildFacts,
  type RoomProposalFacts,
  type RoomSection,
  type RoomSlot,
  type RoomWorkUnitFacts,
  type SessionRoomAnswer,
} from "@synap-core/types/session-room";
import type { SessionOutcome } from "@synap-core/types/units";
import {
  buildObjectActionTitle,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import { UNDECIDED_PROPOSAL_STATUSES } from "@synap-core/types/proposals/attention";
import { AccessContext, scopedDb } from "../../access/index.js";
import { sessionReadableWhere } from "../../access/session-visibility.js";
import { buildProposalGraph } from "../../routers/proposals/display.js";
import { proposalUserFloor } from "../../routers/proposals/scope-conditions.js";
import { channelVisibilityWhere } from "../../utils/channel-visibility.js";
import { sessionHolderReadable } from "../../access/grant-door-fence.js";
import { extractProposalName } from "../proposals/fingerprint.js";
import { requestsNotNamedTo } from "../proposals/record-gate.js";
import { proposalNameDataSql } from "../proposals/proposal-name-sql.js";
import {
  readAllWorkUnits,
  workUnitChangeState,
} from "./continuation-packet.js";
import { readSessionHolders } from "./session-holder.js";
import { readSessionOutcomesSection } from "./session-outputs.js";
import { loadSessionRunnersFor } from "./session-runners.js";

const logger = createLogger({ module: "session-room-read" });

/** The most characters of a child's last line the card carries. */
export const SESSION_ROOM_LAST_LINE_CHARS = 280;

/** Who reads, and on which floor (the room roster only on the person's own door). */
export interface SessionRoomReader {
  userId: string;
  agentUserId?: string | null;
  isHubProtocol?: boolean;
  /** Honour the human-roster read branch (`sessionReadableWhere`). */
  roster?: boolean;
  database?: typeof db;
  now?: Date;
}

type Section<T> = RoomSection<T>;

const unavailable =
  <T>(sessionId: string, section: string): ((err: unknown) => Section<T>) =>
  (err) => {
    logger.warn(
      { err, sessionId, section },
      "session room: section read failed"
    );
    return { status: "unavailable", reason: "read_failed" };
  };

const iso = (v: Date | string | null | undefined): string | null =>
  v == null ? null : v instanceof Date ? v.toISOString() : String(v);

const record = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;

/**
 * The room's cards for the session the channel `channelId` belongs to. A
 * channel the viewer may not read, or a session they may not read, is
 * NOT_FOUND; a channel that is no session's room answers no cards.
 */
export async function readSessionRoom(
  reader: SessionRoomReader,
  channelId: string
): Promise<SessionRoomAnswer> {
  const database = reader.database ?? db;
  const now = reader.now ?? new Date();
  const channel = await scopedDb(AccessContext.from(reader)).findFirst<{
    id: string;
    contextObjectType: string | null;
    contextObjectId: string | null;
  }>(channels, {
    where: eq(channels.id, channelId),
    columns: { id: true, contextObjectType: true, contextObjectId: true },
  });
  if (!channel) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Channel not found or access denied",
    });
  }

  // The session whose room this is: the one the channel names as its
  // context (RoomView's own rule, `contextObjectType: "focus_session"`).
  if (
    channel.contextObjectType !== "focus_session" ||
    !channel.contextObjectId
  ) {
    return { sessionId: null, cards: { items: [], unavailable: [] } };
  }
  const row = await database.query.focusSessions.findFirst({
    where: and(
      eq(focusSessions.id, channel.contextObjectId),
      sessionReadableWhere({
        userId: reader.userId,
        roster: reader.roster ?? false,
      })
    ),
  });
  if (!row) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "This room's session was not found or access denied",
    });
  }

  const sessionReader = {
    userId: reader.userId,
    roster: reader.roster ?? false,
  };
  const [proposalSection, children, outcomes, workUnits] = await Promise.all([
    readRoomProposals(database, reader.userId, row.id).catch(
      unavailable<RoomProposalFacts>(row.id, "proposals")
    ),
    readRoomChildren(database, sessionReader, row.id, now).catch(
      unavailable<RoomChildFacts>(row.id, "children")
    ),
    readSessionOutcomesSection({
      db: database,
      userId: reader.userId,
      roster: reader.roster ?? false,
      sessionId: row.id,
    }).then((s): Section<SessionOutcome> =>
      s.status === "ok"
        ? { status: "ok", items: s.outcomes }
        : { status: "unavailable", reason: s.reason }
    ),
    readAllWorkUnits(row, { ...sessionReader, database })
      .then((s): Section<RoomWorkUnitFacts> =>
        s.status === "ok"
          ? {
              status: "ok",
              items: s.items.map((u) => {
                const changeState = workUnitChangeState(u);
                return {
                  key: u.key,
                  label: u.label,
                  url: u.url,
                  state: u.state,
                  ...(changeState ? { changeState } : {}),
                };
              }),
            }
          : { status: "unavailable", reason: s.reason }
      )
      .catch(unavailable<RoomWorkUnitFacts>(row.id, "workUnits")),
  ]);

  return {
    sessionId: row.id,
    cards: roomCards(
      {
        sessionId: row.id,
        proposals: proposalSection,
        children,
        outcomes,
        workUnits,
      },
      now
    ),
  };
}

/**
 * The proposals filed on the session, pending then decided (each under its
 * own cap), each named by
 * the ONE title reader (imperative) and, when it is a graph, with its review
 * graph (a plan's steps). A graph that cannot be drawn is no plan: the card
 * stays a proposal card, never a broken plan. A list read never selects the
 * whole `data` (rule read-performance, `proposal-data-whole`): it projects
 * the keys the name reads (`proposalNameDataSql`) and the ops the graph
 * draws (`data -> 'operations'`, all `buildProposalGraph` reads).
 */
async function readRoomProposals(
  database: typeof db,
  userId: string,
  sessionId: string
): Promise<Section<RoomProposalFacts>> {
  const read = (statuses: ProposalStatus[], order: SQL, limit: number) =>
    database
      .select({
        id: proposals.id,
        proposalType: proposals.proposalType,
        targetType: proposals.targetType,
        nameData: proposalNameDataSql(),
        operations: drizzleSql<unknown>`${proposals.data} -> 'operations'`,
        createdAt: proposals.createdAt,
        status: proposals.status,
        reviewedAt: proposals.reviewedAt,
        updatedAt: proposals.updatedAt,
      })
      .from(proposals)
      .where(
        and(
          eq(proposals.sessionId, sessionId),
          inArray(proposals.status, statuses),
          // The viewer's proposal floor, as `proposals.list` reads it (its
          // spaces or their own, a Library's for its person only, the key's
          // grant): a request filed on the session in a space the viewer
          // cannot read is not theirs to see here either.
          proposalUserFloor(userId)
        )
      )
      .orderBy(order)
      .limit(limit);
  const [pending, decided] = await Promise.all([
    read(
      [...UNDECIDED_PROPOSAL_STATUSES],
      asc(proposals.createdAt),
      SESSION_ROOM_MAX_PENDING_PROPOSALS
    ),
    read(
      [
        ProposalStatus.APPROVED,
        ProposalStatus.REJECTED,
        ProposalStatus.WITHDRAWN,
        ProposalStatus.EXPIRED,
      ],
      // A move that stamps no review time (an expiry) is dated by its write.
      drizzleSql`coalesce(${proposals.reviewedAt}, ${proposals.updatedAt}) desc`,
      SESSION_ROOM_MAX_DECIDED_PROPOSALS
    ),
  ]);
  const rows = [...pending, ...decided];
  // One about a record the viewer may not read keeps no name and no plan.
  const unnamed = await requestsNotNamedTo(
    rows.map((r) => r.id),
    userId
  );
  return {
    status: "ok",
    items: rows.map((r) => {
      let graph: RoomProposalFacts["graph"] = null;
      const data =
        r.operations == null || unnamed.has(r.id)
          ? null
          : ({ operations: r.operations } as StoredProposalData);
      if (isCompositeProposalData(data)) {
        try {
          graph = buildProposalGraph(data);
        } catch (err) {
          logger.warn(
            { err, proposalId: r.id },
            "session room: a proposal's graph could not be drawn"
          );
        }
      }
      return {
        id: r.id,
        title: buildObjectActionTitle({
          action: r.proposalType,
          objectKind: r.targetType,
          objectName: unnamed.has(r.id)
            ? null
            : (extractProposalName(r.nameData) ?? null),
          mood: "imperative",
        }),
        proposalType: r.proposalType,
        createdAt: iso(r.createdAt),
        status: r.status,
        decidedAt: iso(r.reviewedAt ?? r.updatedAt),
        graph,
      };
    }),
  };
}

/**
 * The sessions spawned from this one (`child --spawned_from--> session`),
 * floored on the viewer, newest first, each with what its card shows. The
 * holders, the runners and the last lines are each ONE batched read over the
 * children; a failed one makes that part of every child unknown
 * (`unavailable`), never "nobody" or "no line".
 */
async function readRoomChildren(
  database: typeof db,
  reader: { userId: string; roster: boolean },
  sessionId: string,
  now: Date
): Promise<Section<RoomChildFacts>> {
  const rows = await database
    .select({
      id: focusSessions.id,
      userId: focusSessions.userId,
      title: focusSessions.title,
      goal: focusSessions.goal,
      status: focusSessions.status,
      channelId: focusSessions.channelId,
      agentIds: focusSessions.agentIds,
      expectedOutputs: focusSessions.expectedOutputs,
      // One key off the metadata, never its whole jsonb.
      handedRole: drizzleSql<unknown>`${focusSessions.metadata}->'handedRole'`,
      startedAt: focusSessions.startedAt,
      closedAt: focusSessions.closedAt,
      updatedAt: focusSessions.updatedAt,
      createdAt: focusSessions.createdAt,
    })
    .from(links)
    .innerJoin(
      focusSessions,
      eq(focusSessions.id, uuidFromTextSql(drizzleSql`${links.fromId}`))
    )
    .where(
      and(
        eq(links.fromType, "session"),
        eq(links.toType, "session"),
        eq(links.linkType, "spawned_from"),
        eq(links.toId, sessionId),
        liveLinkWhere(),
        sessionReadableWhere(reader)
      )
    )
    .orderBy(desc(focusSessions.createdAt))
    .limit(SESSION_ROOM_MAX_CHILDREN);
  if (rows.length === 0) return { status: "ok", items: [] };

  const ids = rows.map((r) => r.id);
  const channelIds = rows
    .map((r) => r.channelId)
    .filter((c): c is string => !!c);
  // Who holds a child and its runners are the person's AGENTS: a key bounded
  // by a grant gets them only when it reads `agent` (as the Hub REST session
  // door gives `holder` and `runners`, `sessionHolderReadable`); otherwise
  // both are absent, never a failed read.
  const readsAgents = sessionHolderReadable(getRequestGrant());
  const [holders, runners, lastLines] = await Promise.all([
    !readsAgents
      ? null
      : readSessionHolders(rows, { ...reader, database, now }).catch(
          (err): null => {
            logger.warn(
              { err, sessionId },
              "session room: holders read failed"
            );
            return null;
          }
        ),
    !readsAgents
      ? null
      : loadSessionRunnersFor(ids, { now, database }).catch((err): null => {
          logger.warn({ err, sessionId }, "session room: runners read failed");
          return null;
        }),
    readLastLines(database, reader.userId, channelIds).catch((err): null => {
      logger.warn({ err, sessionId }, "session room: last lines read failed");
      return null;
    }),
  ]);
  const failed = { status: "unavailable", reason: "read_failed" } as const;

  return {
    status: "ok",
    items: rows.map((r) => {
      const runnerList = runners ? (runners.get(r.id) ?? []) : null;
      return {
        id: r.id,
        title: resolveSessionTitle(r),
        status: r.status,
        statusLabel: resolveStatusLabel(r.status),
        createdAt: iso(r.createdAt),
        ...(readsAgents
          ? {
              holder: holders ? (holders.get(r.id) ?? failed) : failed,
              runners: runnerList
                ? { status: "ok", items: runnerList }
                : failed,
            }
          : {}),
        handedRole: record(r.handedRole),
        lastMessage: !r.channelId
          ? null
          : lastLines
            ? (lastLines.get(r.channelId) ?? null)
            : null,
        slots: Array.isArray(r.expectedOutputs)
          ? (r.expectedOutputs as RoomSlot[])
          : [],
      };
    }),
  };
}

/**
 * Each channel's newest message (not deleted, not ephemeral), with its
 * author's name, only in a channel the viewer may read (the channel floor,
 * `channelVisibilityWhere`): a child the viewer reads may borrow a room
 * they do not, and its line stays there.
 */
async function readLastLines(
  database: typeof db,
  userId: string,
  channelIds: readonly string[]
): Promise<Map<string, NonNullable<RoomChildFacts["lastMessage"]>>> {
  const out = new Map<string, NonNullable<RoomChildFacts["lastMessage"]>>();
  if (channelIds.length === 0) return out;
  const rows = await database
    .selectDistinctOn([messages.channelId], {
      channelId: messages.channelId,
      content: messages.content,
      timestamp: messages.timestamp,
      author: users.name,
    })
    .from(messages)
    .innerJoin(channels, eq(channels.id, messages.channelId))
    .leftJoin(users, eq(users.id, messages.userId))
    .where(
      and(
        inArray(messages.channelId, [...channelIds]),
        isNull(messages.deletedAt),
        eq(messages.ephemeral, false),
        channelVisibilityWhere(userId)
      )
    )
    .orderBy(messages.channelId, desc(messages.timestamp), desc(messages.id));
  for (const m of rows) {
    if (!m.channelId) continue;
    out.set(m.channelId, {
      text: m.content.slice(0, SESSION_ROOM_LAST_LINE_CHARS),
      at: iso(m.timestamp),
      author: m.author ?? null,
    });
  }
  return out;
}
