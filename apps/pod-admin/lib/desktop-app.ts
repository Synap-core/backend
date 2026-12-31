/**
 * Synap's desktop app, as the page in its palette window reaches it:
 * `window.synapDesktop`, a door the app gives only to the top frame of its
 * own pod's pages. Every act is one the app defined by name, and the app
 * checks again that the palette's window is the one asking.
 */

import {
  commandBarMessage,
  type CommandBarHostItem,
} from "@synap-core/types/cell-bridge";

/** The app's window as it is now, and what the computer offers. */
export interface DesktopPaletteState {
  visible: boolean;
  /** The words this showing was handed; empty for none. */
  query: string;
  items: CommandBarHostItem[];
}

export interface DesktopApp {
  /** Null when the app does not answer: this page is not its palette. */
  palette: () => Promise<DesktopPaletteState | null>;
  run: (id: string) => void;
  open: (url: string) => void;
  closed: () => void;
  size: (height: number) => void;
  /** The palette's window was shown; read `palette()` again. */
  onShown: (heard: () => void) => () => void;
  /** It was hidden. `keep`: the person only looked elsewhere. */
  onHidden: (heard: (keep: boolean) => void) => () => void;
}

interface Bridge {
  call: (
    name: string,
    input?: unknown
  ) => Promise<{ result?: unknown; error?: string }>;
  on: (name: string, heard: (input: unknown) => void) => () => void;
}

/** Most items the app may add: the pod's own always keep their room. */
export const DESKTOP_ITEMS_MAX = 40;

/** What the app offers, held to the palette's own contract, one by one. */
export function desktopItems(raw: unknown): CommandBarHostItem[] {
  const nowhere = { workspaceId: null, projectId: null, anchor: null };
  const { items } = commandBarMessage(
    true,
    nowhere,
    undefined,
    undefined,
    undefined,
    raw as CommandBarHostItem[]
  );
  return (items ?? []).slice(0, DESKTOP_ITEMS_MAX);
}

/** The app this page runs in, or null in a browser. */
export function desktopApp(): DesktopApp | null {
  const bridge = (window as { synapDesktop?: Partial<Bridge> }).synapDesktop;
  const { call, on } = bridge ?? {};
  if (typeof call !== "function" || typeof on !== "function") return null;
  const ask = async (name: string, input?: unknown): Promise<unknown> => {
    try {
      const { result, error } = await call(name, input);
      if (!error) return result;
      console.warn(`[desktop] ${name}: ${error}`);
    } catch (e) {
      console.warn(`[desktop] ${name}:`, e);
    }
    return null;
  };
  return {
    palette: async () => {
      const told = (await ask("palette.items")) as Record<
        string,
        unknown
      > | null;
      if (!told || typeof told !== "object") return null;
      return {
        visible: told.visible === true,
        query: typeof told.query === "string" ? told.query : "",
        items: desktopItems(told.items),
      };
    },
    run: (id) => void ask("palette.run", id),
    open: (url) => void ask("palette.open", url),
    closed: () => void ask("palette.closed"),
    size: (height) => void ask("palette.size", height),
    onShown: (heard) => on("palette.shown", () => heard()),
    onHidden: (heard) =>
      on("palette.hidden", (input) =>
        heard((input as { keep?: unknown } | null)?.keep === true)
      ),
  };
}

/** What the app opens as a whole desktop: its windows, arranged. */
export interface DesktopSubject {
  kind: "session" | "goal";
  id: string;
}

/**
 * One act of the app, or null where it is not: a browser, or an app that does
 * not list it (`app.about`). An act the app holds to a click must be called on
 * the person's own key or click. The call answers the app's words when it
 * could not, else null.
 */
export async function desktopAct(
  name: string
): Promise<((input: unknown) => Promise<string | null>) | null> {
  const call = (window as { synapDesktop?: Partial<Bridge> }).synapDesktop
    ?.call;
  if (!call) return null;
  const { result } = await call("app.about").catch(() => ({ result: null }));
  const acts = (result as { acts?: unknown } | null | undefined)?.acts;
  if (!Array.isArray(acts) || !acts.includes(name)) return null;
  return (input) =>
    call(name, input).then(
      (answer) => answer.error ?? null,
      (e) => String(e)
    );
}

/** Opens a session or a goal as a whole desktop (`desktop.open`). */
export const desktopOpener = (): Promise<
  ((subject: DesktopSubject) => Promise<string | null>) | null
> => desktopAct("desktop.open");
