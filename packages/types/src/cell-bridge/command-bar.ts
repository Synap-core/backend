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
 * `query` (frame contract 38; founder, 16 Dec 2026: words handed to ⌘K open
 * Synap's palette with those words): the words an opening was HANDED (Home's
 * pill: Enter with what was typed). The cell opens with them typed, the
 * cursor at their end, instead of empty. Only a show carries it; a show with
 * no words carries none.
 *
 * `pages` (frame contract 41; wave "one input for all of Synap", lane W1c):
 * the HOST'S command pack, the host's own pages the viewer may open (pod
 * admin: its navigation, and inside a space or a project that scope's pages
 * too), each an id, a title and a PATH on the host. The cell finds them by
 * their words and opens one through the frame link door (`synap:navigate`
 * with the host's origin and that path). Only a show carries them; a show
 * with none carries none. A path is always on the host (`/members`): never an
 * address of another site.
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

/**
 * One page of the host's own (frame contract 41): what the cell lists and
 * opens at `path` on the host.
 */
export interface CommandBarPage {
  /** Stable within one host (`page:members`); never shown. */
  id: string;
  /** The page's name, in the viewer's language. */
  title: string;
  /** Where it is on the host: an absolute path (`/members?scope=…`), never another site. */
  path: string;
  /** Where it sits (its section, or "Space" for a space's own page). */
  subtitle?: string;
  /** More words it is found by. */
  keywords?: string[];
}

/** The fields of a page, in their order (part of the contract's shape from 41). */
export const COMMAND_BAR_PAGE_FIELDS = [
  "id",
  "title",
  "path",
  "subtitle",
  "keywords",
] as const satisfies readonly (keyof CommandBarPage)[];

/** Most pages one show carries (part of the contract's shape from 41). */
export const COMMAND_BAR_PAGES_MAX = 100;

/** Most characters of each field of a page, and most keywords of one. */
export const COMMAND_BAR_PAGE_LIMITS = {
  id: 100,
  title: 120,
  path: 500,
  subtitle: 160,
  keyword: 60,
  keywords: 12,
} as const;

/** Host → frame. */
export interface FrameCommandBarMessage {
  type: typeof FRAME_COMMAND_BAR_TYPE;
  open: boolean;
  context: CommandBarContext;
  /** The words this opening was handed (frame contract 38); only on a show, never empty. */
  query?: string;
  /** The host's own pages the viewer may open (frame contract 41); only on a show, never empty. */
  pages?: CommandBarPage[];
}

/** The fields of the show / hide message, in their order (part of the contract's shape from 38). */
export const COMMAND_BAR_MESSAGE_FIELDS = [
  "open",
  "context",
  "query",
  "pages",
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
 * A path on the host: absolute, never protocol-relative (`//other.site`, or
 * `/\other.site`, which a browser reads the same), no whitespace or control
 * character.
 */
const HOST_PATH = /^\/(?![/\\])\S*$/;

function isHostPath(path: string): boolean {
  if (!HOST_PATH.test(path)) return false;
  for (let i = 0; i < path.length; i++) {
    const code = path.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

const textWithin = (v: unknown, max: number): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= max;

/**
 * One page as the contract carries it, or null when it is not one: `id`,
 * `title` and `path` non-empty and within `COMMAND_BAR_PAGE_LIMITS`, the path
 * on the host; `subtitle`, when present, a string within its limit (empty:
 * none); `keywords`, when present, a list of at most `keywords` non-empty
 * strings within `keyword` (empty: none). Any other key is dropped.
 */
function pageOf(raw: unknown): CommandBarPage | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  const L = COMMAND_BAR_PAGE_LIMITS;
  if (
    !textWithin(p.id, L.id) ||
    !textWithin(p.title, L.title) ||
    !textWithin(p.path, L.path) ||
    !isHostPath(p.path)
  )
    return null;
  if (
    p.subtitle !== undefined &&
    (typeof p.subtitle !== "string" || p.subtitle.length > L.subtitle)
  )
    return null;
  if (
    p.keywords !== undefined &&
    (!Array.isArray(p.keywords) ||
      p.keywords.length > L.keywords ||
      !p.keywords.every((k) => textWithin(k, L.keyword)))
  )
    return null;
  const keywords = p.keywords as string[] | undefined;
  return {
    id: p.id,
    title: p.title,
    path: p.path,
    ...(typeof p.subtitle === "string" && p.subtitle.length > 0
      ? { subtitle: p.subtitle }
      : {}),
    ...(keywords && keywords.length > 0 ? { keywords: [...keywords] } : {}),
  };
}

/**
 * The message the host posts when the bar is shown (`open`) or hidden.
 * `query`: the words this opening was handed, sent on a show only, cut at
 * `COMMAND_BAR_QUERY_MAX`; none (or empty) opens the bar empty. `pages`: the
 * host's own pages the viewer may open (frame contract 41), sent on a show
 * only; a page that is not one (`pageOf`) is left out and the list is cut at
 * `COMMAND_BAR_PAGES_MAX`; none (or empty) sends none.
 */
export function commandBarMessage(
  open: boolean,
  context: CommandBarContext,
  query?: string,
  pages?: readonly CommandBarPage[]
): FrameCommandBarMessage {
  const words =
    open && typeof query === "string" && query.length > 0
      ? query.slice(0, COMMAND_BAR_QUERY_MAX)
      : null;
  const hostPages =
    open && Array.isArray(pages)
      ? pages
          .map(pageOf)
          .filter((p): p is CommandBarPage => p !== null)
          .slice(0, COMMAND_BAR_PAGES_MAX)
      : [];
  return {
    type: FRAME_COMMAND_BAR_TYPE,
    open,
    context: contextOf(context),
    ...(words ? { query: words } : {}),
    ...(hostPages.length > 0 ? { pages: hostPages } : {}),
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
  if (
    m.pages !== undefined &&
    (!Array.isArray(m.pages) ||
      m.pages.length > COMMAND_BAR_PAGES_MAX ||
      !m.pages.every((p) => pageOf(p) !== null))
  )
    return null;
  return commandBarMessage(
    m.open,
    contextOf(context as Partial<CommandBarContext>),
    m.query as string | undefined,
    m.pages as CommandBarPage[] | undefined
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
