/**
 * Focus-session READ visibility — the ONE predicate every session read scopes
 * by (founder decision C, 2026-09-25).
 *
 * A session is readable by:
 *
 *   1. its OWNER (`focus_sessions.user_id = me`), OR
 *   2. a HUMAN on the roster of the session's OWN room — a `channel_members` row
 *      with `member_kind = 'human'` on the channel that is BOTH the session's
 *      `channel_id` AND stamped by the session-room mint (`ensureSessionChannel`)
 *      `context_object_type = 'focus_session'`, `context_object_id = <this
 *      session>`, and whose `users` row is a human.
 *
 * Both branches are narrowed by the caller's workspace lens exactly as the old
 * `workspaceOwned` rule narrowed the owner branch — a lens only ever narrows.
 *
 * READ ONLY. Membership grants SEEING the session (page, outputs, criteria,
 * plan, usage, document, evaluations). Every WRITE stays owner-only: the write
 * doors keep their `eq(focusSessions.userId, …)` floor on purpose. One
 * exception, `mayWriteInSession`: recording an output, what a turn used, how a
 * run ended and asking for the room follow who takes part. Proposal
 * review rights are untouched (`canReviewProposal`, workspace roles).
 *
 * Why BOTH the FK and the stamp — each alone is forgeable:
 *   - the FK alone: a session can BORROW an existing channel (a client team
 *     channel, the chat it started in). Keying on it would hand the session to
 *     everyone on that borrowed channel's roster.
 *   - the stamp alone: the stamp is NOT written only by the mint. The
 *     `channel.ensure` capability takes `contextObjectType` as a free string
 *     and creates a thread OWNED BY THE CALLER stamped with any type + id, and
 *     `room-people` then lets that caller (the channel's owner) seat humans on
 *     it — so a workspace member who learns a session id could mint a
 *     "focus_session/<victim>" room, seat themselves, and read the session.
 *   The mint writes the stamp AND points the session's `channel_id` at the room
 *   in one transaction; only the session's owner can move `channel_id`. The
 *   pair therefore names exactly THIS session's own room.
 *
 * Why `member_kind = 'human'` AND `users.user_type = 'human'`: an agent on the
 * roster gains nothing from this rule (an agent reads through its principal's
 * grants, never through a seat). Both columns are checked so a mis-enrolled
 * agent row (`enrollRoomMember` takes the kind from its caller) still cannot
 * open a session.
 *
 * Deliberately NOT a branch: `project_members`, workspace membership, channel
 * roster of a BORROWED channel. Filing a session into a project does not share
 * it (option B was rejected: it would retroactively expose every filed session).
 *
 */
import { createLogger } from "@synap-core/core";
import { grantReadPredicate } from "./grant-read.js";
import {
  and,
  asc,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  notExists,
  or,
  sql,
  type AnyColumn,
  type SQL,
} from "drizzle-orm";
import { alias, QueryBuilder } from "drizzle-orm/pg-core";
import { db } from "@synap/database";
import { belongsToRoomSpace } from "@synap/database/channel-visibility";
import {
  artifacts,
  channelMembers,
  channels,
  ChannelMemberKind,
  documents,
  focusSessions,
  sessionEvaluations,
  sessionRunners,
  users,
} from "@synap/database/schema";
import { SESSION_DOCUMENT_LABEL } from "../services/session-document/label.js";
import { workspaceLensWhere } from "../utils/user-visible-where.js";
import { SESSION_ROOM_CONTEXT_TYPE } from "../utils/channel-visibility.js";

const logger = createLogger({ module: "session-visibility" });

type WorkspaceLens = string | string[] | null | undefined;

/** Subqueries only — never executed on their own. */
const qb = new QueryBuilder();

/**
 * The ids of every session whose MINTED room seats `userId` as a human — an
 * UNCORRELATED subquery on purpose: the relational query builder
 * (`db.query.focusSessions.findFirst`) aliases the outer table
 * (`"focusSessions"`), and a correlated reference to `focus_sessions.id` inside
 * a subquery is not rewritten to that alias ("invalid reference to FROM-clause
 * entry"). `outer.id IN (…)` keeps the only outer reference at top level.
 */
function rosterSessionIds(userId: string) {
  const seats = rosterSeats(eq(channelMembers.memberId, userId), userId).as(
    "seats"
  );
  return qb.select({ id: seats.sessionId }).from(seats);
}

/** A person's seat in a session room holds while they belong to its space. */
const seatHoldsInRoom = (person: string | AnyColumn): SQL =>
  or(isNull(channels.workspaceId), belongsToRoomSpace(person))!;

