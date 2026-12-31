/**
 * THE event read rule — who may see a row of the `events` log.
 *
 * An event is visible to a reader when BOTH floors hold:
 *
 *  1. WORKSPACE floor. The event's workspace is
 *     `COALESCE(workspace_id, data->>'workspaceId')` (the column since 0223, the
 *     JSONB for older rows — the same resolution every event reader uses).
 *       - a workspace event follows `userVisibleWhere`: the reader is a member
 *         or owner of that workspace, or it is pod-visible;
 *       - a NULL-workspace event is PERSONAL (`ownerPrivate`): only its own
 *         `user_id` sees it. `userVisibleWhere`'s NULL branch is owner-blind,
 *         so it is never reached here;
 *       - the reader's own events are always in, whatever their workspace
 *         (a workspace since left, or a malformed JSONB value).
 *  2. SESSION floor. An event whose subject is a focus session,
 *     or that was recorded inside one (`session_id`), is visible only when the
 *     reader may read that session — `sessionReadableWhere`, the one session
 *     read rule.
 *
 *  3. PROJECT floor. An event about a sub-project's link to its parent names
 *     both projects: it is visible only to a reader who can see each one that
 *     still exists ({@link eventProjectLinkFloor}), its own author included.
 *
 *  4. CONVERSATION floor. An event about a message (it can carry the message)
 *     is visible only to a reader of its channel
 *     ({@link eventConversationFloor}): the space it is stamped with does not
 *     open somebody's correspondence.
 *
 * There is no admin branch. Owning a workspace grants that workspace's events,
 * never the pod's. A pod admin's audit of apps and computers is its own narrow
 * rule (`adminAuditEventWhere`), read only by a pod-admin door.
 *
 * The workspace is compared as TEXT against the visible workspace ids: the
 * JSONB fallback is free text, and a `::uuid` cast of a malformed value would
 * make the whole read throw.
 */

import {
  and,
  eq,
  exists,
  inArray,
  isNull,
  not,
  notInArray,
  or,
  sql,
  type AnyColumn,
  type SQL,
} from "drizzle-orm";
import { QueryBuilder } from "drizzle-orm/pg-core";
import {
  channels,
  events,
  focusSessions,
  projects,
  users,
  workspaces,
  proposals,
} from "@synap/database/schema";
import {
  personalRequestReadableWhere,
  reactionRequestVisibleWhere,
  REACTION_LOG_SUBJECT_TYPE,
  uuidFromTextSql,
} from "@synap/database";
import { OWN_READER_EVENT_TYPES } from "@synap/database/read-events";
import { MACHINE_AGENT_TYPE } from "@synap-core/types/agents";
import { channelVisibilityWhere } from "../utils/channel-visibility.js";
import { AI_CORRECTION, AI_DECISION } from "../lib/ai-events.js";
import { CAPABILITY_RUN_EVENT_KIND } from "../services/runs/capability-run-where.js";
import { userVisibleWhere } from "../utils/user-visible-where.js";
import { requireUserId } from "../utils/user-scoped.js";
import { AccessContext } from "./context.js";
import { grantReadPredicate } from "./grant-read.js";
import { projectVisibleWhere } from "./project-visibility.js";
import { rosterReadFor, sessionReadableWhere } from "./session-visibility.js";

type WorkspaceLens = string | string[] | null | undefined;

/** Subqueries only — never executed on their own. */
const qb = new QueryBuilder();

/** The event's workspace: the 0223 column, else the JSONB of older rows. */
export const eventWorkspaceExpr = sql<
  string | null
>`COALESCE(${events.workspaceId}, ${events.data}->>'workspaceId')`;

export interface EventReader {
  userId: string;
  /**
   * Honour the session roster branch. A HUMAN door does (`rosterReadFor(ctx)`);
   * an agent key reads sessions owner-only.
   */
  roster: boolean;
  /**
   * Workspace lens — only narrows. `undefined` = every event the reader may
   * see; `null` = personal (NULL-workspace) events only; an id or ids = those
   * workspaces only.
   */
  lens?: WorkspaceLens;
}

