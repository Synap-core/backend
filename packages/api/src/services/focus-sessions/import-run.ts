/**
 * `focusSessions.importRun` — THE read of one import run's items, for its page
 * (pod admin's session page, "Items"). An import run IS its session: this
 * assembles, from what exists, where each item stands — the session's import
 * metadata, its staged item documents and the proposals filed in it. The
 * statuses and counts are decided by the pure model (`./import-run-model.ts`).
 *
 * The session read is the permission gate (`sessionReadableWhere`: its owner,
 * or a member of its roster on the human door). Its items are then read as
 * the session's OWNER, who staged them: a teammate reading the run sees the
 * same items, never a list of "gone" sources.
 *
 * Reads, the last three run together, each bounded:
 *   1. the session, projected to its owner and import keys;
 *   2. its staged items: the manifest's ids by primary key, plus a curate
 *      import's items (`importItemsWhere`, the `imports.get` scope), metadata
 *      keys only, never a body; at most {@link IMPORT_RUN_ITEMS_MAX};
 *   3. EVERY proposal filed in it (`proposals.session_id`, indexed) up to
 *      {@link IMPORT_RUN_PROPOSALS_MAX}, as a slim projection: the keys the
 *      statuses and counts need, never the graph's operations;
 *   4. the heavier keys (re-import rows, folder handling, needs-a-home paths)
 *      of the newest {@link IMPORT_RUN_DETAIL_MAX} only.
 *
 * `null` = the session is not the caller's to read (the door says NOT_FOUND);
 * `{ status: "not_import" }` = a session that is not an import run. A failed
 * read throws: an import with nothing staged reads zero items, never a
 * swallowed error.
 */

import { isUuid } from "@synap-core/types/property-render";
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
  personalRequestVisibleWhere,
} from "@synap/database";
import { isImportRunSession } from "@synap-core/types/imports";
import { sessionReadableWhere } from "../../access/session-visibility.js";
import { importItemsWhere } from "../imports/read-model.js";
import { readImportRunMade, type ImportRunMade } from "./import-run-made.js";
import { classifyDegradedReason } from "../capture-agent/capture-degraded-guidance.js";
import {
  deriveImportRun,
  type ImportRunDocRow,
  type ImportRunPageRequest,
  type ImportRunProposalRow,
  type ImportRunSessionFacts,
  type ImportRunView,
} from "./import-run-model.js";

/** The most staged items one read loads (a run past it says so). */
export const IMPORT_RUN_ITEMS_MAX = 5000;
/** The most proposals of one run the read loads, slim (a run past it says so). */
export const IMPORT_RUN_PROPOSALS_MAX = 1000;
/** The newest proposals whose heavier keys the read loads. */
export const IMPORT_RUN_DETAIL_MAX = 20;

export type ImportRunRead =
  | (ImportRunView & { made: ImportRunMade | null })
  | { status: "not_import"; sessionId: string };

const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v : null;

