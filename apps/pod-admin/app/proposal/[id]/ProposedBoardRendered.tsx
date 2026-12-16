"use client";

/**
 * A pending change of a WHITEBOARD, drawn ON the board (plan b24e4f1a, Track
 * 1 slice 1): the board's own renderer cell runs on the board as it is, live
 * and read-only, with the change drawn over it (a moved or resized shape as
 * an outline where it would go, a removed shape struck), when that cell
 * declared it draws a proposed state (frame contract v9). Deciding stays the
 * page's bar (`DecisionBar`), whole: leaving a shape out is slice 2.
 *
 * Every request waiting on the same board is drawn at once (founder, 15 Dec
 * 2026), each field named by its request; the cell tells the one this bar
 * decides from the others (`proposedBoardState`, `requestId`). The waiting
 * list is the page's own read (`pendingChangesInput` on the board's
 * document, the door's cache entry), and the view the page's own
 * (`views.get`): nothing is read twice.
 *
 * Any other case keeps the page's own drawing (`children`, the request's
 * body, else one line per kind of change: "Changes 2 shapes on the board"):
 * no board in the payload, a view that cannot be read, no renderer, a cell
 * that did not declare the input.
 */

import { useMemo, type ReactNode } from "react";
import { Spinner } from "@heroui/react";
import { viewBindingRender } from "@synap-core/types/renderer-resolution";
import {
  boardChangeOf,
  proposedBoardState,
  type BoardRequestFacts,
} from "@synap-core/types/whiteboard";
import { trpc } from "../../../lib/trpc";
import { useT } from "../../../lib/i18n/locale-provider";
import { PROPOSED_CHANGES_CATALOGS } from "../../_lib/object/proposed/copy";
import { RenderedObject } from "../../_lib/object/content/rendered-object";
import {
  pendingChangesInput,
  type PendingChange,
} from "../../_lib/object/proposed/proposed-changes-model";

type ViewRead = {
  view?: {
    id?: string;
    name?: string | null;
    type?: string | null;
    workspaceId?: string | null;
    config?: unknown;
    documentId?: string | null;
  };
};

export function ProposedBoardRendered({
  proposal,
  children,
}: {
  /** The request this page's bar decides. */
  proposal: BoardRequestFacts & { targetId?: string | null };
  /** The page's own drawing of the change (null: it draws none). */
  children: ReactNode;
}) {
  const t = useT(PROPOSED_CHANGES_CATALOGS);
  const board = boardChangeOf(proposal);
  const documentId = board?.documentId ?? proposal.targetId ?? "";
  const view = trpc.views.get.useQuery(
    { id: board?.viewId ?? "" },
    { enabled: !!board }
  );
  const waiting = trpc.proposals.list.useQuery(
    pendingChangesInput(documentId),
    { enabled: !!board && documentId.length > 0, staleTime: 30_000 }
  );
  const items = (waiting.data?.items ?? []) as unknown as PendingChange[];
  const proposed = useMemo(
    () => proposedBoardState(proposal, items as BoardRequestFacts[]),
    [proposal, items]
  );
  if (!board || !proposed) return <>{children}</>;
  if (view.isLoading)
    return (
      <div className="flex justify-center py-8">
        <Spinner size="sm" label={t("board.loading")} />
      </div>
    );
  // The page's own drawing: the request's body, else what it does in words.
  const changed = board.fields.filter((f) => f.op !== "remove").length;
  const removed = board.fields.length - changed;
  const own = children ?? (
    <ul data-board-change-summary="" className="flex flex-col gap-1">
      {changed > 0 && (
        <li className="text-[13px] text-foreground/90">
          {t("board.changes", { n: changed })}
        </li>
      )}
      {removed > 0 && (
        <li className="text-[13px] text-foreground/90">
          {t("board.removes", { n: removed })}
        </li>
      )}
    </ul>
  );
  const v = (view.data as ViewRead | undefined)?.view;
  if (!v || v.type !== "whiteboard" || !v.documentId) return <>{own}</>;
  return (
    <div data-proposed-board-rendered="" className="min-w-0">
      <RenderedObject
        subject={{
          kind: "view",
          viewId: v.id ?? board.viewId,
          viewType: "whiteboard",
          render: viewBindingRender(v.config),
        }}
        workspaceId={v.workspaceId ?? null}
        title={v.name?.trim() ?? ""}
        fill
        // The board as it is: its room, joined read-only (a proposed state
        // never writes it; `CellByKey`).
        roomDocumentId={v.documentId}
        proposed={proposed}
        fallback={own}
      />
    </div>
  );
}
