/**
 * What a host tells a PAGE cell (frame contract 37; founder, 16 Dec 2026, the
 * channel wave, plan b70cb81c): a cell that declares `presentation: page`
 * (`cell-presentation.ts`) IS the page of the object it is placed for, so
 * the host draws no object page around it. The host keeps only its WINDOW
 * controls (Close and Full screen in the side panel; the mark, Side panel
 * and Share in full screen; Back on a phone), overlaid on the cell's header
 * row, and tells the frame two things in `synap:init`:
 *
 *   placement  where the host placed it: `side` (the beside panel) or `page`
 *              (the whole window). Only for the cell's defaults (an About
 *              panel floats in the side panel, may dock in full screen); its
 *              layout follows its own width.
 *   hostInset  how many CSS pixels the host's overlaid controls take at the
 *              start and the end of the cell's top row, so the cell pads its
 *              header by them and the person sees ONE header.
 *
 * Both are optional: an older cell ignores them, and a host sends them only
 * to a `page` cell (`pageCellInitFields`). Pure: no imports but the
 * presentation's own file.
 */

import type { CellPresentation } from "./cell-presentation.js";

/** Where a host placed a page cell. */
export const CELL_FRAME_PLACEMENTS = ["side", "page"] as const;
export type CellFramePlacement = (typeof CELL_FRAME_PLACEMENTS)[number];

/** The room the host's overlaid window controls take on the cell's top row, in CSS px. */
export interface CellFrameHostInset {
  start: number;
  end: number;
}

/** The widest inset a host may claim on one side: never most of a phone's row. */
export const CELL_FRAME_HOST_INSET_MAX_PX = 320;

/** The init fields only a page cell is told (the contract's shape). */
export const CELL_FRAME_PAGE_INIT_FIELDS = ["placement", "hostInset"] as const;

/** A placement, checked: null when it is not one. */
export function parseCellFramePlacement(
  value: unknown
): CellFramePlacement | null {
  return (CELL_FRAME_PLACEMENTS as readonly unknown[]).includes(value)
    ? (value as CellFramePlacement)
    : null;
}

function insetSide(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    return null;
  return Math.min(CELL_FRAME_HOST_INSET_MAX_PX, Math.round(value));
}

/**
 * An inset, checked: both sides finite numbers of 0 or more, rounded to
 * whole pixels and held under `CELL_FRAME_HOST_INSET_MAX_PX`; null when
 * either side is not one (the frame then pads nothing extra, never a guess).
 * Both the host (before it sends) and the frame (when it reads) use it.
 */
export function parseCellFrameHostInset(
  value: unknown
): CellFrameHostInset | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { start, end } = value as Record<string, unknown>;
  const s = insetSide(start);
  const e = insetSide(end);
  return s === null || e === null ? null : { start: s, end: e };
}

/**
 * The page fields of a cell's init, as a host builds them: only for a cell
 * that declared `page` (any other cell gets none: it is drawn inside the
 * host's own page), and only the fields that are valid. Spread into the
 * host's `init()` (`CellFrameHostOptions.init`).
 */
export function pageCellInitFields(
  presentation: CellPresentation,
  input: { placement?: unknown; hostInset?: unknown }
): { placement?: CellFramePlacement; hostInset?: CellFrameHostInset } {
  if (presentation !== "page") return {};
  const placement = parseCellFramePlacement(input.placement);
  const hostInset = parseCellFrameHostInset(input.hostInset);
  return {
    ...(placement ? { placement } : {}),
    ...(hostInset ? { hostInset } : {}),
  };
}