/**
 * The ONE join that says "a human seat on a session's own minted room" —
 * `(sessionId, memberId)` pairs narrowed by `narrow`. Both the read predicate
 * and the audience helper below go through it. `person` is whose seats they
 * are, when `narrow` keeps one person's.
 */
function rosterSeats(
  narrow: SQL,
  person: string | AnyColumn = channelMembers.memberId
) {
  return (
    qb
      .select({
        sessionId: focusSessions.id,
        memberId: channelMembers.memberId,
      })
      .from(channelMembers)
      .innerJoin(channels, eq(channels.id, channelMembers.channelId))
      // The room must be the session's OWN channel (FK) AND carry the mint's
      // stamp naming that session — see the module doc for why each alone leaks.
      .innerJoin(
        focusSessions,
        and(
          eq(focusSessions.channelId, channels.id),
          eq(focusSessions.id, channels.contextObjectId)
        )
      )
      .innerJoin(users, eq(users.id, channelMembers.memberId))
      .where(
        and(
          eq(channels.contextObjectType, SESSION_ROOM_CONTEXT_TYPE),
          narrow,
          eq(channelMembers.memberKind, ChannelMemberKind.HUMAN),
          eq(users.userType, "human"),
          seatHoldsInRoom(person)
        )
      )
  );
}

/**
 * `userId` is a HUMAN seat on the roster of the room minted for the session
 * whose id is `sessionIdColumn` (defaults to `focus_sessions.id`).
 */
export function sessionRosterMemberWhere(
  userId: string,
  sessionIdColumn: AnyColumn = focusSessions.id
): SQL {
  return inArray(sessionIdColumn, rosterSessionIds(userId));
}

/**
 * {@link sessionRosterMemberWhere} for ONE `focus_sessions` row, as a probe
 * correlated on that row: the same predicates as {@link rosterSeats}, with the
 * session it joins being the outer row itself (its id is the key, so both
 * name the same row).
 *
 * ONLY for a subquery whose own FROM is `focus_sessions`, built by the query
 * builder: a relational root aliases the table (see {@link rosterSessionIds}),
 * so every other door keeps the `IN` form. Keep the two in step.
 */
function rosterSeatOnSessionRow(userId: string): SQL {
  return exists(
    qb
      .select({ one: sql`1` })
      .from(channels)
      .innerJoin(channelMembers, eq(channelMembers.channelId, channels.id))
      .innerJoin(users, eq(users.id, channelMembers.memberId))
      .where(
        and(
          // FK AND stamp, as in `rosterSeats`: each alone leaks.
          eq(channels.id, focusSessions.channelId),
          eq(channels.contextObjectId, focusSessions.id),
          eq(channels.contextObjectType, SESSION_ROOM_CONTEXT_TYPE),
          eq(channelMembers.memberId, userId),
          eq(channelMembers.memberKind, ChannelMemberKind.HUMAN),
          eq(users.userType, "human"),
          seatHoldsInRoom(userId)
        )
      )
  );
}

/**
 * Everyone who may READ `sessionId` on a human door: its owner plus each human
 * seat for which {@link sessionReadableWhere} holds (so the workspace floor
 * applies too). For fan-out (e.g. a realtime push audience) — never a grant on
 * its own. One derivation: candidates come from the same seat join, and each
 * is confirmed through the read predicate itself. Throws on a failed read.
 */
export async function sessionReaderIds(sessionId: string): Promise<string[]> {
  const [session] = await db
    .select({ userId: focusSessions.userId })
    .from(focusSessions)
    .where(eq(focusSessions.id, sessionId))
    .limit(1);
  if (!session) return [];
  const r = rosterSeats(eq(focusSessions.id, sessionId)).as("r");
  const seats = await db.select({ memberId: r.memberId }).from(r);
  const out = new Set<string>([session.userId]);
  for (const { memberId } of seats) {
    if (out.has(memberId)) continue;
    const [ok] = await db
      .select({ id: focusSessions.id })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.id, sessionId),
          sessionReadableWhere({ userId: memberId, roster: true })
        )
      )
      .limit(1);
    if (ok) out.add(memberId);
  }
  return [...out];
}

/**
 * Who is asking, and through which kind of door.
 *
 * `roster` says whether this read honours the roster branch. v1 grants it to
 * HUMAN doors only: a request carrying an agent key (`agentUserId` set — Hub
 * REST, MCP, a delegated tRPC call) reads owner-only, exactly as before
 * decision C ("agents on the roster gain nothing new"; widening the agent doors
 * is a separate, explicit call). It DEFAULTS TO FALSE, so a service reached by
 * a caller that says nothing keeps the pre-decision owner-only answer — the
 * widening is opt-in per door, never inherited by accident.
 */
