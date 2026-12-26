/**
 * `chat.listMentionables` — THE door for a room composer's `@` and `#`
 * (frame contract 37, the channel wave, plan b70cb81c; frame read op
 * `chat.mentionables`). One lean read, scoped by ONE channel, for the app's
 * composer and a renderer frame alike, in the shape the app's
 * `useChatMentionables` builds (`ChatMentionablesAnswer`), so the hook swaps
 * six whole lists (`entities.list` x2, `views.list`, `documents.list`,
 * `chat.listChannels`, `projects.list`, `workspaces.listMembers`) for this
 * one read with no second shape.
 *
 * FLOOR, in order:
 *   1. the channel, through `scopedDb` (its visibility rule,
 *      `channelVisibilityWhere`; NOT_FOUND when the viewer may not read it:
 *      nothing below runs);
 *   2. each kind's own visibility rule, never a raw unfiltered read: every
 *      scoped table through `scopedDb` (the visibility registry), records
 *      also narrowed by `entityLensWhere` and the listing rule
 *      (`listableEntityWhere`), people through the space's membership (the
 *      viewer must hold one, as `workspaces.listMembers`) and agents through
 *      `queryAgentUsers` (the agent roster's own floor).
 *
 * SCOPE (what the room names): `@` = the room's members first, then its
 * space's members, then its space's agents; when an agent is on the room's
 * roster, agents are the roster's only (the composer's rule: `useRoomMembers`
 * passes `participantIds` only when the room has agent members, and
 * `useMentionables` then narrows the agents to them). `#` = records, views,
 * documents (filed ones: `filedDocumentWhere`, as `documents.list`),
 * channels and projects of the channel's space (records: plus pod-wide
 * globals and records role-attached there, as `entities.search`), pod-wide
 * (the viewer's floor) when the channel has no space. Projects are
 * cross-cutting: read on the viewer's floor, the channel's own project
 * first.
 *
 * WITHOUT A CHANNEL (the command bar has no room; frame `chat.mentionables`
 * with no `channelId`, wave 6f5b924c): the same answer for a PLACE the frame
 * door hands in (`MentionablesPlace`), never one the frame names. A space:
 * as a room of that space with no roster (its people, its agents, its
 * things); no space: as a room with no space (`#` on the viewer's floor, no
 * people). A project: the people and agents of the project's spaces the
 * viewer reads, records filed in the project (`recordInScopeWhere`, on the
 * viewer's floor; a key bound to a space or granted some, `recordsInSpacesOnly`:
 * also of one of those spaces), views, documents and channels of those
 * spaces, the project first among projects. The tRPC door still needs a
 * channel.
 *
 * RANKING: by the query (exact name, then prefix, then a word's prefix, then
 * anywhere; `rankMentionable`), then `@` by tier (room, space, agents) and
 * name, `#` by the last change. Each list holds at most `limit`
 * (`CHAT_MENTIONABLES_MAX_LIMIT`). With no query: the same order, unranked.
 *
 * COST (rules/read-performance): the channel, then every list in ONE
 * `Promise.all`; each list one query bounded by `limit` (the roster by
 * `ROOM_ROSTER_READ_MAX`), no N+1, lean columns only. Bounded, NOT indexed:
 * a query is a substring match (`ILIKE '%q%'`, no trigram index), as
 * `entities.search`; its live cost is to be measured before the composer
 * reads it on every keystroke (not measured here). The SQL keeps a name that
 * starts with the query, then the newest; the final rank is
 * `rankMentionable`'s, so a word-prefix match may be cut by the SQL limit
 * behind newer substring matches.
 */

