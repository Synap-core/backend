"use client";

/**
 * A pending request drawn AS the object it creates, changes, moves or removes
 * (wave 7 slice 2, design fe9803a4 §2.4, §6.3, §6.4). It replaces the record
 * card: the object's fields in the order its own page plans them, each change
 * marked where it happens (the before struck, the after underlined, a gutter
 * glyph, words for a screen reader: never colour alone), a status move in the
 * object's status slot, a removal struck, a drifted field marked with its
 * value now. The rules live in `proposed-object-model.ts`; this only draws
 * them. The dashed frame around it is the request page's (`ProposedFrame`).
 *
 *   ProposedObject  one object's layer.
 *   ProposedItem    one item of a capture, in its own frame, with "Leave out"
 *                   / "Put back" (the pod's per-item doors `rejectItem` /
 *                   `restoreItem`) when the person may leave it out.
 *   RecordGroupList one kind's items, capped, then "Show all N <kind>".
 *   PartEdgeList    the links a capture makes between its parts.
 */

import { useState, type ReactNode } from "react";
import { Button } from "@heroui/react";
import { AlertTriangle, ArrowRight } from "lucide-react";
import type { MediaRef } from "@synap-core/types/presentation";
import {
  nounParams,
  resolveNoun,
  resolveObjectNounPlural,
} from "@synap-core/types/vocabulary";
import { trpc } from "../../../lib/trpc";
import { kindIcon, kindLabel } from "../../_lib/object/kind-icon";
import { MediaView } from "../../_lib/media/media-view";
import { Gutter, TextDiff } from "../../_lib/object/content/document-changes";
import { isHtmlPage, ProposedDocumentBody } from "./ProposedDocumentBody";
import { ProposedFrame } from "./ProposedFrame";
import { StatusMoveRow } from "./StatusMoveRow";
import { CodeSide, Value } from "./ProposedValue";
import { proposalPageT } from "./copy";
import {
  textIsObject,
  type FrameState,
} from "@synap-core/types/proposals/readings";
import type { PartEdge } from "./composite-parts-model";
import type { RecordGroup } from "./record-groups";
import type { RecordValue } from "./proposal-record-model";
import type { LayerRow, ObjectLayerView } from "./proposed-object-model";

/** Label beside value from a phone's width up; one column below it. */
const ROWS_CLASS =
  "grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-[minmax(6rem,11rem)_1fr]";

/** An added or rewritten value: underlined (never colour alone). */
export const INS_CLASS =
  "rounded-sm bg-status-healthy/20 underline decoration-status-healthy decoration-2 underline-offset-2";
/** A removed or replaced value: struck. */
export const DEL_CLASS =
  "rounded-sm bg-status-down/15 text-foreground/70 line-through decoration-status-down/60";

function Empty() {
  const t = proposalPageT();
  return <em className="text-foreground/70">{t("record.empty")}</em>;
}

function Side({
  value,
  title,
}: {
  value: RecordValue | null | undefined;
  title?: string;
}) {
  return value ? <Value value={value} title={title} /> : <Empty />;
}

/** The after side of a change: underlined, said as "Added:" / "After:". */
function After({ row, said }: { row: LayerRow; said: string }) {
  // A rewritten text carries its own marks, word by word.
  if (row.after?.kind === "changes") return <Side value={row.after} />;
  return (
    <ins data-layer-after="" className={INS_CLASS}>
      <span className="sr-only">{said} </span>
      <Side value={row.after} title={row.label} />
    </ins>
  );
}

function Before({ row, said }: { row: LayerRow; said: string }) {
  return (
    <del data-layer-before="" className={DEL_CLASS}>
      <span className="sr-only">{said} </span>
      <Side value={row.before} />
    </del>
  );
}

