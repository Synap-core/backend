"use client";

/**
 * The selection door of a running frame (decision 573c6a88): a page that
 * shows a map's selected node beside the map (pod admin's Data and Engine)
 * provides a `FrameSelectionDoor` around the map; the frame's link door
 * (`useFrameLinkDoor`) hands it the frame's messages first.
 *
 * Two existing messages select, no new one:
 *   - `synap:context-update` whose meta names a `mapSelection`
 *     (`parseMapSelection`, `@synap-core/types/cell-bridge`): the node, or
 *     null when the person cleared it;
 *   - `synap:surface:open` of a playbook: the engine map asks to open a
 *     process on a click; beside a map, that click selects it (its page is
 *     one door away in the panel).
 * Anything else (another frame's message, an entity's open, a link) is not
 * the door's: the link door does what it always did.
 *
 * An OBJECT page that shows one of its own steps beside its flow (a process,
 * an automation: `opens: "pass"`) keeps every open an open: a step that runs
 * another process opens that process, as before the page had a panel. The
 * open drops the selected step first, so the page never holds its panel and
 * an object opened beside it at once (one side per screen).
 *
 * Pure of React and of `window` but for the context: tests drive
 * `handleFrameSelection` with fakes.
 */

import { createContext, useContext } from "react";
import {
  parseFrameOpen,
  parseMapSelection,
  type MapSelection,
} from "@synap-core/types/cell-bridge";

export interface FrameSelectionDoor {
  /** The person selected `selection` on the map, or cleared it (null). */
  select: (selection: MapSelection | null) => void;
  /**
   * What an object's open from the frame does. Absent: a map page, where a
   * process's open selects it. `"pass"`: an object page with a step panel,
   * where an open stays the link door's and only clears the selection.
   */
  opens?: "pass";
}

const FrameSelectionContext = createContext<FrameSelectionDoor | null>(null);

export const FrameSelectionProvider = FrameSelectionContext.Provider;

/** The page's selection door, or null outside a map page. */
export function useFrameSelection(): FrameSelectionDoor | null {
  return useContext(FrameSelectionContext);
}

/**
 * One window message → whether it selected (true: the caller does nothing
 * else with it). Only a message whose source is the frame's own window
 * counts, as for the link door.
 */
export function handleFrameSelection(
  event: { source: unknown; data: unknown },
  frameWindow: unknown,
  door: FrameSelectionDoor
): boolean {
  if (!frameWindow || event.source !== frameWindow) return false;
  const data = event.data as Record<string, unknown> | null;
  if (!data || typeof data !== "object") return false;
  if (data.type === "synap:context-update") {
    const selection = parseMapSelection(data.meta);
    if (selection === undefined) return false;
    door.select(selection);
    return true;
  }
  const open = parseFrameOpen(data);
  if (open && door.opens === "pass") {
    door.select(null);
    return false;
  }
  if (open && open.surface.objectKind === "playbook") {
    door.select({ type: "playbook", id: open.surface.objectId });
    return true;
  }
  return false;
}
