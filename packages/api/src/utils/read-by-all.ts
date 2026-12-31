/**
 * WHAT EVERYBODY WHO READS A TEXT MAY OPEN. A text the pod writes for several
 * people names a thing only when every one of them may open it, by the read
 * rule of the thing's own door. One statement per kind, however many readers.
 */
import {
  and,
  automations,
  db,
  documents,
  drizzleSql,
  entities,
  focusSessions,
  getActingAgentUserId,
  getRequestGrant,
  inArray,
  isNull,
  or,
  personsOfOwners,
  playbooks,
  projects,
  projectTracks,
  views,
  workspaces,
  type SQL,
} from "@synap/database";
import { alias } from "drizzle-orm/pg-core";
import { AccessContext, scopedDb } from "../access/index.js";
import {
  sessionReadableWhere,
  sessionReportReadableWhere,
} from "../access/session-visibility.js";
import { peopleReadingSpace } from "@synap/database/channel-visibility";
import { listChannelAudienceUserIds } from "./channel-visibility.js";
import { loadReadableDocumentTitles } from "./document-edit-access.js";
import { documentReadableWhere } from "./object-room-floors.js";
import { userVisibleWhere } from "./user-visible-where.js";

const TABLES = {
  entity: entities,
  view: views,
  session: focusSessions,
  automation: automations,
  playbook: playbooks,
  track: projectTracks,
  project: projects,
  workspace: workspaces,
} as const;

/** The kinds {@link readByAll} can answer for. */
export type ReadableKind = keyof typeof TABLES | "document";

function readableWhere(
  kind: keyof typeof TABLES,
  userId: string
): SQL | undefined {
  switch (kind) {
    case "session":
      return sessionReadableWhere({ userId });
    case "workspace":
      return userVisibleWhere(workspaces.id, userId);
    default:
      return scopedDb(AccessContext.operator({ userId })).predicate(
        TABLES[kind]
      );
  }
}

/** Of `ids`, those every one of `readers` may read. All, when there is none. */
export async function readByAll(
  kind: ReadableKind,
  ids: readonly string[],
  readers: readonly string[]
): Promise<Set<string>> {
  if (readers.length === 0 || ids.length === 0) return new Set(ids);
  if (kind === "document") return documentsReadByAll(ids, readers);
  const table = TABLES[kind];
  const rows = await db
    .select({ id: table.id })
    .from(table)
    .where(
      and(
        inArray(table.id, [...ids]),
        ...readers.map((r) => readableWhere(kind, r))
      )
    );
  return new Set(rows.map((r) => r.id));
}

/**
 * May anybody but `person` read this thing now? Every other person of the pod
 * is asked, guests included, in one statement. False when it is not there.
 */
export async function readBySomebodyElse(
  kind: keyof typeof TABLES,
  id: string,
  person: string
): Promise<boolean> {
  const others = (await peopleReadingSpace(db, null)).filter(
    (other) => other !== person
  );
  if (others.length === 0) return false;
  const table = TABLES[kind];
  const rows = await db
    .select({ id: table.id })
    .from(table)
    .where(
      and(
        inArray(table.id, [id]),
        // No clause = that kind is open to them.
        or(
          ...others.map(
            (other) => readableWhere(kind, other) ?? drizzleSql`true`
          )
        )
      )
    )
    .limit(1);
  return rows.length > 0;
}

/** A body follows its record, a canvas its view, a report its session. */
async function documentsReadByAll(
  ids: readonly string[],
  readers: readonly string[]
): Promise<Set<string>> {
  // An agent or an app asking for its person alone: the title door itself,
  // which reads within the calling key's grant.
  if (readers.length === 1 && (getActingAgentUserId() || getRequestGrant())) {
    return new Set((await loadReadableDocumentTitles(readers[0]!, ids)).keys());
  }
  // Aliased: the floor reads `documents` itself, which would shadow the id.
  const asked = alias(documents, "asked");
  const rows = await db
    .select({ id: asked.id })
    .from(asked)
    .where(
      and(
        inArray(asked.id, [...ids]),
        isNull(asked.deletedAt),
        ...readers.map((userId) =>
          or(
            documentReadableWhere(userId, asked.id),
            sessionReportReadableWhere(asked.id, { userId, roster: true })
          )
        )
      )
    );
  return new Set(rows.map((r) => r.id));
}

/**
 * The people who read a channel, by its own read rule. An agent is not
 * counted: it reads as its person, never through a seat.
 */
export async function peopleReadingChannel(
  channelId: string
): Promise<string[]> {
  const audience = await listChannelAudienceUserIds(db, channelId);
  const persons = await personsOfOwners(db, audience);
  return audience.filter((id) => persons.get(id) === id);
}
