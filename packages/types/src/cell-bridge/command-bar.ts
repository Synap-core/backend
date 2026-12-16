/**
 * The COMMAND BAR as a renderer cell (frame contract 22; founder, 7 Dec
 * 2026: "make the command bar & flow on pod admin to be possibly overrided
 * by the renderer too"). The bar ⌘K opens is a host slot of the one
 * resolution (`HOST_SLOTS`, `@synap-core/types/renderer-resolution`): a
 * bundle names its cell in `defaults["command-bar"]` (a cell whose
 * contentKind is `command-bar`), and a space, a project or a person may bind
 * another like any look.
 *
 * The host mounts that cell ONCE, hidden, after sign-in, and keeps it warm:
 * ⌘K shows it and never waits for a boot. So the frame learns when it is
 * shown, and on which page, from a message instead of its init (its init
 * was read once, pod-wide):
 *
 *   host → frame  `synap:command-bar`          { open, context, query? }
 *   frame → host  `synap:command-bar:dismiss`  {}
 *
 * `open: true` is sent each time the bar is shown (the cell focuses its
 * input and starts empty), `open: false` each time it is hidden. `context`
 * is the page the person is on: its space, its project and the object it
 * shows, for the cell to offer as context. The cell's reads are stamped by
 * the host with that same lens; the cell never chooses it.
 *
 * `query` (frame contract 35; founder, 16 Dec 2026: words handed to ⌘K open
 * Synap's palette with those words): the words an opening was HANDED (Home's
 * pill: Enter with what was typed). The cell opens with them typed, the
 * cursor at their end, instead of empty. Only a show carries it; a show with
 * no words carries none.
 *
 * The frame asks to be closed with `dismiss` (Escape, or after a pick). It
 * opens a thing with `synap:navigate` (the host closes the bar after it),
 * and writes through `synap:mutate` (the existing write ops: an agent's or a
 * cell's write stays a proposal). Nothing here writes.
 */

/** The slot's key: the bundle default, the binding's subject kind and the cells' contentKind. */
export const COMMAND_BAR_SLOT = "command-bar" as const;

/** Host → frame: the bar was shown or hidden. */
export const FRAME_COMMAND_BAR_TYPE = "synap:command-bar" as const;
/** Frame → host: close the bar. */
export const FRAME_COMMAND_BAR_DISMISS_TYPE =
  "synap:command-bar:dismiss" as const;

/** The command bar's messages, in the frame contract's shape. */
export const FRAME_COMMAND_BAR_MESSAGE_TYPES = [
  FRAME_COMMAND_BAR_TYPE,
  FRAME_COMMAND_BAR_DISMISS_TYPE,
] as const;

/** The page the person is on when the bar opens. */
export interface CommandBarContext {
  /** The space the page is in; null on a pod-wide page. */
  workspaceId: string | null;
  /** The project the page is in; null outside one. */
  projectId: string | null;
  /** The object the page shows (`/open/<kind>/<id>`); null on a list or a console page. */
  anchor: { kind: string; id: string } | null;
}

/** The fields of a context, in their order (part of the contract's shape). */
export const COMMAND_BAR_CONTEXT_FIELDS = [
  "workspaceId",
  "projectId",
  "anchor",
] as const satisfies readonly (keyof CommandBarContext)[];

/** Most characters of words handed to an opening (`query`). */
export const COMMAND_BAR_QUERY_MAX = 500;

/** Host → frame. */
export interface FrameCommandBarMessage {
  type: typeof FRAME_COMMAND_BAR_TYPE;
  open: boolean;
  context: CommandBarContext;
  /** The words this opening was handed (frame contract 35); only on a show, never empty. */
  query?: string;
}

/** The fields of the show / hide message, in their order (part of the contract's shape from 35). */
export const COMMAND_BAR_MESSAGE_FIELDS = [
  "open",
  "context",
  "query",
] as const satisfies readonly Exclude<keyof FrameCommandBarMessage, "type">[];

/** Frame → host. */
export interface FrameCommandBarDismissMessage {
  type: typeof FRAME_COMMAND_BAR_DISMISS_TYPE;
}

const ID_MAX = 200;

const idOrNull = (v: unknown): string | null =>
  typeof v === "string" && v.length > 0 && v.length <= ID_MAX ? v : null;

function contextOf(context: Partial<CommandBarContext>): CommandBarContext {
  const anchorKind = idOrNull(context.anchor?.kind);
  const anchorId = idOrNull(context.anchor?.id);
  return {
    workspaceId: idOrNull(context.workspaceId),
    projectId: idOrNull(context.projectId),
    anchor: anchorKind && anchorId ? { kind: anchorKind, id: anchorId } : null,
  };
}

/**
 * The message the host posts when the bar is shown (`open`) or hidden.
 * `query`: the words this opening was handed, sent on a show only, cut at
 * `COMMAND_BAR_QUERY_MAX`; none (or empty) opens the bar empty.
 */
export function commandBarMessage(
  open: boolean,
  context: CommandBarContext,
  query?: string
): FrameCommandBarMessage {
  const words =
    open && typeof query === "string" && query.length > 0
      ? query.slice(0, COMMAND_BAR_QUERY_MAX)
      : null;
  return {
    type: FRAME_COMMAND_BAR_TYPE,
    open,
    context: contextOf(context),
    ...(words ? { query: words } : {}),
  };
}

/**
 * A host's show / hide message as the frame reads it, or null when it is
 * not one: the exact type, `open` a boolean, `context` an object (its ids
 * checked as the host sends them). `query`, when present, is a string of at
 * most `COMMAND_BAR_QUERY_MAX` characters; anything else is not a message
 * this contract sends and is refused whole. An empty `query`, or one on a
 * hide, is no words.
 */
export function parseCommandBarMessage(
  data: unknown
): FrameCommandBarMessage | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const m = data as Record<string, unknown>;
  if (m.type !== FRAME_COMMAND_BAR_TYPE || typeof m.open !== "boolean")
    return null;
  const context = m.context;
  if (!context || typeof context !== "object" || Array.isArray(context))
    return null;
  if (
    m.query !== undefined &&
    (typeof m.query !== "string" || m.query.length > COMMAND_BAR_QUERY_MAX)
  )
    return null;
  return commandBarMessage(
    m.open,
    contextOf(context as Partial<CommandBarContext>),
    m.query as string | undefined
  );
}

/** Whether a host message is the bar's show / hide (`parseCommandBarMessage`). */
export function isCommandBarMessage(
  data: unknown
): data is FrameCommandBarMessage {
  return parseCommandBarMessage(data) !== null;
}

/**
 * Whether a frame's message asks to close the bar: exactly the dismiss type.
 * A frame is stored code the host does not trust; anything else is dropped.
 */
export function isCommandBarDismiss(data: unknown): boolean {
  return (
    !!data &&
    typeof data === "object" &&
    !Array.isArray(data) &&
    (data as Record<string, unknown>).type === FRAME_COMMAND_BAR_DISMISS_TYPE
  );
}