function Row({ row, op }: { row: LayerRow; op: ObjectLayerView["op"] }) {
  const t = proposalPageT();
  const { mark } = row;
  const gutter = mark === "add" ? "add" : mark === "change" ? "change" : "del";
  // A removal drawn on a removed object: struck, with no word per row (the
  // corner mark already says it will be removed).
  const glyph = mark !== "same" && mark !== "new" && op !== "delete";
  const codeSides =
    mark === "change" &&
    (row.before?.kind === "code" || row.before?.kind === "page") &&
    row.after;

  let value: ReactNode;
  if (codeSides) {
    // Struck-through code would be unreadable: the two sides, named.
    value = (
      <span className="flex min-w-0 flex-col gap-2">
        <CodeSide side="before" value={row.before!} />
        <CodeSide side="after" value={row.after!} title={row.label} />
      </span>
    );
  } else if (mark === "same" || mark === "new") {
    value = <Side value={row.after} title={row.label} />;
  } else if (mark === "add") {
    value = <After row={row} said={t("object.markAdd")} />;
  } else if (mark === "remove") {
    value =
      row.before === undefined ? (
        // The viewer may not read what it removes: only that it does.
        <span className="text-[12px] text-status-down">
          {t("record.removed")}
        </span>
      ) : (
        <>
          <Before row={row} said={t("object.markRemove")} />
          {op !== "delete" && (
            <span className="text-[12px] text-status-down">
              {t("record.removed")}
            </span>
          )}
        </>
      );
  } else {
    value = (
      <>
        {row.before !== undefined && row.after?.kind !== "changes" && (
          <>
            <Before row={row} said={t("object.markBefore")} />
            <ArrowRight
              aria-hidden
              className="h-3.5 w-3.5 shrink-0 text-foreground/40"
            />
          </>
        )}
        <After row={row} said={t("object.markAfter")} />
      </>
    );
  }

  return (
    <div
      data-record-field={row.key}
      data-layer-mark={mark}
      className={
        row.wide ? "flex min-w-0 flex-col gap-1 sm:col-span-2" : "contents"
      }
    >
      <dt className="flex min-w-0 items-baseline gap-1 text-[12px] font-medium text-foreground/70 sm:pt-0.5">
        {glyph && <Gutter mark={gutter} />}
        <span className="min-w-0 break-words">{row.label}</span>
        {glyph && (
          <span className="sr-only">
            {mark === "add"
              ? t("object.markAdd")
              : mark === "change"
                ? t("object.markChange")
                : t("object.markRemove")}
          </span>
        )}
      </dt>
      <dd className="mb-1 flex min-w-0 flex-col gap-1 text-[13px] leading-relaxed text-foreground/90 sm:mb-0">
        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
          {value}
        </span>
        {row.stale && (
          <span
            data-layer-drift=""
            className="flex min-w-0 flex-wrap items-center gap-1.5 text-[12px] text-warning"
          >
            <AlertTriangle aria-hidden className="h-3.5 w-3.5 shrink-0" />
            <span>{t("frame.drift")}</span>
            {row.now && (
              <>
                <span aria-hidden className="text-foreground/40">
                  ·
                </span>
                <span className="text-foreground/70">{t("object.now")}</span>
                <span className="text-foreground/85">
                  <Value value={row.now} />
                </span>
              </>
            )}
          </span>
        )}
      </dd>
    </div>
  );
}