/**
 * What a READ narrows to, when the floor can use it. `sessionId`: the read
 * asks ONE session's events (`events.search` / `events.window` with a
 * `sessionId`). The floor then requires `session_id = sessionId` itself and
 * checks that one session's readability once, instead of a per-row probe
 * that the planner turns into a hash of every session the reader may read
 * (54,943 for the founder: ~65-105 ms of a 274-327 ms read, finding 0e616b68).
 */
export interface EventFloorNarrowing {
  sessionId?: string;
}

export function eventVisibleWhere(
  reader: EventReader,
  narrowing: EventFloorNarrowing = {}
): SQL {
  const { userId, lens } = reader;
  const ws = eventWorkspaceExpr;

  const visibleWorkspaceIds = qb
    .select({ id: sql<string>`${workspaces.id}::text`.as("id") })
    .from(workspaces)
    .where(userVisibleWhere(workspaces.id, userId));
  // The reader's OWN events are always in: `events.read` (user-scoped) has
  // always shown them, and the two doors must agree. That also covers the
  // personal (NULL-workspace) rows, which no workspace branch can admit.
  const workspaceFloor = or(
    eq(events.userId, userId),
    inArray(ws, visibleWorkspaceIds)
  )!;

  const floor = and(
    // Kept for one reader of its own: no general read returns it.
    notInArray(events.type, [...OWN_READER_EVENT_TYPES]),
    workspaceFloor,
    eventSessionFloor(reader, narrowing),
    eventProjectLinkFloor(userId),
    eventConversationFloor(userId),
    eventPersonalRequestFloor(userId)
  )!;
  if (lens === undefined || (Array.isArray(lens) && lens.length === 0)) {
    return floor;
  }
  if (lens === null) return and(isNull(ws), floor)!;
  return and(Array.isArray(lens) ? inArray(ws, lens) : eq(ws, lens), floor)!;
}

/**
 * The PROJECT floor: an event about a `project → project` link, only when the
 * reader may see each project it names that still exists, under the calling
 * key's grant too (a key limited to the sub-project never reads its parent's
 * id). Every other event passes on its own columns, with no probe.
 */
function eventProjectLinkFloor(userId: string): SQL {
  const seen = and(
    projectVisibleWhere(AccessContext.operator({ userId })),
    grantReadPredicate(projects, userId)
  );
  const hiddenEnd = (id: SQL) =>
    exists(
      qb
        .select({ one: sql`1` })
        .from(projects)
        .where(
          and(eq(projects.id, uuidFromTextSql(id)), sql`(${seen}) IS NOT TRUE`)
        )
    );
  return or(
    sql`${events.subjectType} IS DISTINCT FROM 'link'`,
    sql`${events.data}->>'fromType' IS DISTINCT FROM 'project'`,
    sql`${events.data}->>'toType' IS DISTINCT FROM 'project'`,
    not(
      or(
        hiddenEnd(sql`${events.data}->>'fromId'`),
        hiddenEnd(sql`${events.data}->>'toId'`)
      )!
    )
  )!;
}

/**
 * The PERSONAL REQUEST floor: a line that carries a request (`*.requested`, or
 * one naming a proposal type or a proposal: the request filed, its validated
 * payload, what its approval sent) or tells of one (its subject is the
 * request, or what a rule did when it moved, `reactionRequestVisibleWhere`)
 * is read by the request's person alone when
 * the request is one person's (`personalRequestReadableWhere`: a line says
 * what a request is, so no exception), whenever the line was written. A
 * request names the line it was filed with (`requested_event_id`), whatever
 * the two call their subject. A reviewer's correction (`ai_correction`) holds their
 * words and names the request only as `data.correlationId` (the request's
 * correlation id, or its own id). Every other event passes on its own columns,
 * with no probe.
 */
