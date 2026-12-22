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
 * DICTATION (frame contract 52, by the repo's comment numbering: the highest
 * before it is 51, there is no single constant; founder, Dec 2026: a mic in
 * the ⌘K cell). The cell runs in a sandboxed iframe that cannot record audio,
 * so the HOST owns the microphone and the pod's one transcription door:
 *
 *   host → frame  `synap:command-bar` `dictation`  "available" | "unavailable"
 *   frame → host  `synap:command-bar:dictate`      { action: start|stop|cancel }
 *   host → frame  `synap:command-bar:dictated`     { state, text?, reason? }
 *
 * `dictation` on a show says whether the host can take a dictate request;
 * ABSENT (an older host) means the cell draws no mic. The host answers a
 * `start` with `listening`, then (after `stop`) `transcribing`, then `idle`
 * with `text` (the words to ADD at the cursor), or `error` with a short
 * `reason` code (`denied`, `unavailable`, `failed`; the cell draws its own
 * words). The host stops the recording when the bar is hidden or dismissed.
 * Audio never leaves the host: only the transcript crosses to the cell.
 *
 * `items` (frame contract 58): the host's own places and actions beside its
 * pages (pod admin: the person's apps, "Switch to dark"), plain data the cell
 * matches by their words and lists at rest (`atRest`). The HOST runs them:
 *
 *   host → frame  `synap:command-bar` `items`   (on a show only)
 *   frame → host  `synap:command-bar:item`      { id }   (then the dismiss)
 *
 * The host drops an id that was not in its last show.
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

/** Frame → host: start, stop or cancel the host's dictation (frame contract 52). */
export const FRAME_COMMAND_BAR_DICTATE_TYPE =
  "synap:command-bar:dictate" as const;
/** Host → frame: where the dictation is (frame contract 52). */
export const FRAME_COMMAND_BAR_DICTATED_TYPE =
  "synap:command-bar:dictated" as const;

/** Frame → host: run one of the host's items (frame contract 58). */
export const FRAME_COMMAND_BAR_ITEM_TYPE = "synap:command-bar:item" as const;

/** The command bar's messages, in the frame contract's shape. */
export const FRAME_COMMAND_BAR_MESSAGE_TYPES = [
  FRAME_COMMAND_BAR_TYPE,
  FRAME_COMMAND_BAR_DISMISS_TYPE,
  FRAME_COMMAND_BAR_DICTATE_TYPE,
  FRAME_COMMAND_BAR_DICTATED_TYPE,
  FRAME_COMMAND_BAR_ITEM_TYPE,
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

/** What a host item is: a place opens, an action runs (frame contract 58). */
export const COMMAND_BAR_HOST_ITEM_KINDS = ["place", "action"] as const;
export type CommandBarHostItemKind =
  (typeof COMMAND_BAR_HOST_ITEM_KINDS)[number];

/** One place or action the host offers (frame contract 58). */
export interface CommandBarHostItem {
  /** Stable within one host; sent back when the person picks it; never shown. */
  id: string;
  kind: CommandBarHostItemKind;
  /** Its name, in the viewer's language. */
  label: string;
  /** Where it belongs ("Display"): drawn at the row's end, and found by. */
  group?: string;
  /** A lucide icon name ("calendar", "sun-moon"); unknown: the kind's own. */
  icon?: string;
  /** More words it is found by. */
  keywords?: string[];
  /** One line under its name. */
  hint?: string;
  /** The host's own key for it, shown only. */
  shortcut?: string;
  /** Listed with nothing typed (in the host's order). */
  atRest?: boolean;
  /** The header of its at-rest section; absent: the bar's own word. */
  section?: string;
}

/** The fields of an item, in their order (part of the contract's shape from 58). */
export const COMMAND_BAR_HOST_ITEM_FIELDS = [
  "id",
  "kind",
  "label",
  "group",
  "icon",
  "keywords",
  "hint",
  "shortcut",
  "atRest",
  "section",
] as const satisfies readonly (keyof CommandBarHostItem)[];

/** Most items one show carries (part of the contract's shape from 58). */
export const COMMAND_BAR_HOST_ITEMS_MAX = 100;

/** Most items listed with nothing typed. */
export const COMMAND_BAR_HOST_REST_MAX = 8;

/** Most characters of each field of an item, and most keywords of one. */
export const COMMAND_BAR_HOST_ITEM_LIMITS = {
  id: 100,
  label: 120,
  group: 60,
  icon: 60,
  keyword: 60,
  keywords: 12,
  hint: 160,
  shortcut: 24,
  section: 60,
} as const;

/** Most characters of dictated words one `dictated` carries. */
export const COMMAND_BAR_DICTATED_MAX = 2000;

/** What the frame may ask of the host's dictation. */
export const COMMAND_BAR_DICTATE_ACTIONS = ["start", "stop", "cancel"] as const;
export type CommandBarDictateAction =
  (typeof COMMAND_BAR_DICTATE_ACTIONS)[number];

/** Whether the host can take a dictate request (absent: an older host, no mic). */
export const COMMAND_BAR_DICTATION_STATES = [
  "available",
  "unavailable",
] as const;
export type CommandBarDictation = (typeof COMMAND_BAR_DICTATION_STATES)[number];

/** Where the host's dictation is, as the cell is told. */
export const COMMAND_BAR_DICTATED_STATES = [
  "idle",
  "listening",
  "transcribing",
  "error",
] as const;
export type CommandBarDictatedState =
  (typeof COMMAND_BAR_DICTATED_STATES)[number];

/** Short reason codes of an `error` (the cell draws its own words). */
export const COMMAND_BAR_DICTATED_REASONS = [
  "denied",
  "unavailable",
  "failed",
] as const;
export type CommandBarDictatedReason =
  (typeof COMMAND_BAR_DICTATED_REASONS)[number];

/** Host → frame. */
export interface FrameCommandBarMessage {
  type: typeof FRAME_COMMAND_BAR_TYPE;
  open: boolean;
  context: CommandBarContext;
  /** The words this opening was handed (frame contract 38); only on a show, never empty. */
  query?: string;
  /** The host's own pages the viewer may open (frame contract 41); only on a show, never empty. */
  pages?: CommandBarPage[];
  /** Whether the host takes a dictate request (frame contract 52); absent: show no mic. */
  dictation?: CommandBarDictation;
  /** The host's own places and actions (frame contract 58); only on a show, never empty. */
  items?: CommandBarHostItem[];
}

/** The fields of the show / hide message, in their order (part of the contract's shape from 38). */
export const COMMAND_BAR_MESSAGE_FIELDS = [
  "open",
  "context",
  "query",
  "pages",
  "dictation",
  "items",
] as const satisfies readonly Exclude<keyof FrameCommandBarMessage, "type">[];

/** Frame → host. */
export interface FrameCommandBarDismissMessage {
  type: typeof FRAME_COMMAND_BAR_DISMISS_TYPE;
}

/** Frame → host (frame contract 58). */
export interface FrameCommandBarItemMessage {
  type: typeof FRAME_COMMAND_BAR_ITEM_TYPE;
  id: string;
}

/** Frame → host. */
export interface FrameCommandBarDictateMessage {
  type: typeof FRAME_COMMAND_BAR_DICTATE_TYPE;
  action: CommandBarDictateAction;
}

/** Host → frame. `text` only with `idle` (the words to add); `reason` only with `error`. */
export interface FrameCommandBarDictatedMessage {
  type: typeof FRAME_COMMAND_BAR_DICTATED_TYPE;
  state: CommandBarDictatedState;
  text?: string;
  reason?: CommandBarDictatedReason;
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

/** A required text of an item: not blank, within its limit. */
const hostText = (v: unknown, max: number): v is string =>
  typeof v === "string" && v.trim().length > 0 && v.length <= max;

/** An optional text of an item: absent or empty is none; else text within its limit. */
function optionalText(v: unknown, max: number): string | undefined | null {
  if (v === undefined || v === null || v === "") return undefined;
  return hostText(v, max) ? v : null;
}

/**
 * One item as the contract carries it, or null when it is not one: `id`,
 * `kind` and `label` present and within `COMMAND_BAR_HOST_ITEM_LIMITS`; each
 * optional field, when present, of its type and within its limit (an empty
 * one is none). Any other key is dropped.
 */
function itemOf(raw: unknown): CommandBarHostItem | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const L = COMMAND_BAR_HOST_ITEM_LIMITS;
  const kind = COMMAND_BAR_HOST_ITEM_KINDS.find((k) => k === r.kind);
  if (!hostText(r.id, L.id) || !kind || !hostText(r.label, L.label))
    return null;
  const group = optionalText(r.group, L.group);
  const icon = optionalText(r.icon, L.icon);
  const hint = optionalText(r.hint, L.hint);
  const shortcut = optionalText(r.shortcut, L.shortcut);
  const section = optionalText(r.section, L.section);
  if (
    group === null ||
    icon === null ||
    hint === null ||
    shortcut === null ||
    section === null
  )
    return null;
  if (r.atRest !== undefined && typeof r.atRest !== "boolean") return null;
  if (
    r.keywords !== undefined &&
    (!Array.isArray(r.keywords) ||
      r.keywords.length > L.keywords ||
      !r.keywords.every((k) => hostText(k, L.keyword)))
  )
    return null;
  const keywords = r.keywords as string[] | undefined;
  return {
    id: r.id,
    kind,
    label: r.label,
    ...(group ? { group } : {}),
    ...(icon ? { icon } : {}),
    ...(keywords && keywords.length > 0 ? { keywords: [...keywords] } : {}),
    ...(hint ? { hint } : {}),
    ...(shortcut ? { shortcut } : {}),
    ...(r.atRest === true ? { atRest: true } : {}),
    ...(section ? { section } : {}),
  };
}

/**
 * A host's items as one show carries them: each that is one (`itemOf`), the
 * first of two with the same id, at most `COMMAND_BAR_HOST_ITEMS_MAX`. One
 * item that is not one is dropped by itself, never the others.
 */
function itemsOf(raw: unknown): CommandBarHostItem[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: CommandBarHostItem[] = [];
  for (const candidate of raw) {
    const item = itemOf(candidate);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
    if (out.length === COMMAND_BAR_HOST_ITEMS_MAX) break;
  }
  return out;
}

/**
 * The message the host posts when the bar is shown (`open`) or hidden.
 * `query`: the words this opening was handed, sent on a show only, cut at
 * `COMMAND_BAR_QUERY_MAX`; none (or empty) opens the bar empty. `pages`: the
 * host's own pages the viewer may open (frame contract 41), sent on a show
 * only; a page that is not one (`pageOf`) is left out and the list is cut at
 * `COMMAND_BAR_PAGES_MAX`; none (or empty) sends none. `items` (frame
 * contract 58): the host's places and actions, on a show only (`itemsOf`).
 */
export function commandBarMessage(
  open: boolean,
  context: CommandBarContext,
  query?: string,
  pages?: readonly CommandBarPage[],
  dictation?: CommandBarDictation,
  items?: readonly CommandBarHostItem[]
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
  const hostItems = open ? itemsOf(items) : [];
  return {
    type: FRAME_COMMAND_BAR_TYPE,
    open,
    context: contextOf(context),
    ...(words ? { query: words } : {}),
    ...(hostPages.length > 0 ? { pages: hostPages } : {}),
    ...(open && (dictation === "available" || dictation === "unavailable")
      ? { dictation }
      : {}),
    ...(hostItems.length > 0 ? { items: hostItems } : {}),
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
  if (
    m.dictation !== undefined &&
    m.dictation !== "available" &&
    m.dictation !== "unavailable"
  )
    return null;
  return commandBarMessage(
    m.open,
    contextOf(context as Partial<CommandBarContext>),
    m.query as string | undefined,
    m.pages as CommandBarPage[] | undefined,
    m.dictation as CommandBarDictation | undefined,
    // A bad item is dropped by itself; it never refuses the show.
    m.items as CommandBarHostItem[] | undefined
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

/**
 * A frame's dictate request, or null: exactly the type and one known
 * `action`. A frame is stored code the host does not trust; anything else
 * (an unknown action included) is dropped.
 */
export function parseCommandBarDictate(
  data: unknown
): FrameCommandBarDictateMessage | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const m = data as Record<string, unknown>;
  if (m.type !== FRAME_COMMAND_BAR_DICTATE_TYPE) return null;
  const action = COMMAND_BAR_DICTATE_ACTIONS.find((a) => a === m.action);
  return action ? { type: FRAME_COMMAND_BAR_DICTATE_TYPE, action } : null;
}

/**
 * The message the host posts for the dictation's state. `text` is kept only
 * with `idle` and non-empty, cut at `COMMAND_BAR_DICTATED_MAX`; `reason` only
 * with `error`.
 */
export function commandBarDictatedMessage(
  state: CommandBarDictatedState,
  extra: { text?: string; reason?: CommandBarDictatedReason } = {}
): FrameCommandBarDictatedMessage {
  const text =
    state === "idle" && typeof extra.text === "string" && extra.text.length > 0
      ? extra.text.slice(0, COMMAND_BAR_DICTATED_MAX)
      : null;
  const reason = state === "error" ? extra.reason : undefined;
  return {
    type: FRAME_COMMAND_BAR_DICTATED_TYPE,
    state,
    ...(text ? { text } : {}),
    ...(reason ? { reason } : {}),
  };
}

/**
 * A host's `dictated` message as the frame reads it, or null when it is not
 * one: the exact type, a known `state`; `text` (idle only) a non-empty string
 * within `COMMAND_BAR_DICTATED_MAX`; `reason` (error only) a known code.
 */
export function parseCommandBarDictated(
  data: unknown
): FrameCommandBarDictatedMessage | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const m = data as Record<string, unknown>;
  if (m.type !== FRAME_COMMAND_BAR_DICTATED_TYPE) return null;
  const state = COMMAND_BAR_DICTATED_STATES.find((s) => s === m.state);
  if (!state) return null;
  if (
    m.text !== undefined &&
    (state !== "idle" ||
      typeof m.text !== "string" ||
      m.text.length === 0 ||
      m.text.length > COMMAND_BAR_DICTATED_MAX)
  )
    return null;
  const reason = COMMAND_BAR_DICTATED_REASONS.find((r) => r === m.reason);
  if (m.reason !== undefined && (state !== "error" || !reason)) return null;
  return commandBarDictatedMessage(state, {
    text: m.text as string | undefined,
    reason,
  });
}

/**
 * A frame's item pick, or null: exactly the type and an `id` among the ones
 * the host sent in its last show (`sentIds`). A frame is stored code the host
 * does not trust: it can only ever name what it was offered.
 */
export function parseCommandBarItem(
  data: unknown,
  sentIds: ReadonlySet<string>
): FrameCommandBarItemMessage | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const m = data as Record<string, unknown>;
  if (m.type !== FRAME_COMMAND_BAR_ITEM_TYPE) return null;
  if (typeof m.id !== "string" || !sentIds.has(m.id)) return null;
  return { type: FRAME_COMMAND_BAR_ITEM_TYPE, id: m.id };
}