import { z } from "zod";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { TRPCError } from "@trpc/server";
import { protectedProcedure } from "../../trpc.js";
import { viewsShownWhere } from "../../services/extensions/hidden.js";
import { AccessContext, scopedDb } from "../../access/index.js";
import { entityLensWhere } from "../../access/entity-read-floor.js";
import { recordInScopeWhere } from "../../services/retrieval/object-scope.js";
import { escapeLikePattern } from "../../utils/like-pattern.js";
import {
  db,
  and,
  asc,
  desc,
  eq,
  ilike,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  drizzleSql,
  filedDocumentWhere,
  getWorkspaceMembership,
  listableEntityWhere,
  notAnAppAgent,
} from "@synap/database";
import {
  channels,
  channelMembers,
  ChannelMemberKind,
  ChannelStatus,
  ChannelType,
  documents,
  entities,
  projects,
  users,
  views,
  workspaceMembers,
} from "@synap/database/schema";
import { formatMarker } from "@synap-core/markdown-core";
import { toChipLabel } from "@synap-core/types/vocabulary";
import { UNNAMED_AGENT_NAME } from "@synap-core/types/activity";
import {
  CHAT_MENTIONABLES_DEFAULT_LIMIT,
  CHAT_MENTIONABLES_MAX_LIMIT,
  CHAT_MENTIONABLES_MAX_QUERY_CHARS,
  CHAT_MENTIONABLE_KINDS,
  type ChatMentionable,
  type ChatMentionableKind,
  type ChatMentionablesAnswer,
} from "@synap-core/types/cell-bridge";

/** How well a name matches the query: lower is better; null = no match. */
export function rankMentionable(name: string, query: string): number | null {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const n = name.toLowerCase();
  if (n === q) return 0;
  if (n.startsWith(q)) return 1;
  // A word's start: after a space or a separator ("Ana Lopez" for "lop").
  if (n.split(/[\s\-_./:#@]+/).some((word) => word.startsWith(q))) return 2;
  if (n.includes(q)) return 3;
  return null;
}

/** One candidate with what ranks it beyond the query. */
interface Candidate {
  item: ChatMentionable;
  /** `@`: 0 the room, 1 the space's people, 2 the space's agents. */
  tier: number;
  /** `#`: the last change, ms (newest first). */
  at: number;
  /** Also matched on (a person's email). */
  also?: string;
}

/**
 * Rank, de-duplicate (first wins: the room's row over the space's) and cut
 * one list. A candidate that matches the query neither by name nor by its
 * `also` is dropped.
 */
export function rankCandidates(
  candidates: readonly Candidate[],
  query: string,
  limit: number,
  order: "tier" | "recent"
): ChatMentionable[] {
  const seen = new Set<string>();
  const ranked: Array<Candidate & { rank: number }> = [];
  for (const c of candidates) {
    if (seen.has(c.item.id)) continue;
    const byName = rankMentionable(c.item.name, query);
    const byAlso = c.also ? rankMentionable(c.also, query) : null;
    const rank =
      byName === null ? (byAlso === null ? null : byAlso + 1) : byName;
    if (rank === null) continue;
    seen.add(c.item.id);
    ranked.push({ ...c, rank });
  }
  ranked.sort(
    (a, b) =>
      a.rank - b.rank ||
      (order === "tier"
        ? a.tier - b.tier || a.item.name.localeCompare(b.item.name)
        : b.at - a.at)
  );
  return ranked.slice(0, limit).map((c) => c.item);
}

/** The `#` item of a thing: its marker id and the marker it inserts. */
function reference(
  kind: Exclude<ChatMentionableKind, "human" | "ai_agent">,
  marker: string,
  id: string,
  name: string,
  entityType?: string | null
): ChatMentionable {
  return {
    id: `${marker}:${id}`,
    name,
    kind,
    ...(entityType ? { entityType } : {}),
    insertText: `${formatMarker(marker, id, toChipLabel(name))} `,
  };
}

const time = (d: Date | null | undefined) => (d ? d.getTime() : 0);

/** The most roster rows read for one room (a room is small; never unbounded). */
const ROOM_ROSTER_READ_MAX = 500;

/** A space's agents, through the agent roster's own floor (no computers). */
async function spaceAgentsOf(userId: string, workspaceId: string) {
  const { queryAgentUsers } = await import("../agent-users.js");
  return queryAgentUsers({ userId }, workspaceId, { includeComputers: false });
}

/** The channel types a `#` may reference (no feed, run, branch or personal AI chat). */
const REFERABLE_CHANNEL_TYPES = [
  ChannelType.GROUP,
  ChannelType.AGENT_COLLAB,
  ChannelType.THREAD,
  ChannelType.EXTERNAL,
];

export const listMentionablesInput = z.object({
  channelId: z.string().uuid(),
  /** What the person typed after `@` or `#`; longer than the cap is cut. */
  query: z.string().optional(),
  /** Some of `CHAT_MENTIONABLE_KINDS`; omitted = every kind. */
  kinds: z.array(z.enum(CHAT_MENTIONABLE_KINDS)).min(1).optional(),
  limit: z
    .number()
    .int()
    .min(1)
    .max(CHAT_MENTIONABLES_MAX_LIMIT)
    .default(CHAT_MENTIONABLES_DEFAULT_LIMIT),
});

/**
 * Where a read WITHOUT a channel looks (module doc), handed in by the frame
 * read door from its own lens, never from a frame's params: one space (null:
 * the viewer's whole floor), or a project and the spaces of it the caller
 * reads.
 */
export type MentionablesPlace =
  | { kind: "space"; workspaceId: string | null }
  | {
      kind: "project";
      projectId: string;
      workspaceIds: readonly string[];
      /**
       * A key bound to a space or granted some: the project's records of
       * `workspaceIds` only, never one filed in the project from another of
       * its person's spaces (as `search.records` and `find.things` keep).
       */
      recordsInSpacesOnly?: boolean;
    };

type MentionablesQuery = Omit<
  z.infer<typeof listMentionablesInput>,
  "channelId"
> & {
  /**
   * The people and agents of the room's own roster only, never the space's
   * (a key bounded by a grant: no grant subject bounds who is in a space, so
   * a key that reads one room reads that room's roster and no more; finding
   * aaacfde6). The `#` things are read through the grant either way. No
   * email is used or matched either: a nameless person is "Member".
   */
  rosterOnly?: boolean;
};

/** With a channel (the room's door), or a place (the frame door, no room). */
export type ListMentionablesInput =
  | (MentionablesQuery & { channelId: string })
  | (MentionablesQuery & { channelId?: undefined; place: MentionablesPlace });

/** The room a read is scoped by. */
interface RoomRow {
  id: string;
  workspaceId: string | null;
  projectId: string | null;
}

/** The room, through the viewer's floor; NOT_FOUND when they may not read it. */
async function readRoom(
  floor: ReturnType<typeof scopedDb>,
  channelId: string
): Promise<RoomRow> {
  const channel = await floor.findFirst<RoomRow>(channels, {
    where: eq(channels.id, channelId),
    columns: { id: true, workspaceId: true, projectId: true },
  });
  if (!channel) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Channel not found or access denied",
    });
  }
  return channel;
}

