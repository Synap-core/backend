"use client";

/**
 * The command bar (⌘K, Ctrl+K off macOS): ONE copy for every signed-in page
 * of pod admin, the console (`(admin)`) and the receiver pages (`/open/*`,
 * `/proposal/*`, …) alike (founder, 7 Dec 2026: "the command bar can be
 * opened anywhere"). Mounted once in the root `Providers`, the only level
 * above both route groups; until then it lived in the console shell and an
 * `/open` page had none.
 *
 *   - The chord on the window toggles it; a frame's chord (`synap:hotkey`,
 *     `useFrameHotkeyDoor`) opens it, since a keydown inside a sandboxed
 *     frame never reaches this window.
 *   - Who gets it and with which role: `command-bar-model.ts`. A shell that
 *     knows the role better reports it (`useCommandBarRole`): the console
 *     shell, an `/open` page (both read what the proxy stamped for them).
 *   - Escape (or a pick) closes it and focus goes back where it was when it
 *     opened, into the frame when the chord came from one.
 *
 *   - ⌘K pressed before this mounts is not lost: a field drawn with the page's
 *     HTML holds it, and the bar opens on its words (`early-bar.ts`). A bar
 *     open when the pages remount (the person's language arrives) stays open
 *     (`CommandBarKeep`).
 *
 * Which bar opens is the one resolution's (frame contract 22, the
 * `command-bar` host slot): a renderer cell kept warm in an overlay frame,
 * else, and while that cell is not ready or when it failed, `SearchModal`.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { isCommandBarChord } from "@synap-core/types/cell-bridge";
import type { ConsoleRole, ViewAs } from "../../../lib/route-policy";
import { ConsoleRoleProvider } from "../../(admin)/components/side-nav-role";
import { ResolvedCommandBar } from "./resolved-command-bar";
import {
  BesideDoorProvider,
  BesideReport,
  type BesideDoor,
} from "../beside/beside-host";
import {
  CommandBarHostProvider,
  CommandBarHostReport,
  type CommandBarHost,
} from "./command-bar-host";
import {
  commandBarEnabled,
  commandBarRole,
  handedQuery,
  returnFocus,
  type FocusTarget,
} from "./command-bar-model";
import { takeEarlyBar } from "./early-bar";

export interface CommandBarControls {
  /** Opens the bar, on `query` when one is handed over (Home's pill). */
  open: (query?: string) => void;
  close: () => void;
  toggle: () => void;
}

export interface CommandBarSlotProps {
  isOpen: boolean;
  onClose: () => void;
  /** What the bar opens on; empty unless a caller handed words over. */
  initialQuery?: string;
  /** Told what is typed while the bar starts, so a remount keeps it. */
  onWords?: (words: string) => void;
}

/** The bar's controls, or null where there is no bar (signed out). */
const CommandBarContext = createContext<CommandBarControls | null>(null);
/** What a shell knows of its reader: the console shown, and "View as". */
interface ReportedReader {
  role: ConsoleRole;
  view?: ViewAs;
}

/** Where a shell reports the reader it knows (null when it unmounts). */
const CommandBarRoleContext = createContext<
  ((reader: ReportedReader | null) => void) | null
>(null);

/** The words of a bar that unmounted open, for the one mounted in its place. */
const CommandBarKeepContext = createContext<{ current: string | null } | null>(
  null
);

/**
 * Mounted above what remounts the pages (`ConsoleLocaleProvider`, when the
 * person's language arrives): a bar open at that moment opens again on its
 * words instead of closing by itself.
 *
 * Known limit: these are the words typed while the bar starts (`onWords`).
 * The cell does not tell its host what is typed in it, so a language that
 * arrives after the cell is drawn (reads settle in any order) reopens the bar
 * on the words it took over with, not on what was typed since.
 */
export function CommandBarKeep({ children }: { children: ReactNode }) {
  const keep = useRef<string | null>(null);
  return (
    <CommandBarKeepContext.Provider value={keep}>
      {children}
    </CommandBarKeepContext.Provider>
  );
}

/**
 * The bar the one resolution picks (frame contract 22): a renderer cell in a
 * warm overlay frame, else `SearchModal` (`resolved-command-bar.tsx`).
 */
const DEFAULT_BAR = (props: CommandBarSlotProps) => (
  <ResolvedCommandBar {...props} />
);

