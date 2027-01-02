"use client";

/**
 * The bar ⌘K opens, as the one resolution picks it (`command-bar-slot.ts`):
 * a renderer cell in the warm overlay frame (`CommandBarFrame`, mounted
 * hidden as soon as the bar exists), else pod admin's own bar
 * (`SearchModal`). ⌘K never waits for a boot: while the cell starts (or the
 * slot is still read) it opens at once the field drawn where the cell will
 * be (`CommandBarStarting`, finding 8f1259ee), which keeps what is typed and
 * hands it to the cell once ready, or to pod admin's bar if the start fails.
 * Pod admin's bar is what opens once the cell failed to start (a failed boot
 * is never an empty bar); when that bar closes, the cell is started again,
 * warm, so the next ⌘K tries it again. Words handed to an opening (Home's
 * pill) go to whichever bar it shows: the field and the cell as its show
 * message's `query`, pod admin's bar as `initialQuery`. The cell is also
 * told pod admin's own pages the viewer may open from this page
 * (`useHostPages`, frame contract 41), and its items: the person's apps and
 * the light/dark switch (`useHostItems`, frame contract 59), which pod admin
 * runs itself.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
} from "react";
import { usePathname } from "next/navigation";
import { useTheme } from "next-themes";
import type {
  CommandBarContext,
  CommandBarPage,
} from "@synap-core/types/cell-bridge";
import { SearchModal } from "../../(admin)/components/search-modal";
import { useObjectRenderer } from "../object/content/use-object-renderer";
import { useFrameContext } from "../object/content/use-frame-context";
import {
  COMMAND_BAR_SUBJECT,
  barForOpening,
  commandBarContextOf,
  type CommandBarOpening,
  commandBarScopeOf,
  commandBarSlotOf,
  heldSlot,
  type CommandBarSlot,
} from "./command-bar-slot";
import { useCommandBarHost } from "./command-bar-host";
import {
  COMMAND_BAR_WINDOW_HEIGHT,
  CommandBarFrame,
  type CommandBarFrameState,
} from "./command-bar-frame";
import { CommandBarStarting } from "./command-bar-starting";
import {
  CommandBarWarmup,
  rememberedCommandBarParts,
  type CommandBarParts,
} from "./command-bar-warmup";
import type { CommandBarSlotProps } from "./command-bar";
import { useHostPages } from "./use-host-pages";
import { useHostItems, type HostItemsDoor } from "./use-host-items";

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

/**
 * The bar's scope: the page's, and on a project page the project's own space
 * as well (`commandBarScopeOf`), read from the pod's one context door
 * (`surfaces.context`, the read every project frame makes).
 */
