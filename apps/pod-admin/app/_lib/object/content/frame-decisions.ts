"use client";

/**
 * The decisions door of a running frame that draws a document EDIT as
 * suggestions (frame contract 54, plan 8516bc85 slice 2): the page that mounts
 * such a frame provides a `FrameDecisionsDoor` around it; the frame's link
 * door (`useFrameLinkDoor`) hands it the frame's messages first. The same
 * shape as the selection door beside a map (`frame-selection.ts`), and no new
 * message: the frame tells the host what the person staged with
 * `synap:context-update` (`parseProposedDecisions`). The frame writes nothing;
 * deciding is the host's bar.
 *
 * Pure of React and of `window` but for the context: tests drive
 * `handleFrameDecisions` with fakes.
 */

import { createContext, useContext } from "react";
import {
  parseProposedDecisions,
  type ProposedDecisions,
} from "@synap-core/types/cell-bridge";

export interface FrameDecisionsDoor {
  /** The frame's FULL staged map and its unplaced hunks (replace, never merge). */
  report: (decisions: ProposedDecisions) => void;
}

const FrameDecisionsContext = createContext<FrameDecisionsDoor | null>(null);

export const FrameDecisionsProvider = FrameDecisionsContext.Provider;

/** The page's decisions door, or null outside a document edit's frame. */
export function useFrameDecisions(): FrameDecisionsDoor | null {
  return useContext(FrameDecisionsContext);
}

/**
 * One window message → whether it carried decisions (true: the caller does
 * nothing else with it). Only a message whose source is the frame's own
 * window counts; a malformed post is ignored whole (`parseProposedDecisions`).
 */
export function handleFrameDecisions(
  event: { source: unknown; data: unknown },
  frameWindow: unknown,
  door: FrameDecisionsDoor
): boolean {
  if (!frameWindow || event.source !== frameWindow) return false;
  const data = event.data as Record<string, unknown> | null;
  if (!data || typeof data !== "object") return false;
  if (data.type !== "synap:context-update") return false;
  const decisions = parseProposedDecisions(data.meta);
  if (decisions === undefined) return false;
  door.report(decisions);
  return true;
}