export function CommandBarProvider({
  signedIn,
  role,
  initialOpen = false,
  bar = DEFAULT_BAR,
  children,
}: {
  /** The proxy found an identity on the request that loaded the app. */
  signedIn: boolean;
  /** The proxy's role (`x-pod-console-role`, `member` when it did not ask). */
  role: ConsoleRole;
  /** Test seam: the bar drawn open. */
  initialOpen?: boolean;
  /** Test seam: what is drawn as the bar. */
  bar?: (props: CommandBarSlotProps) => ReactNode;
  children: ReactNode;
}) {
  const [reported, setReported] = useState<ReportedReader | null>(null);
  // The page's beside door (its host reports it): a room the bar opens goes
  // beside the page first, as from any door of the page.
  const [beside, setBeside] = useState<BesideDoor | null>(null);
  // The page that is nothing but the bar, when there is one.
  const [host, setHost] = useState<CommandBarHost | null>(null);
  const hostRef = useRef<CommandBarHost | null>(null);
  const reportHost = useCallback((next: CommandBarHost | null) => {
    hostRef.current = next;
    setHost(next);
  }, []);
  const [isOpen, setIsOpen] = useState(initialOpen);
  const [initialQuery, setInitialQuery] = useState("");
  const openRef = useRef(initialOpen);
  const returnTo = useRef<FocusTarget | null>(null);
  const keep = useContext(CommandBarKeepContext);
  const words = useRef("");
  const onWords = useCallback((typed: string) => {
    words.current = typed;
  }, []);
  const enabled = commandBarEnabled(signedIn, reported?.role ?? null);

  const open = useCallback((query?: string) => {
    if (openRef.current) return;
    openRef.current = true;
    // The chord passes nothing: the bar then opens empty, as it always did.
    setInitialQuery(handedQuery(query));
    words.current = handedQuery(query);
    const active = document.activeElement;
    // An iframe is an HTMLElement: focusing it puts the reader back inside.
    returnTo.current = active instanceof HTMLElement ? active : null;
    setIsOpen(true);
  }, []);
  const close = useCallback(() => {
    if (!openRef.current) return;
    openRef.current = false;
    setIsOpen(false);
    hostRef.current?.onClosed?.();
    const target = returnTo.current;
    returnTo.current = null;
    // After the modal has let go of focus (its own restore runs on close).
    requestAnimationFrame(() => returnFocus(target));
  }, []);
  const toggle = useCallback(
    () => (openRef.current ? close() : open()),
    [open, close]
  );

  useEffect(() => {
    if (!enabled) return;
    // At `window`, so a field keeps its plain K; only the chord is taken.
    function onKeyDown(e: KeyboardEvent) {
      if (!isCommandBarChord(e)) return;
      e.preventDefault();
      toggle();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled, toggle]);

  // After the listener above: from here the chord is this bar's.
  useEffect(() => {
    if (!enabled) return;
    const early = takeEarlyBar();
    const kept = keep?.current ?? null;
    if (keep) keep.current = null;
    const was = kept ?? early;
    if (was !== null) open(was);
  }, [enabled, open, keep]);
  useEffect(
    () => () => {
      if (keep && openRef.current) keep.current = words.current;
    },
    [keep]
  );

  const controls = useMemo<CommandBarControls>(
    () => ({ open, close, toggle }),
    [open, close, toggle]
  );

  return (
    <CommandBarRoleContext.Provider value={setReported}>
      <CommandBarContext.Provider value={enabled ? controls : null}>
        <CommandBarHostReport value={reportHost}>
          <BesideReport value={setBeside}>{children}</BesideReport>
        </CommandBarHostReport>
        {enabled ? (
          <ConsoleRoleProvider
            role={commandBarRole(role, reported?.role ?? null)}
            view={reported?.view}
          >
            <BesideDoorProvider value={beside}>
              <CommandBarHostProvider value={host}>
                {bar({ isOpen, onClose: close, initialQuery, onWords })}
              </CommandBarHostProvider>
            </BesideDoorProvider>
          </ConsoleRoleProvider>
        ) : null}
      </CommandBarContext.Provider>
    </CommandBarRoleContext.Provider>
  );
}

/** The bar's controls, or null where there is none (a signed-out page). */
export function useCommandBar(): CommandBarControls | null {
  return useContext(CommandBarContext);
}

/** A shell that knows the reader's role says so while it is mounted. */
export function useCommandBarRole(role: ConsoleRole, view?: ViewAs): void {
  const report = useContext(CommandBarRoleContext);
  useEffect(() => {
    if (!report) return;
    report({ role, view });
    return () => report(null);
  }, [report, role, view]);
}

/** `useCommandBarRole` for a server page: renders nothing. */
export function CommandBarRole({
  role,
  view,
}: {
  role: ConsoleRole;
  view?: ViewAs;
}) {
  useCommandBarRole(role, view);
  return null;
}
