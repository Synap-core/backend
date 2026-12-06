"use client";

/**
 * A tile's preview in a Display gallery: the cell drawn small, as its own
 * page draws it (`CellRun`, the same as `/open/cell/<key>`), or the item's
 * identity mark when there is nothing pod admin can draw (a built-in cell is
 * host code the app draws; Synap's default look has no cell).
 *
 * The preview is a picture, never a control: the box is `inert` and hidden
 * from assistive tech (the tile's name is the door), so nothing in it can be
 * pressed or focused. Its row is read only once the tile comes near the
 * screen, one read per tile shown (no read returns several cell sources at
 * once yet), and the frame itself starts only near the screen too.
 */
import type { LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { trpc } from "../../../../../lib/trpc";
import { CellRun } from "../../../../open/_views/cell-view";
import { moduleCellSource } from "../../../../_lib/object/content/markdown-model";

/** True once the element has come within a screen of the viewport. */
function useSeen(ref: RefObject<HTMLElement | null>): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen) return;
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setSeen(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setSeen(true);
      },
      { rootMargin: "100% 0px" }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [ref, seen]);
  return seen;
}

/** The item's mark and one word, where no cell can be drawn. */
export function IdentityMark({
  Icon,
  label,
}: {
  Icon: LucideIcon;
  label: string;
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1.5 text-foreground/55">
      <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-foreground/[0.06]">
        <Icon size={18} aria-hidden />
      </span>
      <span className="text-[11px]">{label}</span>
    </div>
  );
}

/** The preview box of a tile: a cell drawn small, or the identity mark. */
export function CellThumb({
  cellKey,
  Icon,
  label,
  title,
}: {
  /** The cell to draw; null = nothing to draw (the mark is shown). */
  cellKey: string | null;
  Icon: LucideIcon;
  /** The mark's word ("Synap default", "Built-in"). */
  label: string;
  title: string;
}) {
  const box = useRef<HTMLDivElement | null>(null);
  const seen = useSeen(box);
  const query = trpc.widgetDefinitions.get.useQuery(
    { typeKey: cellKey ?? "" },
    { enabled: seen && cellKey !== null, retry: false, staleTime: 60_000 }
  );
  const mark = <IdentityMark Icon={Icon} label={label} />;
  // Only a module cell is drawn small: an HTML page cell is a whole page.
  const draws = cellKey !== null && moduleCellSource(query.data) !== null;
  return (
    <div
      ref={box}
      aria-hidden
      inert
      className="relative h-32 overflow-hidden rounded-xl bg-foreground/[0.03] ring-1 ring-inset ring-foreground/[0.06]"
    >
      {draws && cellKey ? (
        <div className="pointer-events-none absolute left-0 top-0 w-[200%] origin-top-left scale-50 p-4">
          <CellRun typeKey={cellKey} data={query.data} title={title} />
        </div>
      ) : (
        mark
      )}
    </div>
  );
}
