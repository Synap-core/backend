/**
 * `focusSessions.importRun` — THE read of one import run's items, for its page
 * (pod admin's session page, "Items"). An import run IS its session: this
 * assembles, from what exists, where each item stands — the session's import
 * metadata, its staged item documents and the proposals filed in it. The
 * statuses and counts are decided by the pure model (`./import-run-model.ts`).
 *
 * Reads, run together, each bounded:
 *   1. the session (readable by the caller), projected to its import keys;
 *   2. its staged items: the manifest's ids by primary key, plus a curate
 *      import's items (`importItemsWhere`, the `imports.get` scope), metadata
 *      keys only, never a body; at most {@link IMPORT_RUN_ITEMS_MAX};
 *   3. the proposals filed in it (`proposals.session_id`, indexed), newest
 *      first, at most {@link IMPORT_RUN_PROPOSALS_MAX}, `data` projected to the
 *      keys the page reads — never the graph's operations.
 *
 * `null` = the session is not the caller's to read (the door says NOT_FOUND);
 * `{ status: "not_import" }` = a session that is not an import run. A failed
 * read throws: an import with nothing staged reads zero items, never a
 * swallowed error.
 */

import {
  db,
  and,
  desc,
  eq,
  inArray,
  isNull,
  documents,
  focusSessions,
  proposals,
  drizzleSql,
} from "@synap/database";
import { sessionReadableWhere } from "../../access/session-visibility.js";
import { importItemsWhere } from "../imports/read-model.js";
import {
  deriveImportRun,
  isImportRun,
  type ImportRunDocRow,
  type ImportRunPageRequest,
  type ImportRunProposalRow,
  type ImportRunSessionFacts,
  type ImportRunView,
} from "./import-run-model.js";

/** The most staged items one read loads (counts past it are cut, and say so). */
export const IMPORT_RUN_ITEMS_MAX = 5000;
/** The most proposals of one run the read loads (newest first). */
export const IMPORT_RUN_PROPOSALS_MAX = 50;

export type ImportRunRead =
  ImportRunView | { status: "not_import"; sessionId: string };

const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v : null;

/** The session's import keys, from its projected metadata. */
export function importRunFacts(row: {
  intake: unknown;
  manifestIds: unknown;
  curation: unknown;
}): ImportRunSessionFacts {
  const intake = row.intake as Record<string, unknown> | null;
  const curation = row.curation as Record<string, unknown> | null;
  const groups = Array.isArray(curation?.groups) ? curation!.groups : [];
  return {
    intakeDoor: str(intake?.door),
    curation:
      curation && curation.version === 1
        ? {
            phase: str(curation.phase),
            groups: groups.flatMap((g) => {
              const group = g as Record<string, unknown> | null;
              const key = str(group?.key);
              return key
                ? [{ key, buildProposalId: str(group?.buildProposalId) }]
                : [];
            }),
          }
        : null,
    manifestIds: Array.isArray(row.manifestIds)
      ? row.manifestIds.filter((id): id is string => typeof id === "string")
      : [],
  };
}

