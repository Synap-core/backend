"use client";

/**
 * "What changes" for a document update, drawn as what the document IS.
 *
 * A Markdown document's edit is drawn on the WHOLE document as the viewer
 * reads it now, each region the request changes marked where it happens and
 * the unchanged stretches folded (wave 7, design fe9803a4 §2.3; the placing
 * rules are in `place-regions.ts`). A region whose text changed since the
 * request was made is marked so and drawn on its own. When the live document
 * cannot be read, only the regions are shown (`fallback`, the existing
 * `DocumentChanges`), with one line saying why: a refusal ("you can't open
 * it") and a failed read ("couldn't be read", Try again) are different facts.
 *
 * When the document is an HTML PAGE, a struck-through source reads as garble
 * (and a Markdown sectioner cuts a page mid-stylesheet), so the reviewer is
 * shown the page, in the page's ONE frame (`HtmlPageBody`, the frame its own
 * page runs in), with a toggle on that frame (founder, 7 Dec 2026: "the link
 * to an update is a link to the view with, inside of it, the update"):
 *
 *   Before   the live page, run as its own page runs it (its data door on)
 *   After    the proposed page (where it opens), run with NO data door
 *   Lines    the source, line by line, from the two WHOLE pages
 *
 * On the page's own `/open` page (`fill`) the frame fills the window as the
 * live page does; on the request page it is the same frame, inline. The page
 * nobody has approved yet never reads the viewer's pod (decision 508800cf):
 * After mounts no bridge, and the frame says so in one line. Each side is
 * its own frame element (`key`), so the proposed page's document is gone
 * before the live page's data door opens on the slot. The rules about which
 * pages are whole, known and live are in `document-update-model.ts`.
 */

import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { Button, Tab, Tabs } from "@heroui/react";
import { AlertTriangle, Check, Maximize2, X } from "lucide-react";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import {
  CELL_FRAME_MAX_BYTES,
  htmlByteLength,
} from "@synap-core/types/cell-bridge";
import { trpc } from "../../../lib/trpc";
import { isUuid } from "../../../lib/format";
import { PreviewNoteContext } from "../../_lib/object/content/html-preview";
import {
  HtmlPageBody,
  useFullSize,
} from "../../_lib/object/content/html-frame";
import { frameT } from "../../_lib/object/content/frame-copy";
import { TextDiff } from "../../_lib/object/content/document-changes";
import {
  changeRunSpans,
  documentChanges,
  type DocumentChange,
} from "../../_lib/object/content/document-changes-model";
import { useReauthOnUnauthorized } from "../../_lib/object/use-reauth";
import { proposalPageT } from "./copy";
import { isApplied } from "@synap-core/types/proposals/readings";
import { liveDocument, placeRegions } from "./place-regions";
import {
  hunkCounts,
  hunkReviewOf,
  planHunkDecisions,
  type DocumentHunk,
  type HunkCounts,
  type HunkDecision,
  type HunkPlan,
} from "./document-hunks-model";
import {
  beforeIsLive,
  htmlPages,
  htmlReadings,
  htmlReplaceCandidate,
  htmlUnchanged,
  type HtmlPages,
  type HtmlReading,
} from "./document-update-model";

