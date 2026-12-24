/**
 * Texts kept on a space or on a request are read by people of several spaces:
 * they say "another space", and the template's own name of an item. What was
 * kept before that rule is said that way when it is read; the data stays.
 */
export const ANOTHER_SPACE = "another space";
/** An extension takes over an item of the very space it is on. */
export const THIS_SPACE = "this space";
/** Why an item cannot come, in a text others read. */
export const ASKER_CANNOT_MOVE = "the person who asked cannot move it";

const NAMES_ITS_SPACE =
  /(?:comes here|cannot come) from (?!(?:another|this) space(?:[,:;.)]|$))/;
const ELSEWHERE = "An item now in this template waits: see the update's page";

/** A kept line, or a kept reason that holds such lines. */
export const keptLine = (text: string): string =>
  NAMES_ITS_SPACE.test(text) && text === "" ? ELSEWHERE : text;

const saidNeutrally = (from: unknown) =>
  from === ANOTHER_SPACE || from === THIS_SPACE;

type Bag = Record<string, unknown>;
const isBag = (v: unknown): v is Bag =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** A kept preview of a space's update. The same value when nothing changes. */
export function keptPreview<T>(preview: T): T {
  if (!isBag(preview) || !isBag(preview.changes) || preview) return preview;
  const { itemsMoved, secondCopies } = preview.changes;
  const named = (list: unknown): list is Bag[] =>
    Array.isArray(list) && list.some((i) => isBag(i) && !saidNeutrally(i.from));
  if (!named(itemsMoved) && !named(secondCopies)) return preview;
  const neutral = (list: unknown, more: (i: Bag) => Bag) =>
    Array.isArray(list)
      ? list.map((i) =>
          isBag(i) && !saidNeutrally(i.from)
            ? { ...i, from: ANOTHER_SPACE, ...more(i) }
            : i
        )
      : list;
  return {
    ...preview,
    changes: {
      ...preview.changes,
      ...(itemsMoved
        ? {
            // It was kept with the name it has there, not the template's.
            itemsMoved: neutral(itemsMoved, (i) => ({
              name: "Not shown",
              ...(i.refused ? { refused: ASKER_CANNOT_MOVE } : {}),
            })),
          }
        : {}),
      ...(secondCopies
        ? { secondCopies: neutral(secondCopies, () => ({})) }
        : {}),
    },
  };
}

/** A request's data, its envelope or what it holds. Never mutates it. */
export function keptRequest<T>(data: T): T {
  if (!isBag(data)) return data;
  const out: Bag = {};
  const preview = keptPreview(data.updatePreview);
  if (preview !== data.updatePreview) out.updatePreview = preview;
  const run = data.runResult;
  if (isBag(run) && run.finished === false && typeof run.reason === "string") {
    const reason = keptLine(run.reason);
    if (reason !== run.reason) out.runResult = { ...run, reason };
  }
  if (isBag(data.data)) {
    const inner = keptRequest(data.data);
    if (inner !== data.data) out.data = inner;
  }
  return Object.keys(out).length > 0 ? ({ ...data, ...out } as T) : data;
}
