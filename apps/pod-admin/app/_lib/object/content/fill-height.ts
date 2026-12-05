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
 * A filling frame takes the height left under it in the window. Measured on
 * mount, on a window resize, and when the box itself is shown again (a page
 * whose Read body was hidden under Source): a hidden box has no layout, so
 * it is never measured, and a resize while it was hidden is caught up the
 * moment it shows.
 */
export function useFillHeight(
  ref: RefObject<HTMLElement | null>,
  fill: boolean
): number | undefined {
  const [height, setHeight] = useState<number | undefined>(undefined);
  const gap = useContext(FillBottomGapContext);
  useEffect(() => {
    if (!fill) return;
    const measure = () => {
      const el = ref.current;
      if (!el || el.getClientRects().length === 0) return;
      const top = el.getBoundingClientRect().top + window.scrollY;
      setHeight(Math.max(FILL_MIN_HEIGHT, window.innerHeight - top - gap));
    };
    measure();
    window.addEventListener("resize", measure);
    // Shown again (display none → laid out): its size changes from nothing.
    const Observer = globalThis.ResizeObserver;
    const observer =
      Observer && ref.current ? new Observer(() => measure()) : null;
    if (observer && ref.current) observer.observe(ref.current);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [fill, ref, gap]);
  return fill ? (height ?? FILL_MIN_HEIGHT) : undefined;
}