/** The spaces of `spaces` the viewer is a member of (whose people they list). */
async function memberSpacesOf(
  userId: string,
  spaces: readonly string[]
): Promise<string[]> {
  const memberOf = await Promise.all(
    spaces.map(async (space) => {
      const membership = await getWorkspaceMembership(db, space, userId);
      return membership ? space : null;
    })
  );
  return memberOf.filter((space): space is string => space !== null);
}

/** Every space's agents, one list (a repeat is ranked away). */
async function agentsOfSpaces(
  userId: string,
  spaces: readonly string[]
): Promise<Array<{ id: string; name: string | null; email: string | null }>> {
  const perSpace = await Promise.all(
    spaces.map((space) => spaceAgentsOf(userId, space))
  );
  return perSpace.flat();
}

export async function listMentionables(
  ctx: {
    userId: string;
    agentUserId?: string | null;
    isHubProtocol?: boolean;
  },
  input: ListMentionablesInput
): Promise<ChatMentionablesAnswer> {
  // The viewer's whole floor (no lens): the channel's own rule
  // (`channelVisibilityWhere`, the `channels` visibility rule), and the
  // floor every narrower read below is ANDed with.
  const floor = scopedDb(AccessContext.from(ctx));
  const channel = input.channelId
    ? await readRoom(floor, input.channelId)
    : null;
  // The place: the channel's space, or the one handed in.
  const place: MentionablesPlace = channel
    ? { kind: "space", workspaceId: channel.workspaceId }
    : (input as { place: MentionablesPlace }).place;
  /** The project that leads `#` projects: the room's, or the page's. */
  const leadProjectId =
    channel?.projectId ?? (place.kind === "project" ? place.projectId : null);
  /** The spaces whose people, agents, views, documents, channels are read. */
  const spaces: readonly string[] | null =
    place.kind === "project"
      ? place.workspaceIds
      : place.workspaceId
        ? [place.workspaceId]
        : null;

  const query = (input.query ?? "")
    .trim()
    .slice(0, CHAT_MENTIONABLES_MAX_QUERY_CHARS);
  const like = query ? `%${escapeLikePattern(query)}%` : null;
  const prefix = query ? `${escapeLikePattern(query)}%` : null;
  const limit = input.limit;
  const kinds = new Set<ChatMentionableKind>(
    input.kinds ?? CHAT_MENTIONABLE_KINDS
  );
  // One space (a room's, or a space page's): its lens, as a room reads it.
  const ws = place.kind === "space" ? place.workspaceId : null;
  // The kind's own visibility rule, narrowed to the space (the viewer's
  // whole floor when it has none, or for a project: then each read below
  // names the project's spaces).
  const access = AccessContext.from(ctx).withLens(ws ?? undefined);
  const scoped = scopedDb(access);
  /** A row of one of the place's spaces (no condition with no space). */
  const inPlace = (col: AnyPgColumn) =>
    place.kind === "project"
      ? inArray(col, [...place.workspaceIds])
      : ws
        ? eq(col, ws)
        : undefined;
  /** A project whose spaces the caller reads none of reads no space row. */
  const noSpaceRows =
    place.kind === "project" && place.workspaceIds.length === 0;
  const wantViews = kinds.has("view") && !noSpaceRows;
  const wantDocuments = kinds.has("document") && !noSpaceRows;
  const wantChannels = kinds.has("channel") && !noSpaceRows;
  /** A name that starts with the query first, then the newest change. */
  const prefixFirst = (col: Parameters<typeof ilike>[0]) =>
    prefix ? [desc(drizzleSql`(${col} ILIKE ${prefix})`)] : [];
  const nameMatches = (col: Parameters<typeof ilike>[0]) =>
    like ? ilike(col, like) : undefined;

  const wantPeople = kinds.has("human") || kinds.has("ai_agent");
  /** The room whose roster `@` reads first (none without a room). */
  const rosterRoomId = wantPeople ? (channel?.id ?? null) : null;

  // ── `@`: the room's roster, then the space's people and agents ──────────
  const rosterRead = rosterRoomId
    ? db
        .select({
          id: users.id,
          name: users.name,
          email: users.email,
          avatarUrl: users.avatarUrl,
          memberKind: channelMembers.memberKind,
        })
        .from(channelMembers)
        .innerJoin(users, eq(users.id, channelMembers.memberId))
        .where(eq(channelMembers.channelId, rosterRoomId))
        // Whole (unfiltered by the query): whether an agent is on it decides
        // which agents `@` offers.
        .limit(ROOM_ROSTER_READ_MAX)
    : Promise.resolve([]);

  // The space's people, read only by one of its members (the rule of
  // `workspaces.listMembers`); a guest of the room reads the room alone.
  const spacePeopleRead =
    kinds.has("human") && spaces && spaces.length > 0 && !input.rosterOnly
      ? memberSpacesOf(ctx.userId, spaces).then((readable) =>
          readable.length > 0
            ? db
                .select({
                  id: users.id,
                  name: users.name,
                  email: users.email,
                  avatarUrl: users.avatarUrl,
                })
                .from(workspaceMembers)
                .innerJoin(users, eq(users.id, workspaceMembers.userId))
                .where(
                  and(
                    inArray(workspaceMembers.workspaceId, readable),
                    notAnAppAgent(workspaceMembers.userId),
                    drizzleSql`${users.userType} IS DISTINCT FROM 'agent'`,
                    like
                      ? or(ilike(users.name, like), ilike(users.email, like))
                      : undefined
                  )
                )
                .orderBy(...prefixFirst(users.name), asc(users.name))
                // Past the roster's own rows, which come first anyway.
                .limit(limit * 2)
            : []
        )
      : Promise.resolve([]);

  // ── `#`: the space's things, each through its own visibility rule ──────
  // Records: the viewer's floor, narrowed as `entities.search` narrows a
  // picker (the space, its pod-wide globals, records role-attached there).
  const entitiesRead = kinds.has("entity")
    ? floor.findMany<{
        id: string;
        title: string | null;
        type: string;
        updatedAt: Date | null;
      }>(entities, {
        where: and(
          // A project: what is filed in it, on the viewer's floor (THE
          // scope `search.records` and `find.things` keep: a limited caller,
          // its spaces only).
          place.kind === "project"
            ? recordInScopeWhere({
                workspaceIds: place.workspaceIds,
                projectId: place.projectId,
                recordsInSpacesOnly: place.recordsInSpacesOnly === true,
              })
            : entityLensWhere(ctx.userId, ws ?? undefined, {
                includePodWide: true,
              }),
          // THE listing rule: no probe or demo rows in a picker.
          listableEntityWhere(),
          isNull(entities.deletedAt),
          isNotNull(entities.title),
          nameMatches(entities.title)
        ),
        columns: { id: true, title: true, type: true, updatedAt: true },
        orderBy: [...prefixFirst(entities.title), desc(entities.updatedAt)],
        limit,
      })
    : Promise.resolve([]);

  const viewsShown = wantViews ? await viewsShownWhere() : undefined;
  const viewsRead = wantViews
    ? scoped.findMany<{
        id: string;
        name: string;
        type: string;
        updatedAt: Date | null;
      }>(views, {
        where: and(
          inPlace(views.workspaceId),
          nameMatches(views.name),
          viewsShown
        ),
        columns: { id: true, name: true, type: true, updatedAt: true },
        orderBy: [...prefixFirst(views.name), desc(views.updatedAt)],
        limit,
      })
    : Promise.resolve([]);

  const documentsRead = wantDocuments
    ? scoped.findMany<{ id: string; title: string; updatedAt: Date | null }>(
        documents,
        {
          where: and(
            inPlace(documents.workspaceId),
            isNull(documents.deletedAt),
            // What a document LIST shows (`documents.list`): the documents
            // someone filed, never another row's body, an intake capture or
            // a library item.
            filedDocumentWhere(documents),
            nameMatches(documents.title)
          ),
          columns: { id: true, title: true, updatedAt: true },
          orderBy: [...prefixFirst(documents.title), desc(documents.updatedAt)],
          limit,
        }
      )
    : Promise.resolve([]);

  const channelsRead = wantChannels
    ? scoped.findMany<{
        id: string;
        title: string | null;
        updatedAt: Date | null;
      }>(channels, {
        where: and(
          inPlace(channels.workspaceId),
          channel ? ne(channels.id, channel.id) : undefined,
          eq(channels.status, ChannelStatus.ACTIVE),
          isNull(channels.parentChannelId),
          isNotNull(channels.title),
          inArray(channels.channelType, REFERABLE_CHANNEL_TYPES),
          nameMatches(channels.title)
        ),
        columns: { id: true, title: true, updatedAt: true },
        orderBy: [...prefixFirst(channels.title), desc(channels.updatedAt)],
        limit,
      })
    : Promise.resolve([]);

  // Projects cut across spaces: the viewer's whole floor, never the lens.
  const projectsRead = kinds.has("project")
    ? floor.findMany<{
        id: string;
        name: string;
        updatedAt: Date | null;
      }>(projects, {
        where: and(ne(projects.status, "archived"), nameMatches(projects.name)),
        columns: { id: true, name: true, updatedAt: true },
        orderBy: [
          ...(leadProjectId
            ? [desc(drizzleSql`(${projects.id} = ${leadProjectId})`)]
            : []),
          ...prefixFirst(projects.name),
          desc(projects.updatedAt),
        ],
        limit,
      })
    : Promise.resolve([]);

  // The space's agents, through the agent roster's own floor. Read beside
  // the others; dropped below when an agent is on the room's roster.
  const spaceAgentsRead: Promise<
    Array<{ id: string; name: string | null; email: string | null }>
  > =
    kinds.has("ai_agent") && spaces && spaces.length > 0 && !input.rosterOnly
      ? agentsOfSpaces(ctx.userId, spaces)
      : Promise.resolve([]);

  const [
    roster,
    spacePeople,
    spaceAgentRows,
    entityRows,
    viewRows,
    docRows,
    channelRows,
    projectRows,
  ] = await Promise.all([
    rosterRead,
    spacePeopleRead,
    spaceAgentsRead,
    entitiesRead,
    viewsRead,
    documentsRead,
    channelsRead,
    projectsRead,
  ]);

  // Agents: the roster's when an agent is on it (the composer's
  // `participantIds` rule), else the space's.
  const rosterHasAgents = roster.some(
    (r) => r.memberKind === ChannelMemberKind.AI_AGENT
  );
  const spaceAgents = rosterHasAgents ? [] : spaceAgentRows;

  const person = (
    row: {
      id: string;
      name: string | null;
      email: string | null;
      avatarUrl?: string | null;
    },
    kind: "human" | "ai_agent"
  ): ChatMentionable => ({
    id: row.id,
    name:
      row.name?.trim() ||
      // Never the person's address: it finds them (`also`), it is not their
      // name to others.
      (kind === "ai_agent" ? UNNAMED_AGENT_NAME : "Member"),
    kind,
    ...(row.avatarUrl ? { avatarUrl: row.avatarUrl } : {}),
  });

  const people: Candidate[] = [];
  for (const r of roster) {
    const kind =
      r.memberKind === ChannelMemberKind.AI_AGENT ? "ai_agent" : "human";
    if (!kinds.has(kind)) continue;
    people.push({
      item: person(r, kind),
      tier: 0,
      at: 0,
      also:
        kind === "human" && !input.rosterOnly
          ? (r.email ?? undefined)
          : undefined,
    });
  }
  for (const r of spacePeople)
    people.push({
      item: person(r, "human"),
      tier: 1,
      at: 0,
      also: r.email ?? undefined,
    });
  for (const a of spaceAgents)
    people.push({ item: person(a, "ai_agent"), tier: 2, at: 0 });

  const things: Candidate[] = [
    ...entityRows.map((e) => ({
      item: reference("entity", "entity", e.id, e.title || "Untitled", e.type),
      tier: 0,
      at: time(e.updatedAt),
    })),
    ...viewRows.map((v) => ({
      item: reference("view", "view", v.id, v.name || "Untitled View", v.type),
      tier: 0,
      at: time(v.updatedAt),
    })),
    ...docRows.map((d) => ({
      item: reference("document", "doc", d.id, d.title || "Untitled Doc"),
      tier: 0,
      at: time(d.updatedAt),
    })),
    ...channelRows.map((c) => ({
      item: reference("channel", "channel", c.id, c.title || "Channel"),
      tier: 0,
      at: time(c.updatedAt),
    })),
    ...projectRows.map((p) => ({
      item: reference("project", "project", p.id, p.name || "Project"),
      tier: 0,
      // The channel's own project leads (as its read ordered it).
      at: p.id === leadProjectId ? Number.MAX_SAFE_INTEGER : time(p.updatedAt),
    })),
  ];

  return {
    mentionables: rankCandidates(people, query, limit, "tier"),
    hashables: rankCandidates(things, query, limit, "recent"),
  };
}

export const mentionablesProcedures = {
  /**
   * The composer's `@` and `#` in ONE lean read, scoped by the channel
   * (module doc). Read access requires channel access.
   */
  listMentionables: protectedProcedure
    .input(listMentionablesInput)
    .query(({ input, ctx }) => listMentionables(ctx, input)),
};
