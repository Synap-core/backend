/**
 * The records in a board's stored JSON body. What a board may look like is
 * NAMED here; anything else throws and is a failed read: a board opened empty
 * because its file was damaged is one stroke away from replacing that file.
 *
 *   `{}`                         a new board (the default board, `views.create`);
 *   `{ store: records, … }`      a saved one. `store: {}` is an emptied board
 *                                (the place door removed its last shape);
 *   `{ store: { store: records, schema } }`
 *                                tldraw's snapshot saved where its records go;
 *   records, bare                the first boards, also beside `elements`;
 *   `{ category: "canvas", … }`  the content door's body, sent no records.
 */
type Records = Record<string, unknown>;

const isObject = (v: unknown): v is Records =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isRecord = (v: unknown): boolean =>
  isObject(v) && typeof v.typeName === "string";

/** What the content door stores beside the records (`ViewContentSchema`). */
const BESIDE = new Set(["version", "category", "elements", "embeddedEntities"]);

/** `v`'s records when it holds some and nothing else (an old null is skipped). */
function recordsOnly(v: unknown): Records | null {
  if (!isObject(v)) return null;
  const present = Object.entries(v).filter(([, r]) => r !== null);
  return present.length > 0 && present.every(([, r]) => isRecord(r))
    ? Object.fromEntries(present)
    : null;
}

export function storedBoardRecords(body: unknown): Records {
  const refused = () => new Error("the stored body is not a board");
  if (!isObject(body)) throw refused();
  if ("store" in body) {
    const { store } = body;
    if (!isObject(store)) throw refused();
    if (Object.keys(store).length === 0) return {};
    const snapshot = Object.keys(store).every(
      (key) => key === "store" || key === "schema"
    );
    const records = recordsOnly(snapshot ? store.store : store);
    if (!records) throw refused();
    return records;
  }
  if (Object.keys(body).length === 0) return {};
  const rest = Object.fromEntries(
    Object.entries(body).filter(([key]) => !BESIDE.has(key))
  );
  const records = recordsOnly(rest);
  if (records) return records;
  const { elements } = body;
  if (
    Object.keys(rest).length === 0 &&
    body.category === "canvas" &&
    (elements === undefined ||
      (Array.isArray(elements) && elements.length === 0))
  )
    return {};
  throw refused();
}