function eventPersonalRequestFloor(userId: string): SQL {
  const another = not(personalRequestReadableWhere(userId));
  const hidden = (...link: SQL[]) =>
    exists(
      qb
        .select({ one: sql`1` })
        .from(proposals)
        .where(and(...link, another))
    );
  const named = (key: string) =>
    eq(
      proposals.id,
      uuidFromTextSql(sql`${events.data}->>${sql.raw(`'${key}'`)}`)
    );
  const correction = uuidFromTextSql(sql`${events.data}->>'correlationId'`);
  return or(
    and(
      sql`coalesce(${events.subjectType}, '') NOT IN (${AI_CORRECTION}, 'proposal', ${REACTION_LOG_SUBJECT_TYPE})`,
      sql`${events.type} NOT LIKE '%.requested'`,
      sql`NOT jsonb_exists_any(coalesce(${events.data}, '{}'::jsonb), ARRAY['proposalType', 'sourceProposalId', 'proposalId'])`
    ),
    and(
      sql`${events.subjectType} = ${REACTION_LOG_SUBJECT_TYPE}`,
      reactionRequestVisibleWhere(events.data, userId)
    ),
    not(
      or(
        sql`${events.subjectType} IS NOT DISTINCT FROM ${REACTION_LOG_SUBJECT_TYPE}`,
        hidden(
          sql`${events.subjectType} = 'proposal'`,
          eq(proposals.id, uuidFromTextSql(sql`${events.subjectId}`))
        ),
        hidden(named("sourceProposalId")),
        hidden(named("proposalId")),
        hidden(
          sql`${events.subjectType} = ${AI_CORRECTION}`,
          eq(proposals.correlationId, correction)
        ),
        hidden(
          sql`${events.subjectType} = ${AI_CORRECTION}`,
          eq(proposals.id, correction)
        ),
        hidden(
          // On the correlation index; the id says it is this very line.
          eq(proposals.correlationId, events.correlationId),
          eq(proposals.requestedEventId, events.id)
        ),
        hidden(
          eq(proposals.correlationId, events.correlationId),
          eq(proposals.targetType, events.subjectType),
          eq(proposals.targetId, events.subjectId)
        )
      )!
    )
  )!;
}

/** Subject types whose events are about one message. */
const MESSAGE_FACT_SUBJECTS = ["external_message", "channel_message"] as const;

/** Event types about one message whose subject is the channel. */
const MESSAGE_FACT_TYPES = ["message.received", "message.sent"] as const;

/**
 * The CONVERSATION floor: an event about a message (`external_message.*`,
 * `channel_message.*`, `message.received`, `message.sent`), only when it is the
 * reader's own or they read the channel it names, by the one channel floor. One
 * that names no channel is its owner's alone (fails closed), and so is a direct
 * capability run, which keeps what it answered (a chat it read, for one). Every
 * other event passes on its own columns, with no probe.
 */
function eventConversationFloor(userId: string): SQL {
  return or(
    eq(events.userId, userId),
    and(
      sql`coalesce(${events.subjectType}, '') NOT IN (${sql.join(
        MESSAGE_FACT_SUBJECTS.map((s) => sql`${s}`),
        sql`, `
      )})`,
      notInArray(events.type, [...MESSAGE_FACT_TYPES]),
      sql`NOT (coalesce(${events.subjectType}, '') = ${AI_DECISION} AND coalesce(${events.data}->>'kind', '') = ${CAPABILITY_RUN_EVENT_KIND})`
    ),
    exists(
      qb
        .select({ one: sql`1` })
        .from(channels)
        .where(
          and(
            eq(channels.id, uuidFromTextSql(sql`${events.data}->>'channelId'`)),
            channelVisibilityWhere(userId)
          )
        )
    )
  )!;
}

