"use client";

/**
 * Whether the cell a page is about to place IS the object's page (frame
 * contract 37, `presentation: page`): read from the cell's own declaration,
 * through the one shared door (`cellPresentation`), on the same read the
 * frame runs from (`useCellDefinition`, cached: the cell's frame reads it
 * again for free). A view asks it BEFORE choosing its frame's member: a page
 * cell is placed by `ObjectFrame.page`, any other inside `ObjectFrame.object`.
 *
 *   loading  the cell's definition is being read
 *   failed   it could not be read: the view keeps its object page, where the
 *            cell's own failure is said with Try again (`CellByKey`)
 *   ready    its declared presentation (`content` when it declares none)
 */

import type { ReactNode } from "react";
import {
  cellPresentation,
  type CellPresentation,
} from "@synap-core/types/cell-bridge";
import { useCellDefinition } from "./local-pack/local-pack-provider";
import type { ObjectRendererState } from "./use-object-renderer";
import type { DrawnRenderer } from "./renderer-switch-model";

/**
 * The cell that draws an object's page, as `RenderedObject` would draw it
 * (`useDrawnRenderer`): the resolution's cell or the person's pick, none
 * while the reads load or failed, none when the person picked the basic look
 * or the object opens on an attached surface. Pure.
 */
export function drawnCellKeyOf(
  state: ObjectRendererState,
  drawn: DrawnRenderer
): string | null {
  if (state.state !== "resolved") return null;
  if (drawn.applied?.kind === "basic") return null;
  return drawn.cellKey;
}

export type CellPresentationRead =
  | { state: "loading" }
  | { state: "failed" }
  | { state: "ready"; presentation: CellPresentation };

/** The cell definition read → its presentation. Pure. */
export function cellPresentationRead(read: {
  data: unknown;
  error: unknown;
  isLoading: boolean;
}): CellPresentationRead {
  if (read.error) return { state: "failed" };
  if (read.isLoading) return { state: "loading" };
  return { state: "ready", presentation: cellPresentation(read.data) };
}

/** Whether a read says the cell is its object's page. */
export function isPageCell(read: CellPresentationRead): boolean {
  return read.state === "ready" && read.presentation === "page";
}

/** The presentation of `cellKey`'s cell, handed to `children`. */
export function WithCellPresentation({
  cellKey,
  children,
}: {
  cellKey: string;
  children: (read: CellPresentationRead) => ReactNode;
}) {
  const query = useCellDefinition(cellKey);
  return <>{children(cellPresentationRead(query))}</>;
}
