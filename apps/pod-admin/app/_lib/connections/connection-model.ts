/**
 * What a connection page and a connection card decide, with no screen in it:
 * which move is the ONE filled button, which go behind the ⋯, and how a
 * section's read is told apart from an empty one. The server says which moves
 * apply (`connectors.connection` → `actions`); this only orders them.
 */

export type ConnectionKind = "account" | "key" | "webhook" | "feed";
export type ConnectionState =
  "live" | "needs_you" | "paused" | "failing" | "needs_moving";
export type ConnectionAction =
  | "reconnect"
  | "disconnect"
  | "rotate"
  | "remove"
  | "pause"
  | "resume"
  | "refresh"
  | "adopt";

/** Moves that end the connection: always inside the ⋯, last, in danger colour. */
const DESTRUCTIVE: readonly ConnectionAction[] = ["disconnect", "remove"];
const MENU_ORDER: readonly ConnectionAction[] = [
  "adopt",
  "refresh",
  "rotate",
  "pause",
  "resume",
  "disconnect",
  "remove",
];

export interface ConnectionControls {
  /** The ONE filled button: Reconnect when the sign-in is broken; none otherwise. */
  filled: "reconnect" | null;
  /** Everything else, in the ⋯. */
  menu: { action: ConnectionAction; destructive: boolean }[];
}

export function controlsOf(
  actions: readonly ConnectionAction[]
): ConnectionControls {
  return {
    filled: actions.includes("reconnect") ? "reconnect" : null,
    menu: MENU_ORDER.filter((a) => actions.includes(a)).map((action) => ({
      action,
      destructive: DESTRUCTIVE.includes(action),
    })),
  };
}

/** What each move DOES on a page (its existing write door); a move with none is not drawn. */
export type ConnectionHandlers = Partial<
  Record<Exclude<ConnectionAction, "reconnect">, (() => void) | undefined>
>;

/** The moves the ⋯ will draw: offered by the server AND doable on this page. */
export function menuItemsOf(
  controls: ConnectionControls,
  handlers: ConnectionHandlers
) {
  return controls.menu.filter(
    (m) => m.action !== "reconnect" && !!handlers[m.action]
  );
}

export type UsedByRead =
  | {
      status: "ok";
      items: readonly { id: string; name: string; kind: string }[];
    }
  | { status: "unavailable" };

/** A failed read is its own answer; an empty one says nothing uses it. */
export function usedByView(
  read: UsedByRead
): "unavailable" | "empty" | "items" {
  if (read.status === "unavailable") return "unavailable";
  return read.items.length === 0 ? "empty" : "items";
}