export function ProposedObject({
  view,
  inline = false,
  framed = false,
  media,
  mediaAlt,
  why = null,
  leftOut = false,
  onRetry,
  children,
  drawDocument,
}: {
  view: ObjectLayerView;
  /**
   * The object IS the request's one object: drawn on the page's own surface,
   * with no heading of its own, since the page header already names it and
   * draws its kind (page-grammar §8; founder, 29 Nov 2026).
   */
  inline?: boolean;
  /** A frame around it is its edge (`ProposedFrame`): no box of its own. */
  framed?: boolean;
  /** Its image (an upload waiting for approval), drawn as a thumbnail. */
  media?: MediaRef | null;
  /** The image's name for someone who cannot see it. */
  mediaAlt?: string;
  /** A move's reason sentence its pills already say (`MOVE_SAYS_REASON`). */
  why?: string | null;
  /** A capture's item the person left out: drawn struck. */
  leftOut?: boolean;
  /** Read the object as it is now again, after a failed read. */
  onRetry?: () => void;
  /** What sits under it: its twins and its choice. */
  children?: ReactNode;
  /**
   * Draws a document this request would CREATE with the document's own
   * renderer (`ProposedDocumentRendered`): its markdown body handed over,
   * the page's own preview as the fallback. Absent: the preview.
   */
  drawDocument?: (markdown: string, own: ReactNode) => ReactNode;
}) {
  const t = proposalPageT();
  const [all, setAll] = useState(false);
  const KindIcon = view.kind ? kindIcon(view.kind) : null;
  const title = view.title ?? "Untitled";
  const struck = view.op === "delete" || leftOut;
  /* A rule's or a skill's text IS the object (slice 1b): it leads, whole,
     with no field label over it; its other fields follow. */
  const textLeads = textIsObject(view.kind);
  const text =
    view.bodyChange !== undefined ? (
      <div data-object-text="change" className="min-w-0">
        <TextDiff change={view.bodyChange} />
      </div>
    ) : view.body !== undefined ? (
      drawDocument &&
      view.kind === "document" &&
      view.op === "create" &&
      !isHtmlPage(view.body) ? (
        drawDocument(
          view.body,
          <ProposedDocumentBody content={view.body} defaultOpen={textLeads} />
        )
      ) : (
        <ProposedDocumentBody content={view.body} defaultOpen={textLeads} />
      )
    ) : null;
  const rows = all ? [...view.rows, ...view.more] : view.rows;
  // Named by its kind when it is known; a refused read may not tell it.
  const named = !!view.kind && view.kind !== "entity";
  const obj = nounParams(resolveNoun(view.kind));

  return (
    <section
      // Inline, the page's own heading names it: no second (or "Untitled") name.
      aria-label={inline ? undefined : title}
      data-proposed-record={view.ref}
      data-proposed-op={view.op}
      data-record-inline={inline ? "" : undefined}
      data-left-out={leftOut ? "" : undefined}
      className={`flex min-w-0 flex-col gap-3 ${
        inline || framed
          ? ""
          : "rounded-lg bg-foreground/[0.03] px-4 py-3.5 ring-1 ring-inset ring-foreground/10"
      } ${struck ? "text-foreground/60" : ""}`}
    >
      {!inline && (
        <header className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1">
          <h2
            className={`min-w-0 break-words font-heading text-[17px] font-medium leading-snug text-foreground ${
              struck ? "line-through decoration-foreground/40" : ""
            }`}
          >
            {title}
          </h2>
          {view.kind && KindIcon && (
            <span
              data-record-kind=""
              className="inline-flex items-center gap-1 text-[12px] text-foreground/70"
            >
              <KindIcon aria-hidden className="h-3.5 w-3.5" />
              {kindLabel(view.kind)}
            </span>
          )}
        </header>
      )}
      {media && (
        <MediaView media={media} alt={mediaAlt ?? title} size="thumb" />
      )}
      {/* The object's status slot: its move, as the move. */}
      {view.move && (
        <div data-status-slot="">
          <StatusMoveRow move={view.move} why={why} />
        </div>
      )}
      {view.beforeHidden && (
        <p data-layer-floor="" className="text-[12.5px] text-foreground/65">
          {named ? t("object.hidden", obj) : t("object.hiddenAny")}
        </p>
      )}
      {textLeads && text}
      {rows.length > 0 && (
        <dl
          className={`${ROWS_CLASS} ${
            leftOut ? "line-through decoration-foreground/40" : ""
          }`}
        >
          {rows.map((row) => (
            <Row key={row.key} row={row} op={view.op} />
          ))}
        </dl>
      )}
      {view.live === "failed" && (
        <p
          data-layer-unread=""
          className="flex flex-wrap items-center gap-2 text-[12.5px] text-foreground/65"
        >
          <span>{named ? t("object.failed", obj) : t("object.failedAny")}</span>
          {onRetry && (
            <Button
              size="sm"
              variant="light"
              className="h-7 min-w-0 px-2 text-[12.5px]"
              onPress={onRetry}
            >
              {t("object.retry")}
            </Button>
          )}
        </p>
      )}
      {!textLeads && text}
      {view.more.length > 0 && !all && (
        <Button
          size="sm"
          variant="light"
          className="self-start px-1 text-[12.5px] text-foreground/70"
          onPress={() => setAll(true)}
        >
          {t("record.showAllFields", {
            n: view.rows.length + view.more.length,
          })}
        </Button>
      )}
      {children}
    </section>
  );
}

/**
 * One item of a capture in its own frame: decided as part of the one request
 * (all or nothing, with Leave out), each its own object (design C8, §6.4).
 * Left out, it reads struck in a muted frame with "Put back".
 */
export function ProposedItem({
  proposalId,
  view,
  itemRefs,
  door,
  frame,
  removable,
  leftOut: stored,
  children,
}: {
  proposalId: string;
  view: ObjectLayerView;
  /**
   * Every op this one card draws (one record's updates are one card, the
   * pod's `refs`): Leave out and Put back write each. Absent: `view.ref`.
   */
  itemRefs?: readonly string[];
  /** The door to the object it changes (an update's record), on its frame. */
  door?: ReactNode;
  frame: FrameState;
  /** The person may leave it out (`leaveOutRefs`). */
  removable: boolean;
  /** It was left out (`data.dispositions`). */
  leftOut: boolean;
  /** The object itself (`ProposedObject`). */
  children: (leftOut: boolean) => ReactNode;
}) {
  const t = proposalPageT();
  // What the person just pressed, until the request is read again.
  const [local, setLocal] = useState<boolean | null>(null);
  const leftOut = local ?? stored;
  return (
    <ProposedFrame
      state={leftOut ? "set-aside" : frame}
      layer={view.corner}
      aside={
        leftOut || removable || door ? (
          <>
            {door}
            {leftOut && (
              <span
                data-item-left-out=""
                className="text-[12px] font-medium text-foreground/70"
              >
                {t("frame.leftOut")}
              </span>
            )}
            {removable && (
              <ItemLeaveOut
                proposalId={proposalId}
                itemRef={view.ref}
                moreRefs={itemRefs?.filter((ref) => ref !== view.ref)}
                leftOut={leftOut}
                onChange={setLocal}
              />
            )}
          </>
        ) : undefined
      }
    >
      {children(leftOut)}
    </ProposedFrame>
  );
}

