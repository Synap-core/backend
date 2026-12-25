/**
 * A board's content as references: what a placed thing IS (its id), and none
 * of what its own record answers. Its name and fields are read by id, by each
 * reader for themselves.
 *
 *   entityCard  title, properties, status, updatedAt, brandMeta go;
 *   view        title, viewType go; a board's card (boardCard) the same;
 *   cell        with an instance, title and settings go (its page's id stays,
 *               and a web page's address); with none, the title goes only when
 *               the settings name a record;
 *   artboard    a slide holding the very name its page still stores takes its
 *               default name.
 *
 * What a person wrote, or may have written, stays: a sticky, a text, a label, a
 * section, an artboard's title nothing proves to be a copy, and a card not
 * created yet (`pending-…`), whose title is being typed. A save stores this:
 * what goes here is lost. synap-app holds the same rule for what it writes
 * (`whiteboard/shapes/board-reference.ts`); both are held to ONE set of cases,
 * `references.cases.json`, the same file in the two repos.
 */
import {
  BOARD_SHAPE_TYPES,
  HTML_CELL_KEY,
  URL_CELL_KEY,
  artboardProps,
} from "./records.js";

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** A cell's settings, stored as JSON text (an old one as an object). */
function settingsOf(cellProps: unknown): Rec {
  let given = cellProps;
  if (typeof given === "string") {
    try {
      given = JSON.parse(given);
    } catch {
      given = null;
    }
  }
  return isRec(given) ? given : {};
}

/** Whether a cell's settings name a record (`documentId`, `viewId`, …): its title is that record's. */
const namesRecord = (cellProps: unknown): boolean =>
  Object.entries(settingsOf(cellProps)).some(
    ([key, v]) => /Id$/.test(key) && typeof v === "string" && v !== ""
  );

/**
 * What a cell shape carries beside its instance: its page's id, when it has
 * one, and where a web page is (an http(s) address names nothing in the pod,
 * and an app that reads no cell opens it from here).
 */
export function cellReference(cellProps: unknown, cellKey: unknown): string {
  const { sourceDocumentId: id, url } = settingsOf(cellProps);
  return JSON.stringify({
    ...(typeof id === "string" && UUID.test(id)
      ? { sourceDocumentId: id }
      : {}),
    ...(cellKey === URL_CELL_KEY &&
    typeof url === "string" &&
    /^https?:\/\//i.test(url)
      ? { url }
      : {}),
  });
}

const without = (props: Rec, keys: readonly string[]): Rec =>
  Object.fromEntries(Object.entries(props).filter(([k]) => !keys.includes(k)));

const CARD_COPIES = ["title", "properties", "status", "updatedAt", "brandMeta"];

const VIEW_COPIES = ["title", "viewType", "brandMeta"];

/** One stored record as a reference; any other record is returned as it is. */
export function boardRecordReference<T>(record: T): T {
  if (!isRec(record) || !isRec(record.props)) return record;
  const { props } = record;
  if (record.type === BOARD_SHAPE_TYPES.entityCard) {
    // Not created yet: the title is what the person is typing.
    if (String(props.entityId ?? "").startsWith("pending-")) return record;
    return { ...record, props: without(props, CARD_COPIES) } as T;
  }
  if (
    record.type === BOARD_SHAPE_TYPES.view ||
    record.type === BOARD_SHAPE_TYPES.boardCard
  )
    return {
      ...record,
      props: without(props, VIEW_COPIES),
    } as T;
  if (record.type === BOARD_SHAPE_TYPES.cell) {
    // A cell with no instance and no record has no other home for its title.
    if (!props.cellInstanceId && !namesRecord(props.cellProps)) return record;
    const rest = without(props, VIEW_COPIES);
    if (rest.cellInstanceId)
      rest.cellProps = cellReference(rest.cellProps, rest.cellKey);
    return { ...record, props: rest } as T;
  }
  return record;
}

/**
 * A slide holding the very name its page still stores. A page that stores none
 * proves nothing: the slide's title may be a person's.
 */