function useCommandBarScope(page: CommandBarContext): CommandBarContext {
  const { resolvedTheme } = useTheme();
  const theme: "light" | "dark" = resolvedTheme === "dark" ? "dark" : "light";
  const projectId = page.projectId && !page.workspaceId ? page.projectId : null;
  const anchor = useMemo(
    () => (projectId ? { kind: "project" as const, id: projectId } : null),
    [projectId]
  );
  const project = useFrameContext(anchor, theme);
  return useMemo(() => commandBarScopeOf(page, project), [page, project]);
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

/**
 * The slot as last answered: a ready cell stays while a new page's read is
 * pending (`heldSlot`), so the warm frame is never torn down on the first
 * visit to a space or a project.
 */
function useHeldSlot(slot: CommandBarSlot): CommandBarSlot {
  const last = useRef<CommandBarSlot | null>(null);
  last.current = heldSlot(last.current, slot);
  return last.current;
}

export function ResolvedCommandBar({
  isOpen,
  onClose,
  initialQuery = "",
  // Test seams: what reads the page and its scope, which bar resolves, the
  // host's pages and items, and what draws them.
  usePageContextSeam = usePageContext,
  useScopeSeam = useCommandBarScope,
  usePagesSeam = useHostPages,
  useItemsSeam = useHostItems,
  useSlot = useCommandBarSlot,
  Frame = CommandBarFrame,
  Builtin = SearchModal,
}: CommandBarSlotProps & {
  usePageContextSeam?: (isOpen: boolean) => CommandBarContext;
  useScopeSeam?: (page: CommandBarContext) => CommandBarContext;
  usePagesSeam?: (page: CommandBarContext) => CommandBarPage[];
  useItemsSeam?: (isOpen: boolean) => HostItemsDoor;
  useSlot?: (context: CommandBarContext) => CommandBarSlot;
  Frame?: ComponentType<Parameters<typeof CommandBarFrame>[0]>;
  Builtin?: ComponentType<CommandBarSlotProps>;
}) {
  const page = usePageContextSeam(isOpen);
  // The binding is read in the page's own lens; the cell is told, and reads
  // and writes in, the bar's scope (a project page: the project's space too).
  const slot = useHeldSlot(useSlot(page));
  const context = useScopeSeam(page);
  // Pod admin's pages the viewer may open from this page (its project, else
  // its space, else the pod), told to the cell with each show.
  const pages = usePagesSeam(page);
  const { items, run } = useItemsSeam(isOpen);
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

  // What this browser's last bar was made of, asked for while the slot is
  // read; after mount, since the server has no such memory.
  const [parts, setParts] = useState<CommandBarParts | null>(null);
  useEffect(() => setParts(rememberedCommandBarParts()), []);

  // What was typed in the field while the cell started (null: nothing, the
  // opening's own words stand). It goes to whichever bar takes over.
  const [typed, setTyped] = useState<string | null>(null);
  const words = typed ?? initialQuery;

  // When the bar closes: what was typed goes, and a failed start is retried
  // (never while it is closed: a cell that never starts would boot in a
  // loop), so the next ⌘K tries the cell again, warm.
  const wasOpen = useRef(isOpen);
  useEffect(() => {
    const closed = wasOpen.current && !isOpen;
    wasOpen.current = isOpen;
    if (!closed) return;
    setTyped(null);
    if (cellKey !== null && frameState === "failed")
      setFrame({ cellKey, state: "starting" });
  }, [isOpen, cellKey, frameState]);

  // Which bar this opening shows (`barForOpening`): the cell when ready, the
  // field it starts with while it starts, else pod admin's bar.
  const opening = useRef<CommandBarOpening | null>(null);
  opening.current = barForOpening({
    isOpen,
    cellReady: cellKey !== null && frameState === "ready",
    // A slot still read is not a failure: the field holds the words meanwhile.
    cellFailed:
      slot.kind !== "loading" && (cellKey === null || frameState === "failed"),
    current: opening.current,
  });
  const shows = opening.current;

  // The desktop app's window: the cell says its own height, the two other
  // bars get the most. Pod admin's bar keeps no answer to come back to, and
  // it may hold the microphone, so it closes when the person looks elsewhere.
  const host = useCommandBarHost();
  const app = host?.app ?? null;
  const away = host?.away ?? false;
  useEffect(() => {
    if (shows === "starting" || shows === "builtin")
      app?.size(COMMAND_BAR_WINDOW_HEIGHT);
  }, [shows, app]);
  useEffect(() => {
    if (away && shows === "builtin") onClose();
  }, [away, shows, onClose]);

  return (
    <>
      {parts && frameState === "starting" && <CommandBarWarmup parts={parts} />}
      {cellKey && frameState !== "failed" && (
        <Frame
          key={cellKey}
          cellKey={cellKey}
          open={shows === "cell"}
          query={words}
          pages={pages}
          items={items}
          onItem={run}
          context={context}
          onClose={onClose}
          onState={onState}
        />
      )}
      {shows === "starting" && (
        <CommandBarStarting
          words={words}
          onWords={setTyped}
          onClose={onClose}
        />
      )}
      <Builtin
        isOpen={shows === "builtin"}
        onClose={onClose}
        initialQuery={words}
      />
    </>
  );
}