export function DocumentUpdateChanges({
  payload,
  envelope,
  documentId,
  workspaceId,
  status,
  actionable,
  regions,
  fallback,
  fill = false,
  pageOnly = false,
  hunks = null,
  onHunks,
}: {
  /** The request's own data (`p.request.data ?? p.data`): the op lives here. */
  payload: unknown;
  /** The stored envelope (`p.data`): approval stamps the applied edit on it. */
  envelope: unknown;
  documentId: string | null | undefined;
  workspaceId: string | null;
  status: string;
  /** Still the reader's call: a region that drifted is said so. */
  actionable: boolean;
  /** The regions the request changes (`documentChanges`). */
  regions: readonly DocumentChange[];
  /** The regions alone, for when the whole document cannot be drawn. */
  fallback: ReactNode;
  /**
   * Drawn on the page's own `/open` page while it waits: an HTML page's frame
   * fills the window there, as the live page does.
   */
  fill?: boolean;
  /**
   * The document's own page while the change waits (D1 v2, founder 7 Dec
   * 2026): an HTML page is drawn as the page the request would make, with
   * its one note and no Before / After / Lines tabs; comparing versions
   * lives in the document's History.
   */
  pageOnly?: boolean;
  /** Each change decided on its own (`useDocumentHunks`), else null. */
  hunks?: DocumentHunkReview | null;
  /**
   * Given when this reader decides the edit change by change here
   * (`useDocumentHunks`): told the changes this read of the document cuts,
   * so the bar decides the same ones.
   */
  onHunks?: (source: DocumentHunkSource | null) => void;
}) {
  const t = proposalPageT();
  const candidate = htmlReplaceCandidate(payload);
  const id = documentId && isUuid(documentId) ? documentId : null;
  // The live document, on the viewer's own floor: the page an HTML
  // replacement is drawn against, the whole text a Markdown edit is placed in.
  const query = trpc.documents.get.useQuery(
    { documentId: id ?? "", format: "raw" },
    { enabled: id !== null, retry: false }
  );
  useReauthOnUnauthorized(query.error);
  const live = liveDocument(query);
  // The changes a reader decides one by one, cut from this same read: only
  // asked for a document edit decided here, so no other request reads it.
  const content =
    onHunks && id !== null && live.kind === "ready" && live.type !== "html"
      ? live.content
      : null;
  const revision = live.kind === "ready" ? live.revision : null;
  const source = useMemo((): DocumentHunkSource | null => {
    const regions = content === null ? null : documentChanges(payload);
    if (content === null || !regions) return null;
    const review = hunkReviewOf({
      payload,
      status,
      live: { content, revision },
      regions,
    });
    return review.kind === "hunks" ? { content, hunks: review.hunks } : null;
  }, [payload, status, content, revision]);
  useEffect(() => {
    if (!onHunks) return;
    onHunks(source);
    return () => onHunks(null);
  }, [onHunks, source]);

  if (!id) return <>{fallback}</>;
  if (live.kind === "loading") {
    return (
      <p
        role="status"
        aria-busy="true"
        className="text-[12.5px] text-foreground/65"
      >
        {candidate ? t("html.loading") : t("doc.loading")}
      </p>
    );
  }
  // A failed read is not "no page" and not "nothing changed": say which it
  // is, and keep the change readable.
  if (live.kind !== "ready") {
    return (
      <div data-live-document={live.kind} className="flex flex-col gap-3">
        <p className="flex flex-wrap items-center gap-2 text-[12.5px] text-foreground/65">
          {live.kind === "hidden"
            ? t("doc.hidden")
            : candidate
              ? t("html.unreadable")
              : t("doc.unreadable")}
          {live.kind === "error" && (
            <Button
              size="sm"
              variant="light"
              className="h-7 px-2 text-[12.5px]"
              onPress={() => void query.refetch()}
            >
              {t("read.retry")}
            </Button>
          )}
        </p>
        {fallback}
      </div>
    );
  }
  if (live.type === "html") {
    // A patch on a page (not a whole replacement) keeps its text reading.
    if (!candidate) return <>{fallback}</>;
    const pages = htmlPages({
      status,
      candidate,
      envelope,
      liveContent: live.content,
    });
    return (
      <HtmlPagesPanel
        pages={pages}
        workspaceId={workspaceId}
        documentId={id}
        beforeLive={beforeIsLive({ status, envelope })}
        fill={fill}
        pageOnly={pageOnly}
      />
    );
  }
  return (
    <InlineDocument
      live={live.content}
      regions={regions}
      applied={isApplied(status)}
      actionable={actionable}
      hunks={actionable ? hunks : null}
    />
  );
}

/**
 * A document edit's changes, each decided on its own, on the document as it
 * is now (`document-hunks-model.ts`): its hunks, the reader's decisions, and
 * what they send. The bar (`DecisionBar` `hunks`) sends them; the inline
 * document draws a decision after each change.
 */
export interface DocumentHunkReview {
  hunks: DocumentHunk[];
  decisions: Readonly<Record<string, HunkDecision>>;
  /** Pressing the decision a change already has takes it back. */
  decide: (hunkId: string, decision: HunkDecision) => void;
  counts: HunkCounts;
  plan: HunkPlan;
}

/** The changes of a document edit as the document reads now. */
export interface DocumentHunkSource {
  /** The live text they were cut from: the plan is made on it. */
  content: string;
  hunks: DocumentHunk[];
}

const sameSource = (
  a: DocumentHunkSource | null,
  b: DocumentHunkSource | null
) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.content === b.content &&
    a.hunks.length === b.hunks.length &&
    a.hunks.every((h, i) => h.id === b.hunks[i]!.id));

/**
 * Whether a document edit is decided change by change here, and the reader's
 * decisions (kept until the request is decided or the page is left). Reads
 * nothing itself: every request body calls this, and no other kind of
 * request reads a document. `DocumentUpdateChanges`, which reads the live
 * document anyway, cuts the changes from its read and hands them back
 * (`onHunks`, given only when enabled). Null when the request is decided
 * whole (`hunkReviewOf`) or the document is not read yet.
 */