export interface SessionReader {
  userId: string;
  /** Workspace lens — narrows both branches. */
  lens?: WorkspaceLens;
  /** Honour the human-roster branch. Default false (owner-only). */
  roster?: boolean;
}

/**
 * THE session read predicate: owner OR (human door) human roster member. Use it
 * in every session READ; never in a write.
 *
 * - The OWNER branch is the bare owner floor the read doors always used — with
 *   `roster: false` this predicate is byte-for-byte the old `eq(userId)`.
 * - The MEMBER branch is additionally floored on the session's workspace
 *   (`workspaceLensWhere`): a seat outlives nothing — a person removed from the
 *   workspace stops reading its sessions even if the roster row lingers.
 * - A `lens`, when given, narrows BOTH branches (a lens only ever narrows).
 */
export function sessionReadableWhere(reader: SessionReader): SQL {
  return readableWhere(reader, sessionRosterMemberWhere);
}

/** The body of {@link sessionReadableWhere}; `seated` is the roster's form. */
function readableWhere(
  reader: SessionReader,
  seated: (userId: string) => SQL
): SQL {
  const { userId, lens, roster = false } = reader;
  const owner = eq(focusSessions.userId, userId);
  const base = roster
    ? or(
        owner,
        and(
          seated(userId),
          workspaceLensWhere(focusSessions.workspaceId, userId, lens)
        )
      )!
    : owner;
  const scoped =
    lens === undefined
      ? base
      : and(base, workspaceLensWhere(focusSessions.workspaceId, userId, lens))!;
  // W1 — the calling key's grant (`session` subject). Narrow-only; covers the
  // ~20 session doors that read through this helper rather than scopedDb.
  const grant = grantReadPredicate(focusSessions);
  return grant ? and(scoped, grant)! : scoped;
}

/**
 * The agent-lineage set, the same shape as `ownAgentUserIds`
 * (agent-identity-service), app agents included: an app's proposals are its
 * owner's review queue like any of their agents'. Built here rather than
 * imported: that service's import graph (key grants, agent connect…) would
 * load into every session read door and the tests that mock their database.
 * Read by the session rule below and the record rule (`record-gate.ts`).
 */
export const ownAgentsOf = (userId: string) =>
  qb
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.userType, "agent"), eq(users.createdByUserId, userId)));

/**
 * The session rule for DECIDING a proposal filed in (or about) a session, and
 * for the redaction that must agree with it: {@link sessionReadableWhere}, OR
 * (human door only) the session is owned by an AGENT principal that `reader`
 * created (`users.user_type = 'agent'` AND `users.created_by_user_id = me`),
 * floored on the session's workspace exactly like the roster branch.
 *
 * Why: an agent's writes are filed in sessions the pod mints for it (receipt /
 * derived sessions, `resolveOrCreateAgentProposalSession`), and when the write's
 * principal is the agent itself that session is owned by the AGENT. Its human
 * is then neither owner nor roster, so the session rung refused every proposal
 * the agent filed there: "Only people in this session can approve this
 * proposal" (live: proposal 1e193849, 2026-11-02). The 2026-10-27 fix exempted
 * only held-writes packs; this covers the ordinary proposals beside them. The
 * person who owns the agent can already decide its work through the ladder's
 * owner rung (`agentCreatedByUserId`); this keeps the session rung from
 * refusing them first.
 *
 * NOT the general read rule: the ~50 session read doors (lists, inboxes,
 * status) keep {@link sessionReadableWhere}, so agent sessions do not start
 * appearing in a person's session lists. Widening those is a separate call.
 * Agent doors (`roster: false`) get no new branch — owner-only, as before.
 * The key grant (W1) narrows the new branch too.
 */
export function sessionDecidableWhere(reader: SessionReader): SQL {
  const readable = sessionReadableWhere(reader);
  if (!reader.roster) return readable;
  const { userId, lens } = reader;
  const ownedByOwnAgent = and(
    inArray(focusSessions.userId, ownAgentsOf(userId)),
    workspaceLensWhere(focusSessions.workspaceId, userId, lens)
  )!;
  const grant = grantReadPredicate(focusSessions);
  return or(readable, grant ? and(ownedByOwnAgent, grant)! : ownedByOwnAgent)!;
}

