"use client";

/**
 * The bar ⌘K opens, as the one resolution picks it (`command-bar-slot.ts`):
 * a renderer cell in the warm overlay frame (`CommandBarFrame`, mounted
 * hidden as soon as the bar exists), else pod admin's own bar
 * (`SearchModal`). Pod admin's bar is also what opens while the cell is not
 * ready yet (⌘K never waits for a boot) and once it failed (a failed boot is
 * never an empty bar).
 */

import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type ComponentType,
} from "react";
import { usePathname } from "next/navigation";
import type { CommandBarContext } from "@synap-core/types/cell-bridge";
import { SearchModal } from "../../(admin)/components/search-modal";
import { useObjectRenderer } from "../object/content/use-object-renderer";
import {
  COMMAND_BAR_SUBJECT,
  barForOpening,
  commandBarContextOf,
  commandBarSlotOf,
  type CommandBarSlot,
} from "./command-bar-slot";
import {
  CommandBarFrame,
  type CommandBarFrameState,
} from "./command-bar-frame";
import type { CommandBarSlotProps } from "./command-bar";

/**
 * The page the person is on, read from the address: its path as the router
 * has it, its query (`?scope=`) as the window has it when the bar opens.
 * Not `useSearchParams`: at the root of every page it would need a Suspense
 * boundary of its own.
 */
function usePageContext(isOpen: boolean): CommandBarContext {
  const pathname = usePathname() ?? "/";
  return useMemo(
    () =>
      commandBarContextOf(
        pathname,
        new URLSearchParams(
          typeof window === "undefined" ? "" : window.location.search
        )
      ),
    // Read again at each opening: `?scope=` can change without the path.
    [pathname, isOpen]
  );
}

/** The bar the one resolution picks, read on the viewer's floor in the page's lens. */
function useCommandBarSlot(context: CommandBarContext): CommandBarSlot {
  return commandBarSlotOf(
    useObjectRenderer(COMMAND_BAR_SUBJECT, {
      workspaceId: context.workspaceId,
      projectId: context.projectId,
    })
  );
}

export function ResolvedCommandBar({
  isOpen,
  onClose,
  // Test seams: what reads the page, which bar resolves, and what draws them.
  useContext = usePageContext,
  useSlot = useCommandBarSlot,
  Frame,
  Builtin,
}: CommandBarSlotProps & {
  useContext?: (isOpen: boolean) => CommandBarContext;
  useSlot?: (context: CommandBarContext) => CommandBarSlot;
  Frame?: ComponentType<Parameters<typeof CommandBarFrame>[0]>;
  Builtin?: ComponentType<CommandBarSlotProps>;
}) {
  const context = useContext(isOpen);
  const slot = useSlot(context);
  const cellKey = slot.kind === "cell" ? slot.cellKey : null;
  // The frame's state, per cell: a new cell starts again.
  const [frame, setFrame] = useState<{
    cellKey: string | null;
    state: CommandBarFrameState;
  }>({ cellKey: null, state: "starting" });
  const frameState = frame.cellKey === cellKey ? frame.state : "starting";
  const onState = useCallback(
    (state: CommandBarFrameState) => setFrame({ cellKey, state }),
    [cellKey]
  );

  // Which bar this opening shows, decided at ⌘K and kept until it closes.
  const opening = useRef<"cell" | "builtin" | null>(null);
  opening.current = barForOpening({
    isOpen,
    cellReady: cellKey !== null && frameState === "ready",
    cellFailed: cellKey === null || frameState === "failed",
    current: opening.current,
  });
  const shows = opening.current;

  return (
    <>
      {cellKey &&
        frameState !== "failed" &&
        (Frame ? (
          <Frame
            key={cellKey}
            cellKey={cellKey}
            open={shows === "cell"}
            context={context}
            onClose={onClose}
            onState={onState}
          />
        ) : (
          <CommandBarFrame
            key={cellKey}
            cellKey={cellKey}
            open={shows === "cell"}
            context={context}
            onClose={onClose}
            onState={onState}
          />
        ))}
      {Builtin ? (
        <Builtin isOpen={shows === "builtin"} onClose={onClose} />
      ) : (
        <SearchModal isOpen={shows === "builtin"} onClose={onClose} />
      )}
    </>
  );
}