/** The staged item columns the model reads: metadata keys, never a body. */
const DOC_COLUMNS = {
  id: documents.id,
  title: documents.title,
  createdAt: documents.createdAt,
  path: drizzleSql<
    string | null
  >`${documents.metadata} #>> '{intakeSource,path}'`,
  degradedReason: drizzleSql<
    string | null
  >`${documents.metadata} #>> '{intakeSource,degraded,reason}'`,
  restructuredAt: drizzleSql<
    string | null
  >`${documents.metadata} #>> '{intakeSource,restructuredAt}'`,
  itemTitle: drizzleSql<
    string | null
  >`${documents.metadata} #>> '{importItem,title}'`,
  decision: drizzleSql<
    string | null
  >`${documents.metadata} #>> '{importCuration,decision}'`,
  groupKeys: drizzleSql<unknown>`${documents.metadata} #> '{importCuration,groupKeys}'`,
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function readImportRun(args: {
  sessionId: string;
  userId: string;
  database?: typeof db;
  /** Honour the human-roster read branch (`sessionReadableWhere`). Default false. */
  roster?: boolean;
  page?: ImportRunPageRequest;
}): Promise<ImportRunRead | null> {
  const database = args.database ?? db;
  const [session] = await database
    .select({
      id: focusSessions.id,
      intake: drizzleSql<unknown>`${focusSessions.metadata} -> 'intake'`,
      manifestIds: drizzleSql<unknown>`${focusSessions.metadata} #> '{run,sourceDocumentIds}'`,
      // A curate import's groups are few (the person names them): whole.
      curation: drizzleSql<unknown>`${focusSessions.metadata} -> 'importCuration'`,
    })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.id, args.sessionId),
        sessionReadableWhere({ userId: args.userId, roster: args.roster })
      )
    )
    .limit(1);
  if (!session) return null;

  const facts = importRunFacts({
    intake: session.intake,
    manifestIds: session.manifestIds,
    curation: session.curation,
  });
  if (!isImportRun(facts)) {
    return { status: "not_import", sessionId: session.id };
  }

  // A manifest id that is not a uuid can name no document: it is reported as
  // unreadable by the model, never sent to the uuid column.
  const manifestIds = facts.manifestIds
    .filter((id) => UUID.test(id))
    .slice(0, IMPORT_RUN_ITEMS_MAX);
  const [byManifest, curated, filed] = await Promise.all([
    manifestIds.length
      ? database
          .select(DOC_COLUMNS)
          .from(documents)
          .where(
            and(
              inArray(documents.id, manifestIds),
              eq(documents.userId, args.userId),
              isNull(documents.deletedAt)
            )
          )
      : Promise.resolve([]),
    facts.curation
      ? database
          .select(DOC_COLUMNS)
          .from(documents)
          .where(importItemsWhere(args.userId, session.id))
          .limit(IMPORT_RUN_ITEMS_MAX + 1)
      : Promise.resolve([]),
    database
      .select({
        id: proposals.id,
        status: proposals.status,
        createdAt: proposals.createdAt,
        sourceDocumentIds: drizzleSql<unknown>`${proposals.data} -> 'sourceDocumentIds'`,
        qualityCounts: drizzleSql<unknown>`${proposals.data} #> '{quality,counts}'`,
        reimport: drizzleSql<unknown>`${proposals.data} -> 'reimport'`,
        corpusMap: drizzleSql<unknown>`${proposals.data} -> 'corpusMap'`,
        needsAHome: drizzleSql<unknown>`${proposals.data} -> 'needsAHome'`,
        needsAHomeCount: drizzleSql<unknown>`${proposals.data} -> 'needsAHomeCount'`,
        buildGroupKey: drizzleSql<
          string | null
        >`${proposals.data} #>> '{importBuild,groupKey}'`,
      })
      .from(proposals)
      .where(eq(proposals.sessionId, session.id))
      .orderBy(desc(proposals.createdAt), desc(proposals.id))
      .limit(IMPORT_RUN_PROPOSALS_MAX + 1),
  ]);

  const seen = new Set<string>();
  const docs: ImportRunDocRow[] = [];
  for (const row of [...byManifest, ...curated]) {
    if (seen.has(row.id) || docs.length >= IMPORT_RUN_ITEMS_MAX) continue;
    seen.add(row.id);
    docs.push({
      ...row,
      groupKeys: Array.isArray(row.groupKeys)
        ? row.groupKeys.filter((k): k is string => typeof k === "string")
        : [],
    });
  }
  // Staging order: the page lists items as they came in.
  docs.sort(
    (a, b) =>
      a.createdAt.getTime() - b.createdAt.getTime() ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );

  return deriveImportRun({
    sessionId: session.id,
    // Every id the manifest names (to the cap), a non-uuid one included.
    facts: {
      ...facts,
      manifestIds: facts.manifestIds.slice(0, IMPORT_RUN_ITEMS_MAX),
    },
    docs,
    proposals: filed.slice(
      0,
      IMPORT_RUN_PROPOSALS_MAX
    ) as ImportRunProposalRow[],
    page: args.page,
    truncated: {
      items:
        facts.manifestIds.length > IMPORT_RUN_ITEMS_MAX ||
        curated.length > IMPORT_RUN_ITEMS_MAX,
      proposals: filed.length > IMPORT_RUN_PROPOSALS_MAX,
    },
  });
}