export function useDocumentHunks(enabled: boolean): {
  review: DocumentHunkReview | null;
  /** For `DocumentUpdateChanges`' `onHunks`; undefined when not enabled. */
  onHunks: ((source: DocumentHunkSource | null) => void) | undefined;
} {
  const [source, setSource] = useState<DocumentHunkSource | null>(null);
  const [decisions, setDecisions] = useState<Record<string, HunkDecision>>({});
  // A read that cuts the same changes keeps the one already held.
  const onHunks = useCallback(
    (next: DocumentHunkSource | null) =>
      setSource((was) => (sameSource(was, next) ? was : next)),
    []
  );
  if (!enabled) return { review: null, onHunks: undefined };
  if (source === null) return { review: null, onHunks };
  return {
    onHunks,
    review: {
      hunks: source.hunks,
      decisions,
      decide: (hunkId, decision) =>
        setDecisions((d) => {
          const { [hunkId]: was, ...rest } = d;
          return was === decision ? rest : { ...rest, [hunkId]: decision };
        }),
      counts: hunkCounts(source.hunks, decisions),
      plan: planHunkDecisions(source.content, source.hunks, decisions),
    },
  };
}

/**
 * One change's decision, drawn after it: Approve / Reject as toggles, and
 * what it will do in words (never colour alone). Nothing is sent from here:
 * the bar sends the decisions.
 */
function HunkVerbs({
  index,
  total,
  decision,
  onDecide,
}: {
  index: number;
  total: number;
  decision: HunkDecision | undefined;
  onDecide: (decision: HunkDecision) => void;
}) {
  const t = proposalPageT();
  return (
    <div
      role="group"
      aria-label={t("hunk.label", { i: index + 1, n: total })}
      data-hunk={index}
      data-hunk-decision={decision ?? "undecided"}
      className="flex flex-wrap items-center justify-end gap-2 pb-1 pl-3.5"
    >
      {decision && (
        <span
          data-hunk-state=""
          className="text-[12px] font-medium text-foreground/70"
        >
          {decision === "accept" ? t("hunk.willApply") : t("frame.leftOut")}
        </span>
      )}
      <Button
        size="sm"
        radius="md"
        variant={decision === "accept" ? "flat" : "bordered"}
        color={decision === "accept" ? "success" : "default"}
        aria-pressed={decision === "accept"}
        data-verb={`hunk-approve:${index}`}
        startContent={<Check aria-hidden size={14} />}
        onPress={() => onDecide("accept")}
      >
        {resolveActionLabel("approve")}
      </Button>
      <Button
        size="sm"
        radius="md"
        variant={decision === "reject" ? "flat" : "bordered"}
        aria-pressed={decision === "reject"}
        data-verb={`hunk-reject:${index}`}
        startContent={<X aria-hidden size={14} />}
        onPress={() => onDecide("reject")}
      >
        {resolveActionLabel("reject")}
      </Button>
    </div>
  );
}

/**
 * The whole document with the request's changes in it. Applied, the document
 * as it is now with what landed marked; a region that no longer reads as it
 * did after it landed is not redrawn (the document is shown as it is).
 */
export function InlineDocument({
  live,
  regions,
  applied,
  actionable,
  hunks = null,
}: {
  live: string;
  regions: readonly DocumentChange[];
  applied: boolean;
  actionable: boolean;
  /** Each change decided on its own: its decision drawn after it. */
  hunks?: DocumentHunkReview | null;
}) {
  const t = proposalPageT();
  const placed = useMemo(
    () => placeRegions({ live, regions, anchor: applied ? "after" : "before" }),
    [live, regions, applied]
  );
  const drift = actionable && placed.drifted.length > 0;
  // The changes drawn are the changes decided: the same runs, counted once.
  const runs = useMemo(() => changeRunSpans(placed.whole.lines), [placed]);
  const review =
    hunks !== null && !applied && runs.length === hunks.hunks.length
      ? hunks
      : null;
  const aside = review
    ? (k: number) => {
        const hunk = review.hunks[k]!;
        return (
          <HunkVerbs
            index={k}
            total={review.hunks.length}
            decision={review.decisions[hunk.id]}
            onDecide={(d) => review.decide(hunk.id, d)}
          />
        );
      }
    : undefined;
  return (
    <div data-document-inline="" className="flex min-w-0 flex-col gap-4">
      {drift && (
        <p
          data-drift-mark=""
          className="flex items-center gap-1.5 text-[12.5px] font-medium text-warning"
        >
          <AlertTriangle aria-hidden className="h-3.5 w-3.5 shrink-0" />
          {t("frame.drift")}
        </p>
      )}
      <TextDiff change={placed.whole} aside={aside} />
      {!applied &&
        placed.drifted.map((region) => (
          <div
            key={region.key}
            data-region-drift={region.key}
            className="flex min-w-0 flex-col gap-2"
          >
            {actionable && (
              <p className="flex items-center gap-1.5 text-[12.5px] text-warning">
                <AlertTriangle aria-hidden className="h-3.5 w-3.5 shrink-0" />
                {t("doc.driftedRegion")}
              </p>
            )}
            <TextDiff change={region} title={region.title} />
          </div>
        ))}
      {!applied &&
        placed.apart.map((region) => (
          <TextDiff key={region.key} change={region} title={region.title} />
        ))}
    </div>
  );
}

