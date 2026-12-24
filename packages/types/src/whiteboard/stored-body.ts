/**
 * The records in a board's stored JSON body. What a board may look like is
 * NAMED here, from everything that ever wrote one; anything else throws, with
 * the reason, and is a failed read: a board opened empty because its file was
 * damaged is one stroke away from replacing that file.
 *
 *   `{}`                         a new board;
 *   `{ store: records, … }`      a saved one. `store: {}` is an emptied board
 *                                (the place door removed its last shape);
 *   `{ store: { store: records, schema } }`
 *                                tldraw's snapshot saved where its records go;
 *   records, bare                also beside `elements`;
 *   `{ category: "canvas", … }`  the content door's body, sent no records.
 */
type Records = Record<string, unknown>;

const isObject = (v: unknown): v is Records =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** What the content door stores beside the records (`ViewContentSchema`). */
const BESIDE = new Set(["version", "category", "elements", "embeddedEntities"]);

const refused = (why: string) =>
  new Error(`the stored body is not a board: ${why}`);
const named = (keys: string[]) =>
  JSON.stringify(keys.slice(0, 5).map((key) => key.slice(0, 40)));

/**
 * `map` when it holds records and nothing else (an old null is skipped). The
 * content door never checked a record, so one under a tldraw id (`shape:…`)
 * counts without its `typeName` too.
 */
function recordsOnly(map: Records, where: string): Records {
  const present = Object.entries(map).filter(([, v]) => v !== null);
  const others = present.filter(
    ([key, v]) =>
      !isObject(v) ||
      (typeof v.typeName !== "string" && !/^[a-z_]+:./.test(key))
  );
  if (others.length > 0)
    throw refused(
      `${where} holds more than records: ${named(others.map(([key]) => key))}`
    );
  if (present.length === 0) throw refused(`${where} holds no record`);
  return Object.fromEntries(present);
}

export function storedBoardRecords(body: unknown): Records {
  if (!isObject(body)) throw refused("it is not an object");
  if ("store" in body) {
    const { store } = body;
    if (!isObject(store)) throw refused("its store is not an object");
    if (Object.keys(store).length === 0) return {};
    const snapshot =
      isObject(store.store) &&
      Object.keys(store).every((key) => key === "store" || key === "schema");
    return snapshot
      ? recordsOnly(store.store as Records, "the snapshot in its store")
      : recordsOnly(store, "its store");
  }
  if (Object.keys(body).length === 0) return {};
  const rest = Object.fromEntries(
    Object.entries(body).filter(([key]) => !BESIDE.has(key))
  );
  if (Object.keys(rest).length > 0) return recordsOnly(rest, "it");
  if (body.category !== "canvas")
    throw refused(`it holds no record, only ${named(Object.keys(body))}`);
  if (Array.isArray(body.elements) && body.elements.length > 0)
    throw refused("it holds an old list of elements and no record");
  return {};
}