/**
 * "Leave out" / "Put back": the pod's per-item doors, written at once. Also
 * a board change's shapes (`ProposedBoardRendered`).
 */
export function ItemLeaveOut({
  proposalId,
  itemRef,
  moreRefs,
  leftOut,
  onChange,
}: {
  proposalId: string;
  itemRef: string;
  /** The card's other ops (one record's updates are one card): each too. */
  moreRefs?: readonly string[];
  leftOut: boolean;
  onChange: (leftOut: boolean | null) => void;
}) {
  const t = proposalPageT();
  const utils = trpc.useUtils();
  const reject = trpc.proposals.rejectItem.useMutation();
  const restore = trpc.proposals.restoreItem.useMutation();
  const [failed, setFailed] = useState(false);
  const pending = reject.isPending || restore.isPending;
  const itemRefs = [itemRef, ...(moreRefs ?? [])];
  const press = () => {
    // A second press while the first is answered would send its opposite
    // on a state not yet read again: ignored, the button stays focusable.
    if (pending) return;
    setFailed(false);
    const next = !leftOut;
    onChange(next);
    // Each op of the card through its own per-item door, one after the
    // other; the request is read again once all answered (the item's
    // disposition is the pod's). One refused: the card says so, and what
    // already landed is read back.
    const door = next ? reject : restore;
    const write = (i: number) =>
      door.mutate(
        { proposalId, itemRef: itemRefs[i]! },
        {
          onSuccess: () =>
            i + 1 < itemRefs.length
              ? write(i + 1)
              : void utils.proposals.invalidate(),
          onError: () => {
            onChange(!next);
            setFailed(true);
            if (i > 0) void utils.proposals.invalidate();
          },
        }
      );
    write(0);
  };
  return (
    <>
      {failed && (
        <span role="alert" className="text-[12px] text-status-down">
          {t("item.failed")}
        </span>
      )}
      <Button
        size="sm"
        variant="light"
        radius="md"
        data-verb={leftOut ? "put-back" : "leave-out"}
        data-item-ref={itemRef}
        className="h-7 min-w-0 px-2 text-[12.5px]"
        // Never `isLoading`: it disables the button under the keyboard's
        // focus, and the focus falls to the page (dogfood, 17 Dec 2026). The
        // label already says the new state; busy is said, not drawn.
        aria-busy={pending || undefined}
        onPress={press}
      >
        {leftOut ? t("item.putBack") : t("item.leaveOut")}
      </Button>
    </>
  );
}

/**
 * One kind's records, capped (`record-groups.ts`), then "Show all N <kind>".
 * `render` draws one record (its object, its twins and its choice).
 */
export function RecordGroupList<T extends { kind: string | null }>({
  group,
  render,
}: {
  group: RecordGroup<T>;
  render: (record: T) => ReactNode;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? group.all : group.shown;
  const noun = resolveObjectNounPlural(group.kind ?? "entity");
  return (
    <>
      {shown.map(render)}
      {group.all.length > shown.length && (
        <Button
          size="sm"
          variant="light"
          className="self-start px-1 text-[12.5px] text-foreground/70"
          onPress={() => setAll(true)}
        >
          Show all {group.all.length} {noun.toLowerCase()}
        </Button>
      )}
    </>
  );
}

/** Links shown before "Show all N links". */
export const EDGES_SHOWN = 8;

/**
 * The links a graph proposal makes between its parts (relations, a plan's
 * session links), one line each: "Léa · Works at · Acme". Capped, then
 * "Show all N".
 */
export function PartEdgeList({ edges }: { edges: readonly PartEdge[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? edges : edges.slice(0, EDGES_SHOWN);
  const noun = resolveObjectNounPlural("relation");
  return (
    <section
      aria-label={noun}
      data-part-edges=""
      className="flex flex-col gap-2 rounded-lg bg-foreground/[0.03] px-4 py-3.5 ring-1 ring-inset ring-foreground/10"
    >
      <h2 className="font-heading text-[15px] font-medium text-foreground">
        {noun}
      </h2>
      <ul className="flex flex-col gap-1">
        {shown.map((edge) => (
          <li
            key={edge.ref}
            className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-[13px] text-foreground/85"
          >
            <span className="break-words">{edge.from}</span>
            <span className="text-[12px] text-foreground/70">{edge.verb}</span>
            <span className="break-words">{edge.to}</span>
          </li>
        ))}
      </ul>
      {edges.length > shown.length && (
        <Button
          size="sm"
          variant="light"
          className="self-start px-1 text-[12.5px] text-foreground/70"
          onPress={() => setAll(true)}
        >
          Show all {edges.length} {noun.toLowerCase()}
        </Button>
      )}
    </section>
  );
}