/**
 * Does a request context honour the roster branch? A HUMAN door does; an agent
 * key (`agentUserId` set) does not (v1) — nor does any Hub Protocol caller
 * (`isHubProtocol`, set only by the agent-key auth middleware), which
 * `AccessContext.from` already routes to the AGENT factory. Without the second
 * check a Hub REST door that re-enters a tRPC router without an
 * `agentUserId` (e.g. `GET /proposals/:id`) read as a human door.
 *
 * One opt-in exception, `personRoster`: a Hub door acting as the PERSON
 * (their own app token, after `rejectAgentReviewer`) sets it on the context
 * it builds, so the person keeps the human doors' roster there (the CRM's
 * send, founder 9 Nov 2026). Never honoured with an acting agent; no door
 * sets it for an agent or integration key.
 */
export function rosterReadFor(ctx: {
  agentUserId?: string | null;
  isHubProtocol?: boolean;
  personRoster?: boolean;
}): boolean {
  if (ctx.agentUserId) return false;
  return !ctx.isHubProtocol || ctx.personRoster === true;
}

/**
 * A session's DOCUMENT (the one `getOrCreateSessionDocument` designates: its
 * title is the session's name, its body the closing report) is as readable as
 * the session. Returns a NARROWING conjunct for a `documents` read: true for
 * every document that is not the designated document of a session `reader`
 * may not read. Composes with the document's own rule by AND — it never
 * widens.
 *
 * CORRELATED on the document id (`NOT EXISTS … ref_id = <document>.id`), not
 * `id NOT IN (every unreadable session document)`. The uncorrelated set has to
 * be built in full on every read, however few rows it filters: Postgres hashed
 * the ~2.7k session-document artifacts against all 56k sessions (each tested
 * for readability, the roster join included) to filter TWO title rows: ~330 ms
 * of a 335 ms read, the pod's top statements (live, 22 Dec 2026, by-id title
 * reads of 1–8 documents, ~55 min of DB time since 7 Dec). Correlated, the
 * planner probes `idx_artifacts_session_ref_id` (0567) per candidate row for a
 * few ids and still hashes the whole set once for a long list. Rows are
 * identical: the old set held no NULL (`ref_id IS NOT NULL`) and the document
 * id is a NOT NULL key, so `id NOT IN S` and "no row of S equals id" agree.
 *
 * The outer reference sits inside a builder subquery, which a relational
 * query does not re-alias. That is safe here (unlike `rosterSessionIds`)
 * because every caller passes the real `documents.id` and the relational root
 * alias of `documents` is its own name (`from "documents" "documents"`).
 */
export function sessionDocumentReadableWhere(
  documentIdColumn: AnyColumn,
  reader: SessionReader
): SQL {
  // `artifacts.ref_id` is TEXT (it names any renderable kind); the uuid id is
  // cast to compare, the same direction the artifact rows were written.
  return notExists(
    qb
      .select({ one: sql`1` })
      .from(artifacts)
      .where(
        and(
          eq(artifacts.refId, sql`${documentIdColumn}::text`),
          eq(artifacts.kind, "document"),
          sql`${artifacts.props}->>'expectedLabel' = ${SESSION_DOCUMENT_LABEL}`,
          isNotNull(artifacts.refId),
          isNotNull(artifacts.sessionId),
          // Correlated by key, not `NOT IN (every readable session)`: the
          // uncorrelated form hashed all readable sessions (56k on the
          // founder's pod) on each documents read. The reference is to
          // `artifacts`, never the outer table, so the alias issue above does
          // not apply. The roster is a probe on that session row too: as
          // `id IN (every seated session)` it was a hashed subplan over all
          // sessions (~400 ms for 11 ids, live, Dec 2026).
          notExists(
            qb
              .select({ one: sql`1` })
              .from(focusSessions)
              .where(
                and(
                  eq(focusSessions.id, artifacts.sessionId),
                  readableWhere(reader, rosterSeatOnSessionRow)
                )
              )
          )
        )
      )
  );
}

/** The columns read below, of the table itself or of an alias of it. */
type ReportRow = Record<
  "refId" | "userId" | "actorId" | "kind" | "props",
  AnyColumn
>;
type ReportDocument = Record<"id" | "userId" | "deletedAt", AnyColumn>;

/** The document a ledger row points at (`ref_id` is text; not every one is a uuid). */
export function isDocumentOfRef(
  doc: ReportDocument,
  row: Pick<ReportRow, "refId">
): SQL {
  return sql`${doc.id} = CASE WHEN ${row.refId} ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN ${row.refId}::uuid END`;
}

