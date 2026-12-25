/**
 * The records in a board's stored JSON body. A body with valid records OPENS;
 * what else is in it is left out, and named to the caller. One with no record
 * is an empty board only in the forms a board is saved in; anything else
 * throws, with the reason, and is a failed read: a board opened empty because
 * its file was damaged is one stroke away from replacing that file.
 *
 *   `{}`                         a new board;
 *   `{ store: records, … }`      a saved one. `store: {}` is an emptied board;
 *   `{ store: { store: records, schema }, … }`
 *                                tldraw's snapshot saved where its records go;
 *                                a room then kept what was drawn beside it, so
 *                                both are read and the outer record wins;
 *   records, bare                also beside `elements`;
 *   `{ category: "canvas", … }`  the content door's body, sent no records.
 */
type Records = Record<string, unknown>;

export interface StoredBoardBody {
  records: Records;
  /** The names of what the body holds and the board does not read. */
  ignored: string[];
}

const isObject = (v: unknown): v is Records =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The content door never checked a record, so one under a tldraw id
 * (`shape:…`) counts without its `typeName` too.
 */
export const isBoardRecord = (key: string, v: unknown): boolean =>
  isObject(v) && (typeof v.typeName === "string" || /^[a-z_]+:./.test(key));

/** What the doors store beside the records; no board ever read it. */
const BESIDE = new Set(["version", "category", "embeddedEntities"]);

function readMap(map: Records): StoredBoardBody {
  const outer: Records = {};
  const ignored: string[] = [];
  let inner: Records = {};
  const nested = "store" in map;
  for (const [key, v] of Object.entries(map)) {
    if (isBoardRecord(key, v)) outer[key] = v;
    else if (key === "store") {
      const read = isObject(v) ? readMap(v) : null;
      if (read) {
        inner = read.records;
        ignored.push(...read.ignored);
      } else ignored.push(key);
    } else if (key === "elements" && Array.isArray(v)) {
      if (v.length > 0) ignored.push(key);
    } else if (v !== null && !BESIDE.has(key) && !(nested && key === "schema"))
      ignored.push(key);
  }
  // Two stores in one body: what the outer one replaces is left out.
  for (const key of Object.keys(outer))
    if (
      key in inner &&
      JSON.stringify(inner[key]) !== JSON.stringify(outer[key])
    )
      ignored.push(key);
  return { records: { ...inner, ...outer }, ignored };
}

export function readStoredBoardBody(body: unknown): StoredBoardBody {
  const refused = (why: string) =>
    new Error(`the stored body is not a board: ${why}`);
  if (!isObject(body)) throw refused("it is not an object");
  const read = readMap(body);
  if (Object.keys(read.records).length > 0) return read;
  if (read.ignored.length > 0)
    throw refused(
      `it holds no record, but ${JSON.stringify(read.ignored.slice(0, 5).map((key) => key.slice(0, 40)))}`
    );
  const { store } = body;
  const empty =
    Object.keys(body).length === 0 ||
    body.category === "canvas" ||
    (isObject(store) && !("store" in store));
  if (!empty) throw refused("it holds no record and is no empty board");
  return read;
}
