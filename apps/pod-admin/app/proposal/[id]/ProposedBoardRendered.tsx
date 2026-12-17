"use client";

/**
 * A pending change of a WHITEBOARD, drawn ON the board (plan b24e4f1a, Track
 * 1 slice 1): the board's own renderer cell runs on the board as it is, live
 * and read-only, with the change drawn over it (a moved or resized shape as
 * an outline where it would go, a removed shape struck), when that cell
 * declared it draws a proposed state (frame contract v9). Deciding stays the
 * page's bar (`DecisionBar`); before it, a change of several shapes can be
 * decided shape by shape (slice 2): "Choose shapes" opens the list of the
 * request's shapes, each with Leave out / Put back (the pod's per-item doors,
 * `ItemLeaveOut`), and a left-out shape is no longer drawn as changing
 * (`proposedBoardState`). The host cannot learn which shape the reader
 * selected in the frame, so the shapes are listed (`board-shapes-model.ts`).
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

import { useId, useMemo, useState, type ReactNode } from "react";
import { Button, Spinner } from "@heroui/react";
import { ChevronDown } from "lucide-react";
import type { CellFrameProposedField } from "@synap-core/types/cell-bridge";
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
import { ItemLeaveOut } from "./ProposedObject";
import {
  BOARD_SHAPES_MIN,
  boardShapeRows,
  type BoardShapeRow,
} from "./board-shapes-model";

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
  leaveOut = false,
  children,
}: {
  /** The request this page's bar decides. */
  proposal: BoardRequestFacts & { targetId?: string | null };
  /** The reader may leave a shape out (the request waits to be decided). */
  leaveOut?: boolean;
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
  const shapes =
    leaveOut && board.fields.length >= BOARD_SHAPES_MIN ? (
      <BoardShapes
        proposalId={proposal.id}
        fields={board.fields}
        data={proposal.data}
      />
    ) : null;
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
  if (!v || v.type !== "whiteboard" || !v.documentId)
    return (
      <>
        {own}
        {shapes}
      </>
    );
  return (
    <div
      data-proposed-board-rendered=""
      className="flex min-w-0 flex-col gap-3"
    >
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
      {shapes}
    </div>
  );
}

/**
 * "Choose shapes · 2 of 3 will change": folded until opened, then one row
 * per shape of this request, each with Leave out / Put back. A left-out row
 * is struck AND says so in words. Every shape left out: a line says that
 * approving changes nothing on the board. What was just pressed holds until the
 * request is read again (`ItemLeaveOut` invalidates it).
 */
function BoardShapes({
  proposalId,
  fields,
  data,
}: {
  proposalId: string;
  fields: readonly CellFrameProposedField[];
  data: unknown;
}) {
  const t = useT(PROPOSED_CHANGES_CATALOGS);
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [pressed, setPressed] = useState<Record<string, boolean>>({});
  const rows = boardShapeRows(fields, data).map((row) =>
    row.ref in pressed ? { ...row, leftOut: pressed[row.ref]! } : row
  );
  const kept = rows.filter((r) => !r.leftOut).length;
  return (
    <section
      data-board-shapes=""
      aria-label={t("board.shapes.label")}
      className="flex min-w-0 flex-col gap-1.5"
    >
      <Button
        size="sm"
        variant="light"
        radius="md"
        aria-expanded={open}
        aria-controls={listId}
        data-board-shapes-toggle=""
        className="self-start px-2 text-[12.5px] text-foreground/80"
        endContent={
          <ChevronDown
            aria-hidden
            className={`h-3.5 w-3.5 ${open ? "rotate-180" : ""}`}
          />
        }
        onPress={() => setOpen((o) => !o)}
      >
        {t("board.shapes.toggle", { kept, n: rows.length })}
      </Button>
      {/* Approving then writes nothing (approved with no effect, as an
          update pack whose items were all rejected): said before the bar,
          folded or not, never a surprise. */}
      {kept === 0 && (
        <p
          role="status"
          data-board-shapes-none=""
          className="text-[12.5px] text-foreground/80"
        >
          {t("board.shapes.none")}
        </p>
      )}
      {open && (
        <ul
          id={listId}
          className="flex flex-col divide-y divide-foreground/[0.05] rounded-lg bg-foreground/[0.03] px-3 py-1 ring-1 ring-inset ring-foreground/10"
        >
          {rows.map((row) => (
            <li
              key={row.ref}
              data-board-shape={row.ref}
              {...(row.leftOut ? { "data-left-out": "" } : {})}
              className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 py-1.5 text-[13px]"
            >
              <span
                className={`min-w-0 flex-1 break-words ${
                  row.leftOut
                    ? "text-foreground/60 line-through"
                    : "text-foreground/90"
                }`}
              >
                <ShapeLine row={row} />
              </span>
              {row.leftOut && (
                <span className="text-[12px] font-medium text-foreground/70">
                  {t("board.shape.leftOut")}
                </span>
              )}
              <ItemLeaveOut
                proposalId={proposalId}
                itemRef={row.ref}
                leftOut={row.leftOut}
                onChange={(next) =>
                  setPressed((p) => {
                    const rest = { ...p };
                    delete rest[row.ref];
                    return next === null ? rest : { ...rest, [row.ref]: next };
                  })
                }
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const VERB_KEY = {
  moved: "board.shape.moved",
  resized: "board.shape.resized",
  restyled: "board.shape.restyled",
  removed: "board.shape.removed",
} as const satisfies Record<BoardShapeRow["verbs"][number], string>;

/** "Shape 2: moved, resized", or the text the change gives it. */
function ShapeLine({ row }: { row: BoardShapeRow }) {
  const t = useT(PROPOSED_CHANGES_CATALOGS);
  const name = row.text
    ? t("board.shape.text", { text: row.text })
    : t("board.shape.name", { n: row.n });
  const what = row.verbs.map((v) => t(VERB_KEY[v])).join(", ");
  return <>{what ? t("board.shape.line", { name, what }) : name}</>;
}