/**
 * The SESSION floor on its own: an event about a focus session,
 * or recorded inside one, only when the reader may read that session.
 *
 * Each branch is an EXISTS probe of the ONE session the event names, by
 * primary key, correlated to the event row. Never `IN (SELECT id FROM
 * focus_sessions WHERE <readable>)`: inside an OR, Postgres turns that into a
 * hashed SubPlan that reads EVERY session the reader may read on every
 * statement (18,615 for the founder, 5,867 buffers each): 29% of all database
 * time on the live pod (finding 3647bbd9, 27 Nov-3 Dec 2026). The EXISTS form
 * leaves the planner both plans (a probe per row, or one hash for a broad
 * scan) and reads one session per probe. Same rule, same rows.
 *
 * `events.subject_id` is TEXT: the uuid it spells is compared with the key
 * (`uuidFromTextSql`), never the key cast to text, so the probe stays on the
 * primary-key index, and a subject id that is not a uuid matches no session
 * (as `id::text = subject_id` did) instead of throwing.
 *
 * The probe refers to the OUTER `events` row by the table's own name, so the
 * outer read must not alias `events` (no door does; the relational builder's
 * alias for it is `events`, the schema key, which is the same name).
 */
export function eventSessionFloor(
  reader: {
    userId: string;
    roster: boolean;
  },
  narrowing: EventFloorNarrowing = {}
): SQL {
  const readable = sessionReadableWhere(reader);
  const readableSession = (sessionId: AnyColumn | SQL) =>
    exists(
      qb
        .select({ one: sql`1` })
        .from(focusSessions)
        .where(and(eq(focusSessions.id, sessionId), readable))
    );
  // `IS DISTINCT FROM`, not `<>`: a NULL subject type is not a session event.
  const aboutSession = or(
    sql`${events.subjectType} IS DISTINCT FROM 'focus_session'`,
    readableSession(uuidFromTextSql(sql`${events.subjectId}`))
  )!;
  // ONE session asked: every row the floor admits is inside it, so "inside no
  // session, or inside a readable one" is that session's readability, a
  // check of a CONSTANT (an InitPlan, run once per statement). Same rule,
  // same rows; the narrowing is part of the floor, so it holds whatever the
  // caller's other filters are.
  if (narrowing.sessionId !== undefined) {
    return and(
      aboutSession,
      eq(events.sessionId, narrowing.sessionId),
      readableSession(sql`${narrowing.sessionId}::uuid`)
    )!;
  }
  return and(
    aboutSession,
    or(isNull(events.sessionId), readableSession(events.sessionId))
  )!;
}

/**
 * The subject types a pod admin's audit read admits, as their writers record
 * them: an app's lifecycle (`app`), a sign-in app's (`application_connection`),
 * a key's — an app's or a computer's keys, an MCP client's consent and a
 * computer's revoke (`apiKey`) — and an MCP client's revoke (`api_keys`).
 * A computer's rename and key lifetime are `user` events on the computer, so
 * `user` is admitted for computers only, never for a person.
 */
export const ADMIN_AUDIT_SUBJECT_TYPES = [
  "app",
  "application_connection",
  "apiKey",
  "api_keys",
] as const;

/**
 * What a pod admin may read of anyone's acts on apps and computers. Those
 * events carry no space, so the event floor shows each only to its actor; this
 * rule replaces the workspace floor with the subject allowlist above and keeps
 * the session floor. Only a pod-admin, person-only door passes it.
 */
export function adminAuditEventWhere(reader: {
  userId: string;
  roster: boolean;
}): SQL {
  const computerIds = qb
    .select({ id: users.id })
    .from(users)
    .where(eq(users.agentType, MACHINE_AGENT_TYPE));
  return and(
    or(
      inArray(events.subjectType, [...ADMIN_AUDIT_SUBJECT_TYPES]),
      and(
        eq(events.subjectType, "user"),
        inArray(events.subjectId, computerIds)
      )
    ),
    eventSessionFloor(reader)
  )!;
}

/**
 * The floor for an event DOOR (tRPC / Hub), from its request context: the
 * caller's own user, with the session roster honoured only for a human door.
 */
export function eventVisibleWhereFor(
  ctx: {
    userId?: string | null;
    agentUserId?: string | null;
    isHubProtocol?: boolean;
  },
  narrowing: EventFloorNarrowing = {}
): SQL {
  return eventVisibleWhere(
    {
      userId: requireUserId(ctx.userId),
      roster: rosterReadFor(ctx),
    },
    narrowing
  );
}
