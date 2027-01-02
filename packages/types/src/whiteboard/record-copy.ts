/**
 * A record's card (`entityCard`) points at its record; each viewer's card
 * reads it on their own rights. What the board stores is handed to everyone
 * who can open it, so it holds no more of the record than what is drawn before
 * that read: its id, kind and title. Older boards, and older apps, also copied
 * its fields, state, date and the brand's voice guide: these functions take
 * the copies out, wherever a board is written, loaded or served.
 *
 * Nothing to take out: the SAME object comes back, so a caller writes nothing.
 */

import { BOARD_SHAPE_TYPES } from "./records.js";

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * What the board itself says on a card (where its request stands, and the
 * default every placer wrote); any other status is the record's.
 */
const BOARD_STATUSES: ReadonlySet<unknown> = new Set([
  "pending",
  "approved",
  "created",
  "active",
]);

/** One board record, without its copy of the record it shows. */
export function withoutRecordCopy<T>(record: T): T {
  if (
    !isRec(record) ||
    record.type !== BOARD_SHAPE_TYPES.entityCard ||
    !isRec(record.props)
  )
    return record;
  const { properties, status, updatedAt, brandMeta, ...drawn } = record.props;
  const ownStatus = status === undefined || BOARD_STATUSES.has(status);
  const clean =
    (properties === undefined ||
      (isRec(properties) && Object.keys(properties).length === 0)) &&
    ownStatus &&
    updatedAt === undefined &&
    (brandMeta === undefined || brandMeta === null);
  if (clean) return record;
  return {
    ...record,
    props: {
      ...drawn,
      // Kept, empty: older apps declare the prop as always there.
      properties: {},
      ...(ownStatus && status !== undefined ? { status } : {}),
    },
  } as T;
}

/**
 * A stored board body (or the records in it), without those copies. Every form
 * `readStoredBoardBody` reads: the records bare, under `store`, or nested.
 */
export function boardWithoutRecordCopies<T>(body: T): T {
  if (!isRec(body)) return body;
  let out: Rec | undefined;
  for (const [key, value] of Object.entries(body)) {
    const clean =
      key === "store"
        ? boardWithoutRecordCopies(value)
        : withoutRecordCopy(value);
    if (clean !== value) (out ??= { ...body })[key] = clean;
  }
  return (out ?? body) as T;
}

/** The same for a body still as JSON text; null when it is not JSON. */
export function boardTextWithoutRecordCopies(text: string): string | null {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  const clean = boardWithoutRecordCopies(body);
  return clean === body ? text : JSON.stringify(clean);
}
