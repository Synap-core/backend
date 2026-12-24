/**
 * The names of what is placed on a board, for ONE reader: read live, by id, on
 * the reader's own floor (`scopedDb`, which also applies the acting key's
 * grant), in one read per kind of thing whatever the number of shapes.
 *
 * A board stores references only. What this reader may not open, what was
 * deleted and what never existed answer the same: the reference, no name and
 * no kind.
 */
import { and, inArray, isNull } from "@synap/database";
import { cellInstances, entities, views } from "@synap/database/schema";
import { isUuid } from "@synap-core/types/property-render";
import { AccessContext, scopedDb } from "../../access/index.js";
import { loadReadableDocumentTitles } from "../../utils/document-edit-access.js";
import { readableBoardDocuments } from "./board-pieces.js";
import type { BoardSceneShape } from "./board-scene.js";

export interface BoardNamesReader {
  userId: string;
  /** A key bound to one space reads that space's things only. */
  confinedWorkspaceId?: string | null;
}

type Placed = { id: string; workspaceId: string | null };

/** `shapes` with the name (and a record's kind) of each thing the reader may open. */
export async function withBoardNames(
  shapes: readonly BoardSceneShape[],
  reader: BoardNamesReader
): Promise<BoardSceneShape[]> {
  const ids = (
    key: "entityId" | "viewId" | "cellInstanceId" | "documentId"
  ) => [
    ...new Set(
      shapes
        .map((s) => s.refs?.[key])
        .filter((id): id is string => !!id && isUuid(id))
    ),
  ];
  const [entityIds, viewIds, cellIds, documentIds] = [
    ids("entityId"),
    ids("viewId"),
    ids("cellInstanceId"),
    ids("documentId"),
  ];
  const access = scopedDb(AccessContext.operator({ userId: reader.userId }));
  const confined = reader.confinedWorkspaceId ?? null;
  const inReach = (row: Placed, home?: string | null) =>
    !confined ||
    row.workspaceId === confined ||
    (row.workspaceId === null && home === confined);

  const [entityRows, viewRows, cellRows, documentRows] = await Promise.all([
    entityIds.length
      ? access.findMany<
          Placed & {
            title: string | null;
            type: string;
            homeWorkspaceId: string | null;
          }
        >(entities, {
          where: and(
            inArray(entities.id, entityIds),
            isNull(entities.deletedAt)
          ),
          columns: {
            id: true,
            title: true,
            type: true,
            workspaceId: true,
            homeWorkspaceId: true,
          },
        })
      : [],
    viewIds.length
      ? access.findMany<Placed & { name: string | null }>(views, {
          where: inArray(views.id, viewIds),
          columns: { id: true, name: true, workspaceId: true },
        })
      : [],
    cellIds.length
      ? access.findMany<
          Placed & { name: string | null; sourceDocumentId: string | null }
        >(cellInstances, {
          where: inArray(cellInstances.id, cellIds),
          columns: {
            id: true,
            name: true,
            sourceDocumentId: true,
            workspaceId: true,
          },
        })
      : [],
    readableBoardDocuments(reader.userId, documentIds),
  ]);
  // A cell that shows a page is called what the page is called.
  const pageIds = cellRows.flatMap((c) => c.sourceDocumentId ?? []);
  const pageTitles = pageIds.length
    ? await loadReadableDocumentTitles(reader.userId, pageIds)
    : new Map<string, string>();

  const entityById = new Map(
    entityRows
      .filter((r) => inReach(r, r.homeWorkspaceId))
      .map((r) => [r.id, r])
  );
  const viewById = new Map(
    viewRows.filter((r) => inReach(r)).map((r) => [r.id, r])
  );
  const cellById = new Map(
    cellRows.filter((r) => inReach(r)).map((r) => [r.id, r])
  );

  const documentById = new Map(
    documentRows.filter((r) => inReach(r)).map((r) => [r.id, r])
  );

  return shapes.map((shape) => {
    const { refs } = shape;
    if (refs?.entityId && !refs.entityId.startsWith("pending-")) {
      const row = entityById.get(refs.entityId);
      const { entityType: _stored, ...reference } = refs;
      return row
        ? {
            ...shape,
            ...(row.title ? { title: row.title } : {}),
            refs: { ...reference, entityType: row.type },
          }
        : { ...shape, refs: reference };
    }
    if (refs?.viewId) {
      const name = viewById.get(refs.viewId)?.name;
      return name ? { ...shape, title: name } : shape;
    }
    if (refs?.cellInstanceId) {
      const cell = cellById.get(refs.cellInstanceId);
      const name = cell?.sourceDocumentId
        ? pageTitles.get(cell.sourceDocumentId)
        : cell?.name;
      return name ? { ...shape, title: name } : shape;
    }
    if (refs?.documentId && refs.viewId) {
      const name = documentById.get(refs.documentId)?.title;
      return name ? { ...shape, title: name } : shape;
    }
    return shape;
  });
}