/**
 * The page in its one frame, Before / After a toggle on it. `defaultReading`
 * is where it opens (After, the change): a link or a test can open it on
 * another side.
 */
export function HtmlPagesPanel({
  pages,
  workspaceId,
  documentId = null,
  beforeLive = false,
  fill = false,
  pageOnly = false,
  defaultReading = "after",
}: {
  pages: HtmlPages;
  workspaceId: string | null;
  /** The page's document: Before reads through its door when it is live. */
  documentId?: string | null;
  /** Before is the live page (`beforeIsLive`), not a copy kept at approval. */
  beforeLive?: boolean;
  /** The frame fills the window (the page's own `/open` page). */
  fill?: boolean;
  /**
   * Only the page the reading opens on, with no tabs (its one note stays).
   */
  pageOnly?: boolean;
  defaultReading?: HtmlReading;
}) {
  const t = proposalPageT();
  const hostNote = useContext(PreviewNoteContext);
  // Page only: the one reading it opens on, never a second through tabs.
  const readings = pageOnly ? [defaultReading] : htmlReadings(pages);
  const [picked, setPicked] = useState<HtmlReading>(defaultReading);
  const reading = readings.includes(picked) ? picked : "after";
  const fullSize = useFullSize();
  const before = pages.before;
  const showsBefore = reading === "before" && before !== null;
  const html = showsBefore ? before : pages.after;
  // Only the live page reads, as on its own page; the proposed page, or a
  // page kept from before an approval, runs with no data door.
  const live = showsBefore && beforeLive && documentId !== null;
  const bytes = useMemo(() => htmlByteLength(html), [html]);
  const tooLarge = bytes > CELL_FRAME_MAX_BYTES;
  // Lines: the old page's source beside the new one, no frame.
  const linesBefore = reading === "lines" ? before : null;
  const framed = linesBefore === null;
  const door =
    live && documentId ? { kind: "document" as const, id: documentId } : null;

  const label: Record<HtmlReading, string> = {
    before: t("html.before"),
    after: t("html.after"),
    lines: t("html.reading.lines"),
  };

  return (
    <div
      className="flex min-w-0 flex-col gap-2"
      data-html-update=""
      data-html-side={showsBefore ? "before" : framed ? "after" : "lines"}
    >
      <div className="flex flex-wrap items-center gap-2">
        {readings.length > 1 && (
          <Tabs
            size="sm"
            aria-label={t("html.reading.label")}
            selectedKey={reading}
            onSelectionChange={(key) => setPicked(key as HtmlReading)}
            classNames={{
              tabList: "w-fit bg-foreground/[0.04] rounded-lg",
              tab: "text-[12px]",
            }}
          >
            {readings.map((r) => (
              <Tab key={r} title={label[r]} />
            ))}
          </Tabs>
        )}
        {framed && (
          <p data-frame-note="" className="text-[12px] text-foreground/60">
            {live ? t("html.beforeNow") : (hostNote ?? t("html.afterNote"))}
          </p>
        )}
        {framed && !fill && !tooLarge && (
          <Button
            size="sm"
            variant="light"
            radius="md"
            className="ml-auto"
            startContent={<Maximize2 aria-hidden size={14} />}
            onPress={fullSize.enter}
          >
            {frameT()("fullSize")}
          </Button>
        )}
      </div>
      {before === null && !pageOnly && (
        <p className="text-[12.5px] text-foreground/65">{t("html.noBefore")}</p>
      )}
      {htmlUnchanged(pages) && (
        <p className="text-[12.5px] text-foreground/65">
          {t("html.unchanged")}
        </p>
      )}
      {linesBefore === null ? (
        <HtmlPageBody
          // A side is its own frame element: the proposed page's document is
          // torn down before the live page's data door opens on the slot.
          key={showsBefore ? "before" : "after"}
          view="page"
          html={html}
          bytes={bytes}
          tooLarge={tooLarge}
          workspaceId={workspaceId}
          title={showsBefore ? t("html.before") : t("html.after")}
          onShowSource={
            readings.includes("lines") ? () => setPicked("lines") : undefined
          }
          fill={fill}
          fullSize={fill ? undefined : fullSize}
          bridge={live}
          anchor={door}
          surface={door}
        />
      ) : (
        <TextDiff
          change={{ before: linesBefore, after: pages.after, lines: [] }}
          code
        />
      )}
    </div>
  );
}
