"use client";

/**
 * A tile's preview in a Display gallery: the cell drawn small, as its own
 * page draws it (`CellRun`, the same as `/open/cell/<key>`), or the item's
 * identity mark when there is nothing pod admin can draw here.
 *
 * Each drawn preview is a module frame (about 3 MB of renderer bundle), so
 * a gallery runs only a few at once (code review U1, 7 Dec 2026):
 *   - a tile's frame mounts only while the tile is ON screen and UNMOUNTS
 *     when it leaves (`observeNearness`, the module frame's own helper);
 *   - a gallery (`ThumbFrames`) runs at most `MAX_FRAMED_TILES` frames, the
 *     first tiles on screen in the gallery's order; the others show their
 *     mark until a frame frees.
 * Its row is read once the tile has been on screen, one read per tile (no
 * read returns several cell sources at once yet).
 *
 * Every state is its own (code review U3): reading (a pulse), a failed read
 * ("Couldn't read this cell"), the cell drawn small, and, when there is
 * nothing to draw (a cell made for a subject it is not given here,
 * `cellSubjectOf`; a cell with no small preview, an HTML page or an app's
 * cell; no cell at all, a built-in or Synap's default look), NO tile: the
 * card is the compact one and its header carries the type's mark (founder,
 * 20 and 21 Dec 2026: never a big empty placeholder). A failed read is never
 * folded into that.
 *
 * The preview is a picture, never a control: the box is `inert` and hidden
 * from assistive tech (the tile's name is the door), so nothing in it can be
 * pressed; Try again lives on the item's page and in the list's own failure
 * line.
 */
import type { LucideIcon } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../../lib/trpc";
import { CellRun } from "../../../../open/_views/cell-view";
import { moduleCellSource } from "../../../../_lib/object/content/markdown-model";
import { observeNearness } from "../../../../_lib/object/content/module-frame";
import { CATALOGS } from "../copy";
import { GALLERY_TILE } from "../../../components/gallery-card";
import { cellSubjectOf } from "./cell-subject";
import { IdentityMark } from "./preview-state";

/** The most module frames one gallery runs at once. */
export const MAX_FRAMED_TILES = 6;

/** A tile counts as on screen from its first pixel in the viewport. */
const THUMB_NEAR_MARGIN = "0px";

const NO_OBSERVER = () =>
  typeof globalThis.IntersectionObserver === "undefined";

/**
 * Which tiles may run their frame, PURE: the first `max` tiles on screen, in
 * the gallery's order.
 */
export function framedTiles(
  order: readonly string[],
  near: ReadonlySet<string>,
  max: number = MAX_FRAMED_TILES
): Set<string> {
  const out = new Set<string>();
  for (const id of order) {
    if (out.size >= max) break;
    if (near.has(id)) out.add(id);
  }
  return out;
}

interface FrameBudget {
  framed: ReadonlySet<string>;
  report: (id: string, near: boolean) => void;
}

const ThumbFramesContext = createContext<FrameBudget | null>(null);

/**
 * A gallery's frame budget: its tiles report when they come on and off
 * screen, and only the first `MAX_FRAMED_TILES` on screen run their frame.
 * `order` is the gallery's tile ids, in the order they are drawn.
 */
export function ThumbFrames({
  order,
  children,
}: {
  order: readonly string[];
  children: ReactNode;
}) {
  // Without an observer every tile is on screen (and so capped) at once.
  const [near, setNear] = useState<ReadonlySet<string>>(() =>
    NO_OBSERVER() ? new Set(order) : new Set()
  );
  const report = useCallback((id: string, isNear: boolean) => {
    setNear((prev) => {
      if (prev.has(id) === isNear) return prev;
      const next = new Set(prev);
      if (isNear) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const framed = useMemo(() => framedTiles(order, near), [order, near]);
  const budget = useMemo(() => ({ framed, report }), [framed, report]);
  return (
    <ThumbFramesContext.Provider value={budget}>
      {children}
    </ThumbFramesContext.Provider>
  );
}

// The item's mark lives with the preview states (`preview-state`), which a
// running frame's own end state also draws (`module-frame`): kept here as a
// re-export so its readers do not move.
export { IdentityMark };

/** The preview box of a tile: a cell drawn small, or the identity mark. */
export function CellThumb({
  id,
  cellKey,
  Icon,
  color,
  title,
}: {
  /** The tile's id in its gallery's `ThumbFrames` order. */
  id: string;
  /** The cell to draw; null = nothing to draw (the mark and `label`). */
  cellKey: string | null;
  Icon: LucideIcon;
  /** The item's type colour, on its mark. */
  color?: string;
  title: string;
}) {
  const t = useT(CATALOGS);
  const box = useRef<HTMLDivElement | null>(null);
  const budget = useContext(ThumbFramesContext);
  const report = budget?.report;
  const [near, setNear] = useState(NO_OBSERVER);
  const [seen, setSeen] = useState(NO_OBSERVER);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const stop = observeNearness(
      el,
      (isNear) => {
        setNear(isNear);
        if (isNear) setSeen(true);
        report?.(id, isNear);
      },
      undefined,
      THUMB_NEAR_MARGIN
    );
    return () => {
      stop?.();
      // A tile that goes (a new page, a filter) frees its frame.
      report?.(id, false);
    };
  }, [id, report]);
  const query = trpc.widgetDefinitions.get.useQuery(
    { typeKey: cellKey ?? "" },
    { enabled: seen && cellKey !== null, retry: false, staleTime: 60_000 }
  );
  // Only a module cell is drawn small: an HTML page cell is a whole page.
  const isModule = cellKey !== null && moduleCellSource(query.data) !== null;
  // A cell made for a subject has none here: nothing to show, not drawn.
  const needsSubject =
    isModule &&
    cellSubjectOf((query.data as { contentKind?: unknown }).contentKind) !==
      null;
  const draws = isModule && !needsSubject;
  // Outside a gallery's budget a tile never runs a frame.
  const framed = near && !!budget?.framed.has(id);
  // Nothing to draw: NO tile. The card is the compact one and its header
  // carries the type's mark (never a big empty placeholder).
  const compact =
    cellKey === null ||
    (!query.isError && (needsSubject || (query.data !== undefined && !draws)));
  let body: ReactNode;
  if (query.isError) {
    body = (
      <IdentityMark Icon={Icon} color={color} label={t("preview.failed")} />
    );
  } else if (seen && query.isLoading) {
    body = (
      <div className="absolute inset-0 rounded-xl bg-foreground/[0.05] shimmer-pulse" />
    );
  } else if (cellKey !== null && draws && framed) {
    body = (
      <div className="pointer-events-none absolute left-0 top-0 w-[200%] origin-top-left scale-50 p-4">
        <CellRun typeKey={cellKey} data={query.data} title={title} />
      </div>
    );
  } else {
    // Not read yet, or waiting for a frame: the mark alone.
    body = <IdentityMark Icon={Icon} color={color} />;
  }
  if (compact) return null;
  return (
    <div
      ref={box}
      aria-hidden
      inert
      data-gallery-tile="thumb"
      className={`relative ${GALLERY_TILE} w-full overflow-hidden rounded-xl bg-foreground/[0.03] ring-1 ring-inset ring-foreground/[0.06]`}
    >
      {/* Every state fills the tile by its own box (absolute), never by a
          percentage of an aspect-ratio box, which collapsed to a blank grey
          tile. */}
      <div className="absolute inset-0">{body}</div>
    </div>
  );
}
