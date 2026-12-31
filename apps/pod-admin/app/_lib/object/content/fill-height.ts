"use client";

/**
 * A frame that FILLS: it takes the height left under it in the window. Both
 * frames use it: a module cell drawn as a page's body (`module-frame`) and a
 * stored HTML page read full size on its own page (`html-frame`). Moved here
 * from `module-frame` so the two share it instead of each measuring.
 */

import {
  createContext,
  useContext,
  useEffect,
  useState,
  type RefObject,
} from "react";

/** A filling frame never draws shorter than this. */
export const FILL_MIN_HEIGHT = 420;
/** Under a filling frame: the card's and the page's own bottom padding. */
const FILL_BOTTOM_GAP = 96;

/**
 * The space a filling frame leaves under it in the window. The receiver card
 * needs `FILL_BOTTOM_GAP`; a frame with no card around it (the `/open`
 * reader, whose body owns the scroll) provides its own bottom padding, so the
 * view ends at the window's foot instead of a band of empty page above it.
 */
export const FillBottomGapContext = createContext(FILL_BOTTOM_GAP);

/**
 * The shortest a filling frame draws. A page whose region is smaller than
 * `FILL_MIN_HEIGHT` by design (the map above a phone's bottom sheet,
 * decision 573c6a88) lowers it, so the frame fits its region instead of
 * running under what sits below it.
 */
export const FillMinHeightContext = createContext(FILL_MIN_HEIGHT);

/**
 * The frame sits in a BOUNDED region: a flex column whose height the layout
 * already decides (the beside panel's page, the full-page room, an older
 * bundle's room box). A filling frame there stretches with CSS and measures
 * nothing: a height measured from the window went stale when the frame moved
 * (the room's composer floating mid-panel). Every box between the region and
 * the frame is `flex min-h-0 flex-1 flex-col`. False (a page that scrolls):
 * the height is measured.
 */
export const FillRegionContext = createContext(false);

/**
 * The filling frame may GROW past the window: a Home (`ScopeHome`) starts at
 * the height left under it and takes the height its cell reports
 * (`synap:resize`) when that is taller, so the page scrolls and nothing hides
 * in a scroll inside the frame. False (every other filling frame, a board or
 * a map): the frame stays at the window's height and scrolls inside.
 */
export const FillGrowsContext = createContext(false);

/**
 * The height a filling frame draws at: the window's, or, when it may grow, the
 * cell's own if that is taller. A cell that reports nothing keeps the
 * window's. Pure.
 */
export function filledHeightOf(input: {
  /** `useFillHeight`: undefined in a bounded region, where the frame stretches. */
  fill: number | undefined;
  /** What the cell said (`synap:resize`); undefined until it does. */
  reported: number | undefined;
  grows: boolean;
}): number | undefined {
  const { fill, reported, grows } = input;
  if (!grows || fill === undefined || reported === undefined) return fill;
  return Math.max(fill, reported);
}

/**
 * The height a filling frame takes: the window under where its top SITS,
 * however far its page is scrolled (`scrolled`: the scroll of every box
 * around it, the reader's body or the window), never shorter than
 * `FILL_MIN_HEIGHT`. Pure.
 */
export function fillHeightOf(input: {
  /** The box's top as drawn now (`getBoundingClientRect().top`). */
  top: number;
  /** How far the boxes around it are scrolled, summed. */
  scrolled: number;
  /** The window's height. */
  viewport: number;
  /** The space left under the frame (`FillBottomGapContext`). */
  gap: number;
  /** The shortest it draws (`FillMinHeightContext`); default `FILL_MIN_HEIGHT`. */
  min?: number;
}): number {
  return Math.max(
    input.min ?? FILL_MIN_HEIGHT,
    input.viewport - (input.top + input.scrolled) - input.gap
  );
}

/** The slice of an element the measure reads (a DOM element is one). */
export interface FillNode {
  parentElement: FillNode | null;
  scrollTop: number;
}

/**
 * The box and every box around it, nearest first. Any of them changing size
 * means what sits above the frame grew or shrank (a request above it that
 * read again and folded, a section that opened): the frame is measured again
 * then, so it never keeps a height measured under content that is gone
 * (an approved page was cut short at its minimum).
 */
export function fillAncestors<T extends FillNode>(el: T): T[] {
  const out: T[] = [];
  for (let n: FillNode | null = el; n; n = n.parentElement) out.push(n as T);
  return out;
}

/** How far the boxes around `el` are scrolled, summed (the window's own included). */
export function scrolledAround(el: FillNode): number {
  let sum = 0;
  for (let n = el.parentElement; n; n = n.parentElement) sum += n.scrollTop;
  return sum;
}

/**
 * A filling frame takes the height left under it in the window. Measured on
 * mount, on a window resize, and whenever the box or a box around it changes
 * size: shown again (a page whose Read body was hidden under Source: a hidden
 * box has no layout, so it is never measured, and a resize while it was
 * hidden is caught up the moment it shows), or moved by what sits above it.
 * In a bounded region (`FillRegionContext`) it measures nothing and gives no
 * height: the frame stretches.
 */
export function useFillHeight(
  ref: RefObject<HTMLElement | null>,
  fill: boolean
): number | undefined {
  const [height, setHeight] = useState<number | undefined>(undefined);
  const gap = useContext(FillBottomGapContext);
  const min = useContext(FillMinHeightContext);
  const measured = !useContext(FillRegionContext) && fill;
  useEffect(() => {
    if (!measured) return;
    const measure = () => {
      const el = ref.current;
      if (!el || el.getClientRects().length === 0) return;
      setHeight(
        fillHeightOf({
          top: el.getBoundingClientRect().top,
          scrolled: scrolledAround(el),
          viewport: window.innerHeight,
          gap,
          min,
        })
      );
    };
    measure();
    window.addEventListener("resize", measure);
    const Observer = globalThis.ResizeObserver;
    const observer =
      Observer && ref.current ? new Observer(() => measure()) : null;
    if (observer && ref.current)
      for (const el of fillAncestors(ref.current)) observer.observe(el);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [measured, ref, gap, min]);
  return measured ? (height ?? min) : undefined;
}

/**
 * The page's height: the window under where it starts (a banner above it,
 * the "View as" banner, shortens it), followed as the window resizes. A
 * full-height page (Data, Engine, the Entities graph) sizes its root with it.
 */
export function useRemainingHeight(ref: {
  current: HTMLElement | null;
}): number | undefined {
  const [h, setH] = useState<number | undefined>(undefined);
  useEffect(() => {
    const measure = () => {
      const el = ref.current;
      if (!el) return;
      setH(
        fillHeightOf({
          top: el.getBoundingClientRect().top,
          scrolled: scrolledAround(el),
          viewport: window.innerHeight,
          gap: 0,
          min: 0,
        })
      );
    };
    measure();
    window.addEventListener("resize", measure);
    const Observer = globalThis.ResizeObserver;
    const parent = ref.current?.parentElement ?? null;
    const observer = Observer && parent ? new Observer(measure) : null;
    if (observer && parent) observer.observe(parent);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [ref]);
  return h;
}