/** The session's import keys, from its projected metadata. */
export function importRunFacts(row: {
  manifestIds: unknown;
  curation: unknown;
  runResult?: unknown;
}): ImportRunSessionFacts {
  const curation = row.curation as Record<string, unknown> | null;
  const result =
    row.runResult && typeof row.runResult === "object"
      ? (row.runResult as Record<string, unknown>)
      : null;
  const groups = Array.isArray(curation?.groups) ? curation!.groups : [];
  return {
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
    runResult: result
      ? {
          proposalId: str(result.proposalId),
          filesProcessed: result.filesProcessed,
          filesFailed: result.filesFailed,
          reimport: result.reimport,
        }
      : null,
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
      title: focusSessions.title,
      ownerId: focusSessions.userId,
      intake: drizzleSql<unknown>`${focusSessions.metadata} -> 'intake'`,
      manifestIds: drizzleSql<unknown>`${focusSessions.metadata} #> '{run,sourceDocumentIds}'`,
      // A curate import's groups are few (the person names them): whole.
      curation: drizzleSql<unknown>`${focusSessions.metadata} -> 'importCuration'`,
      // The job's own result (a run that filed nothing records it here).
      runResult: drizzleSql<unknown>`${focusSessions.metadata} #> '{run,result}'`,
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

  if (
    !isImportRunSession({
      intake: session.intake,
      importCuration: session.curation,
    })
  ) {
    return { status: "not_import", sessionId: session.id };
  }
  const facts = importRunFacts(session);
  const owner = session.ownerId;

  // A manifest id that is not a uuid can name no document: the model reports
  // it as gone, it is never sent to the uuid column.
  const manifestIds = facts.manifestIds.slice(0, IMPORT_RUN_ITEMS_MAX);
  const lookup = manifestIds.filter((id) => isUuid(id));
  const [byManifest, curated, filed, detail, made] = await Promise.all([
    lookup.length
      ? database
          .select(DOC_COLUMNS)
          .from(documents)
          .where(
            and(
              inArray(documents.id, lookup),
              eq(documents.userId, owner),
              isNull(documents.deletedAt)
            )
          )
      : Promise.resolve([]),
    facts.curation
      ? database
          .select(DOC_COLUMNS)
          .from(documents)
          .where(importItemsWhere(owner, session.id))
          .limit(IMPORT_RUN_ITEMS_MAX + 1)
      : Promise.resolve([]),
    database
      .select({
        id: proposals.id,
        status: proposals.status,
        createdAt: proposals.createdAt,
        sourceDocumentIds: drizzleSql<unknown>`${proposals.data} -> 'sourceDocumentIds'`,
        buildGroupKey: drizzleSql<
          string | null
        >`${proposals.data} #>> '{importBuild,groupKey}'`,
        filesProcessed: drizzleSql<unknown>`${proposals.data} #> '{quality,counts,filesProcessed}'`,
        filesFailed: drizzleSql<unknown>`${proposals.data} #> '{quality,counts,filesFailed}'`,
        filesNotStructured: drizzleSql<unknown>`${proposals.data} #> '{quality,counts,filesNotStructured}'`,
        filesEmpty: drizzleSql<unknown>`${proposals.data} #> '{quality,counts,filesEmpty}'`,
        reimportFiles: drizzleSql<unknown>`${proposals.data} #> '{reimport,files}'`,
        reimportUnchanged: drizzleSql<unknown>`${proposals.data} #> '{reimport,unchanged}'`,
        reimportDeletedInPod: drizzleSql<unknown>`${proposals.data} #> '{reimport,deletedInPod}'`,
        needsAHomeCount: drizzleSql<unknown>`${proposals.data} -> 'needsAHomeCount'`,
        hasNeedsAHome: drizzleSql<boolean>`jsonb_typeof(${proposals.data} -> 'needsAHome') = 'array'`,
        linkedByName: drizzleSql<unknown>`${proposals.data} #> '{identities,matchedByName}'`,
        linkedBySignal: drizzleSql<unknown>`${proposals.data} #> '{identities,linkedBySignal}'`,
      })
      .from(proposals)
      .where(
        and(
          eq(proposals.sessionId, session.id),
          personalRequestVisibleWhere(args.userId)
        )
      )
      .orderBy(desc(proposals.createdAt), desc(proposals.id))
      .limit(IMPORT_RUN_PROPOSALS_MAX + 1),
    database
      .select({
        id: proposals.id,
        reimport: drizzleSql<unknown>`${proposals.data} -> 'reimport'`,
        corpusMap: drizzleSql<unknown>`${proposals.data} -> 'corpusMap'`,
        needsAHome: drizzleSql<unknown>`${proposals.data} -> 'needsAHome'`,
      })
      .from(proposals)
      .where(
        and(
          eq(proposals.sessionId, session.id),
          personalRequestVisibleWhere(args.userId)
        )
      )
      .orderBy(desc(proposals.createdAt), desc(proposals.id))
      .limit(IMPORT_RUN_DETAIL_MAX),
    // What its approved proposals made (the result page, decision 99b638b1).
    readImportRunMade({
      sessionId: session.id,
      userId: args.userId,
      sessionTitle: session.title ?? null,
      database,
    }),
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

  const view = deriveImportRun({
    sessionId: session.id,
    facts: { ...facts, manifestIds },
    docs,
    proposals: filed.slice(
      0,
      IMPORT_RUN_PROPOSALS_MAX
    ) as ImportRunProposalRow[],
    details: detail,
    classify: classifyDegradedReason,
    page: args.page,
    truncated: {
      items:
        facts.manifestIds.length > IMPORT_RUN_ITEMS_MAX ||
        curated.length > IMPORT_RUN_ITEMS_MAX,
      proposals: filed.length > IMPORT_RUN_PROPOSALS_MAX,
    },
  });
  return { ...view, made };
}
