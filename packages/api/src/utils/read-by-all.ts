/**
 * WHAT EVERYBODY WHO READS A TEXT MAY OPEN. A text the pod writes for several
 * people names a thing only when every one of them may open it, by the read
 * rule of the thing's own door. One statement per kind, however many readers.
 */
import {
  and,
  artifacts,
  automations,
  channels,
  db,
  documents,
  drizzleSql,
  entities,
  entityFacets,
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
  relations,
  views,
  workspaces,
  type SQL,
} from "@synap/database";
import { alias, type AnyPgColumn, type PgTable } from "drizzle-orm/pg-core";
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

const TABLES_OF_KIND = {
  entity: entities,
  view: views,
  session: focusSessions,
  automation: automations,
  playbook: playbooks,
  track: projectTracks,
  project: projects,
  workspace: workspaces,
  relation: relations,
  facet: entityFacets,
  channel: channels,
  artifact: artifacts,
} as const;

/**
 * Each table as one plain shape, read by its id: a read over any kind is
 * typed once, never over the union of every table.
 */
const TABLES = TABLES_OF_KIND as Record<
  keyof typeof TABLES_OF_KIND,
  PgTable & { id: AnyPgColumn }
>;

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
  return new Set(rows.map((r) => String(r.id)));
}

/** One reader's clause on a document: its body, canvas or report door. */
function documentReadableBy(
  userId: string,
  documentId: AnyPgColumn | SQL
): SQL | undefined {
  return or(
    documentReadableWhere(userId, documentId),
    sessionReportReadableWhere(documentId, { userId, roster: true })
  );
}

/**
 * WHO OF `people` READS EACH OF `ids` NOW, by the read rule of the thing's own
 * door (the one {@link readByAll} asks): one statement per 500 ids, one
 * column per person. An id that does not exist (or a deleted document) is
 * absent from the map.
 */
export async function readersAmong(
  kind: ReadableKind,
  ids: readonly string[],
  people: readonly string[],
  reader: Pick<typeof db, "select"> = db
): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += 500) {
    const part = unique.slice(i, i + 500);
    // Aliased: the document floor reads `documents` itself.
    const asked = alias(documents, "asked");
    const idColumn = kind === "document" ? asked.id : TABLES[kind].id;
    const cols: Record<string, SQL<boolean>> = {};
    people.forEach((userId, n) => {
      const clause =
        kind === "document"
          ? documentReadableBy(userId, asked.id)
          : readableWhere(kind, userId);
      cols[`r${n}`] = clause
        ? drizzleSql<boolean>`coalesce((${clause}), false)`
        : drizzleSql<boolean>`true`;
    });
    const rows = (await (kind === "document"
      ? reader
          .select({ id: idColumn, ...cols })
          .from(asked)
          .where(and(inArray(asked.id, part), isNull(asked.deletedAt)))
      : reader
          .select({ id: idColumn, ...cols })
          .from(TABLES[kind])
          .where(inArray(TABLES[kind].id, part)))) as Array<
      Record<string, unknown>
    >;
    for (const row of rows) {
      out.set(
        String(row.id),
        new Set(people.filter((_, n) => row[`r${n}`] === true))
      );
    }
  }
  return out;
}

/**
 * May anybody but `person` read this thing now? Every other person of the pod
 * is asked, guests included ({@link readersAmong}). False when it is not there.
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
  return ((await readersAmong(kind, [id], others)).get(id)?.size ?? 0) > 0;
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
        ...readers.map((userId) => documentReadableBy(userId, asked.id))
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