/**
 * THE rule for "this row marks its session's own report", over a query that
 * joins `focus_sessions`: a report is recognised by who wrote it. The label is
 * not enough: as `getOrCreateSessionDocument` writes them, the document belongs
 * to exactly the session's owner, and so does the row. The report is the
 * EARLIEST such row.
 *
 * A row's owner may also stand in `actor_id`: migration 0445 moved an agent's
 * rows to a person and noted the agent there. It moved no document. Not found:
 * a moved row that already named another agent as its actor.
 *
 * A DELETED document is no report: the session writes a new one, and a restore
 * makes the older one the report again (it is the earliest).
 */
export function sessionReportRowWhere(
  row: ReportRow,
  doc: ReportDocument
): SQL {
  return and(
    eq(row.kind, "document"),
    isNull(doc.deletedAt),
    sql`${row.props}->>'expectedLabel' = ${SESSION_DOCUMENT_LABEL}`,
    eq(doc.userId, focusSessions.userId),
    or(
      eq(row.userId, focusSessions.userId),
      eq(row.actorId, focusSessions.userId)
    )
  )!;
}

const firstReport = alias(artifacts, "first_report");
const firstReportDocument = alias(documents, "first_report_document");

/**
 * `documentIdColumn` IS the report of a session `reader` may read. It WIDENS a
 * by-id document read, so the report's own link and its session give one
 * answer. By id only (each row costs a probe): never a list's rule.
 */
export function sessionReportReadableWhere(
  documentIdColumn: AnyColumn | SQL,
  reader: SessionReader
): SQL {
  const report = qb
    .select({ refId: firstReport.refId })
    .from(firstReport)
    .innerJoin(
      firstReportDocument,
      isDocumentOfRef(firstReportDocument, firstReport)
    )
    .where(
      and(
        eq(firstReport.sessionId, focusSessions.id),
        sessionReportRowWhere(firstReport, firstReportDocument)
      )
    )
    .orderBy(asc(firstReport.createdAt), asc(firstReport.id))
    .limit(1);
  return exists(
    qb
      .select({ one: sql`1` })
      .from(artifacts)
      .innerJoin(focusSessions, eq(focusSessions.id, artifacts.sessionId))
      .where(
        and(
          eq(artifacts.refId, sql`${documentIdColumn}::text`),
          isNotNull(artifacts.refId),
          isNotNull(artifacts.sessionId),
          eq(artifacts.refId, sql`(${report})`),
          readableWhere(reader, rosterSeatOnSessionRow)
        )
      )
  );
}

/**
 * `session_evaluations` rows are exactly as readable as the session they grade.
 */
export function sessionEvaluationReadableWhere(reader: SessionReader): SQL {
  // Uncorrelated for the same alias reason as `rosterSessionIds`.
  return inArray(
    sessionEvaluations.sessionId,
    qb
      .select({ id: focusSessions.id })
      .from(focusSessions)
      .where(sessionReadableWhere(reader))
  );
}

/**
 * A session's runners (0342, who holds its change-feed wait) are exactly as
 * visible as the session they attach to — the same predicate through the
 * parent row, like {@link sessionEvaluationReadableWhere}.
 */
export function sessionRunnerReadableWhere(reader: SessionReader): SQL {
  return inArray(
    sessionRunners.sessionId,
    qb
      .select({ id: focusSessions.id })
      .from(focusSessions)
      .where(sessionReadableWhere(reader))
  );
}

/**
 * Who the viewer is TO this session — the field read doors expose so a UI can
 * hide write verbs for a member. Only meaningful on a row the viewer already
 * read through {@link sessionReadableWhere}.
 */
export type SessionViewerRole = "owner" | "member";

export function sessionViewerRole(
  row: { userId: string },
  viewerId: string
): SessionViewerRole {
  return row.userId === viewerId ? "owner" : "member";
}

/**
 * May anybody but `userId` open this session? Its owner, or a seated person.
 * What cannot be read (the session, its seats) counts as "others may".
 */
export async function othersMayOpenSession(
  sessionId: string,
  userId: string
): Promise<boolean> {
  try {
    const [session] = await db
      .select({ owner: focusSessions.userId })
      .from(focusSessions)
      .where(eq(focusSessions.id, sessionId));
    if (!session || session.owner !== userId) return true;
    const seats = rosterSeats(eq(focusSessions.id, sessionId)).as("seats");
    const seated = await db.select({ memberId: seats.memberId }).from(seats);
    return seated.some((seat) => seat.memberId !== userId);
  } catch (err) {
    logger.warn({ err, sessionId }, "session seats could not be read");
    return true;
  }
}
