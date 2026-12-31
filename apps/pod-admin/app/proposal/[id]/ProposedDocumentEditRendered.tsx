"use client";

/**
 * A waiting TEXT EDIT of a document, drawn INSIDE the document's own editor
 * (frame contract 54, plan 8516bc85 slice 2, founder 21 Dec 2026: "the
 * changes are not really showcasing inside the renderer, inline"): the
 * bundle's document cell runs on the stored body, read-only, with each hunk
 * of the change drawn as a suggestion (`proposedDocumentEdit`). The frame
 * joins no room and writes nothing; it tells the host what the person staged
 * with `synap:context-update` (`parseProposedDecisions`), received here by
 * the decisions door (`FrameDecisionsProvider`) and handed to the request
 * body's ONE decision state (`useHunkDecisions().replace`). Deciding stays
 * the request body's bar (`DecisionBar`): "approve one" only marks the hunk
 * and "Approve N selected" on the bar sends it (the same revise + approve the
 * diff page's plan sends); decided hunks stay drawn.
 *
 * The diff page (`children`: `DocumentUpdateChanges`) draws instead when:
 *   - the change is not a plain text edit whose hunks are exact
 *     (`proposedEditOf`), or the live document cannot be read;
 *   - the bar cannot send the hunks (`hunks` null while the edit has some);
 *   - the pod has no bundle, or its document cell did not declare
 *     `proposed-edit` (an older cell, contract below 54): `RenderedObject`
 *     keeps its `fallback`;
 *   - the frame reports a hunk it could not place in the text.
 * A change is never hidden.
 *
 * The marks are the diff (founder, 27 Dec 2026: the review is a mode of the
 * editor, not another screen): Side by side and Lines (`readings`) sit behind
 * "More". The editor stays mounted, hidden, under them: it holds what the
 * person staged on the marks. It fills the window as the live editor does,
 * leaving the request's one line and its bar in sight under it.
 */

import { useCallback, useMemo, useState, type ReactNode } from "react";
import {
  proposedDocumentEdit,
  type ProposedDecisions,
} from "@synap-core/types/cell-bridge";
import { Button } from "@heroui/react";
import { trpc } from "../../../lib/trpc";
import { contentMarksT } from "../../_lib/object/content/copy";
import { FillBottomGapContext } from "../../_lib/object/content/fill-height";
import { RenderedObject } from "../../_lib/object/content/rendered-object";
import { FrameDecisionsProvider } from "../../_lib/object/content/frame-decisions";
import type { InlineDocumentEdit } from "../../_lib/object/proposed/inline-document-edit";
import type { DocumentChange } from "../../_lib/object/content/document-changes-model";
import { liveDocument } from "./place-regions";
import type { DocumentHunkReview } from "./DocumentUpdateChanges";
import { movedSinceDraft, type HunkDecision } from "./document-hunks-model";
import { MovedSinceDraft } from "./MovedSinceDraft";
import {
  proposedEditOf,
  stagedReport,
  type ProposedEdit,
} from "./proposed-edit-model";

/** Under the editor: the change's one line and the bar (px), kept in sight. */
const DECISION_ROOM = 168;

export function ProposedDocumentEditRendered({
  edit,
  payload,
  status,
  regions,
  hunks,
  replaceDecisions,
  readings,
  children,
}: {
  /** The document the page shows, and the lens its cell runs in. */
  edit: InlineDocumentEdit;
  /** The request's own data (`p.request.data ?? p.data`). */
  payload: unknown;
  status: string;
  /** The regions the request changes (`documentChanges`). */
  regions: readonly DocumentChange[];
  /** The request body's hunk review (what the bar sends), null: decided whole. */
  hunks: DocumentHunkReview | null;
  /** Replace the body's staged decisions with the frame's map. */
  replaceDecisions: (next: Record<string, HunkDecision>) => void;
  /** The change's other readings (Side by side, Lines), behind "More". */
  readings: ReactNode;
  /** The diff page: the fallback. */
  children: ReactNode;
}) {
  // The same read the diff page and the hunk model make: one cache entry.
  const read = trpc.documents.get.useQuery(
    { documentId: edit.subject.documentId, format: "raw" },
    { retry: false }
  );
  const live = liveDocument(read);
  const content =
    live.kind === "ready" && live.type !== "html" ? live.content : null;
  const revision = live.kind === "ready" ? live.revision : null;
  const computed =
    content === null
      ? null
      : proposedEditOf({
          payload,
          status,
          live: { content, revision },
          regions,
        });
  // Keyed by its text, never its identity: a new `proposed` object restarts
  // the frame, and the caller's `regions` may be a new array per render.
  const key = computed ? JSON.stringify(computed) : null;
  const planned = useMemo(
    () => (key === null ? null : (JSON.parse(key) as ProposedEdit)),
    [key]
  );
  const proposed = useMemo(
    () => (planned ? proposedDocumentEdit(planned) : null),
    [planned]
  );
  // A hunk the frame could not place: the diff page draws the change.
  const [unplaced, setUnplaced] = useState(false);
  const known = useMemo(() => planned?.hunks ?? [], [planned]);
  const report = useCallback(
    (staged: ProposedDecisions) => {
      const next = stagedReport(staged, known);
      replaceDecisions(next.decisions);
      setUnplaced(next.unplaced);
    },
    [replaceDecisions, known]
  );
  const door = useMemo(() => ({ report }), [report]);
  const [more, setMore] = useState(false);
  const t = contentMarksT();

  // The bar can send the hunks only when its own review holds them.
  const barHolds = planned?.hunks ? hunks !== null : true;
  if (!planned || !proposed || !barHolds || unplaced)
    // The page may be laid out for the editor (full width): the diff page
    // keeps a document's width.
    return <div className="mx-auto w-full min-w-0 max-w-6xl">{children}</div>;
  return (
    <div data-proposed-document-edit="" className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {movedSinceDraft(payload, revision) && <MovedSinceDraft />}
        <Button
          size="sm"
          variant="light"
          radius="full"
          className="ml-auto"
          aria-expanded={more}
          data-more-readings=""
          onPress={() => setMore((m) => !m)}
        >
          {more ? t("diff.back") : t("diff.more")}
        </Button>
      </div>
      {more && (
        <div className="mx-auto w-full min-w-0 max-w-6xl">{readings}</div>
      )}
      <div hidden={more}>
        <FillBottomGapContext.Provider value={DECISION_ROOM}>
          <FrameDecisionsProvider value={door}>
            <RenderedObject
              subject={edit.subject}
              workspaceId={edit.workspaceId}
              title={edit.title}
              // The live editor's own place and size.
              fill
              // The stored body, not the room: the text the hunks were
              // computed on and approval applies to. No `roomDocumentId`: no
              // room joined.
              proposed={proposed}
              fallback={children}
            />
          </FrameDecisionsProvider>
        </FillBottomGapContext.Provider>
      </div>
    </div>
  );
}