function namedAfterItsPage(artboard: Rec, children: readonly Rec[]): boolean {
  const title = isRec(artboard.props) ? artboard.props.title : undefined;
  if (typeof title !== "string" || !title) return false;
  return children.some(
    ({ type, props }) =>
      type === BOARD_SHAPE_TYPES.cell &&
      isRec(props) &&
      props.cellKey === HTML_CELL_KEY &&
      !!props.cellInstanceId &&
      props.title === title
  );
}

function defaultArtboardTitle(props: Rec): string {
  const { presetId, pageIndex } = props;
  return String(
    artboardProps({
      presetId: String(presetId),
      pageIndex: typeof pageIndex === "number" ? pageIndex : 1,
    }).title
  );
}

/** Every record of a board (id → record) as a reference. */
export function boardReferences<T extends Record<string, unknown>>(
  records: T
): T {
  const children = new Map<string, Rec[]>();
  for (const r of Object.values(records)) {
    if (!isRec(r) || typeof r.parentId !== "string") continue;
    const siblings = children.get(r.parentId);
    if (siblings) siblings.push(r);
    else children.set(r.parentId, [r]);
  }
  return Object.fromEntries(
    Object.entries(records).map(([id, r]) => {
      if (
        isRec(r) &&
        r.type === BOARD_SHAPE_TYPES.artboard &&
        isRec(r.props) &&
        namedAfterItsPage(r, children.get(id) ?? [])
      )
        return [
          id,
          { ...r, props: { ...r.props, title: defaultArtboardTitle(r.props) } },
        ];
      return [id, boardRecordReference(r)];
    })
  ) as T;
}

/**
 * A board's whole content (`{ store }` with whatever sits beside it, or the
 * bare records) as references. Anything else holds no board: `{}`. An old
 * list beside the records (`elements`) is read by nothing and held to no rule:
 * it is neither served nor stored.
 */
export function boardContentReferences(stored: unknown): Rec {
  if (!isRec(stored)) return {};
  const { elements: _unread, ...content } = stored;
  if (isRec(content.store)) {
    // An older body nests the records once more (`store.store`), and may hold
    // what was drawn since beside them.
    const { store: nested, ...outer } = content.store;
    return {
      ...content,
      store: isRec(nested)
        ? { ...boardReferences(outer), store: boardReferences(nested) }
        : boardReferences(content.store),
    };
  }
  return boardReferences(content);
}

/** The same over a body as it is stored: its JSON text. Unreadable: `{}`. */
export function boardBodyReferences(body: string): string {
  try {
    return JSON.stringify(boardContentReferences(JSON.parse(body)));
  } catch {
    // Legacy editor state (`yjs:`) or damage: never handed out as it is.
    return "{}";
  }
}

/** Whether a stored body still holds what `boardBodyReferences` takes out. */
export function boardBodyHoldsCopies(body: string): boolean {
  if (!body.trim()) return false;
  try {
    const content: unknown = JSON.parse(body);
    return (
      JSON.stringify(boardContentReferences(content)) !==
      JSON.stringify(content)
    );
  } catch {
    // Legacy editor state (`yjs:`) or damage: a rewrite would lose it.
    return true;
  }
}

/** What people wrote on a board, for search: never a placed thing's name. */
export function boardWrittenText(body: string): string {
  let records: Rec;
  try {
    const content = boardContentReferences(JSON.parse(body));
    const store = isRec(content.store) ? content.store : content;
    records = isRec(store.store) ? store.store : store;
  } catch {
    return "";
  }
  const out: string[] = [];
  for (const r of Object.values(records)) {
    if (!isRec(r) || !isRec(r.props)) continue;
    const { props } = r;
    if (r.type === BOARD_SHAPE_TYPES.entityCard) continue;
    if (r.type === BOARD_SHAPE_TYPES.view || r.type === BOARD_SHAPE_TYPES.cell)
      continue;
    for (const key of ["name", "title", "content", "text"]) {
      const v = props[key];
      if (typeof v === "string" && v.trim()) out.push(v.trim());
    }
  }
  return out.join("\n");
}
