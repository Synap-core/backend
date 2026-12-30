/**
 * The board layout check as the doors answer it (`layout`): placing, reading
 * and inspecting a board all call this. It is advice next to the real answer,
 * so it never throws: a check that failed is `unavailable`, never "no fault".
 */

import { createLogger } from "@synap-core/core";
import {
  checkBoardLayout,
  planBoardApply,
  type BoardApplyOps,
  type BoardLayoutOptions,
  type BoardLayoutReport,
} from "@synap-core/types/whiteboard";
import { buildBoardScene, type BoardScene } from "./board-scene.js";

const logger = createLogger({ module: "board-layout" });

function safely(check: () => BoardLayoutReport): BoardLayoutReport {
  try {
    return check();
  } catch (err) {
    logger.warn({ err }, "board layout check failed");
    return {
      status: "unavailable",
      reason: "The layout check failed, so the layout is not known to be good.",
    };
  }
}

/** The faults of a WHOLE scene (never a page of it), or of one section. */
export function layoutOfScene(
  scene: BoardScene,
  sectionId?: string
): BoardLayoutReport {
  return safely(() =>
    checkBoardLayout(
      scene,
      sectionId ? { about: { scope: "section", shapeIds: [sectionId] } } : {}
    )
  );
}

/**
 * The faults around `shapeIds` once `ops` are written on `before`: the same
 * plan the realtime server runs, so the board is not read a second time. No
 * shape named (a removal alone): the whole board.
 */
export function layoutAfterWrite(
  before: Record<string, unknown>,
  ops: BoardApplyOps,
  shapeIds: readonly string[]
): BoardLayoutReport {
  return safely(() => {
    const plan = planBoardApply(before, ops);
    const after: Record<string, unknown> = { ...before };
    for (const id of plan.delete) delete after[id];
    for (const record of plan.put) after[record.id] = record;
    const about: BoardLayoutOptions =
      shapeIds.length > 0 ? { about: { scope: "placed", shapeIds } } : {};
    return checkBoardLayout(buildBoardScene(after), about);
  });
}

/** Nothing was written yet, so there is no new layout to check. */
export const LAYOUT_NOT_WRITTEN: BoardLayoutReport = {
  status: "unavailable",
  reason:
    "Nothing was written yet: the change waits for approval, so its layout was not checked.",
};
