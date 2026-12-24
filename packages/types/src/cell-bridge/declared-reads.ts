/**
 * DECLARED reads (and writes) of one surface: what a cell type or an HTML
 * page says it will ask its host for. The global tables stay the CEILING
 * (`CELL_BRIDGE_READ_OPS`, `CELL_BRIDGE_WRITE_OPS`): a declaration is a
 * subset of them, never a widening.
 *
 * Stored on the surface (`widget_definitions.reads` / `.writes` for a cell
 * type, `documents.metadata.reads` for an HTML page) and checked by the
 * SERVER on its one frame read door (`surfaces.frameRead`, Hub
 * `POST /frame/read`): a read outside the declaration is refused there
 * (`FRAME_READ_UNDECLARED`), whatever the host did.
 *
 *   - `null` / absent: the surface declares nothing. A CELL that declares
 *     nothing reads nothing (every read refused, logged `declared: false`):
 *     each cell write stores a declaration (`readsNamedInSource` when the
 *     writer states none), so NULL is only a row written before that. An
 *     HTML PAGE that declares nothing is still answered every ceiling op
 *     (finding 39e50788, to be closed the same way).
 *   - `[]`: it declares that it reads nothing. Every read is refused.
 *   - An entry `{ op, params? }`: the op is allowed. Each NAMED param must
 *     hold exactly that value (`"*"` = any value, or none); a param the entry
 *     does not name is free within the ceiling (`limit`, `offset` ...).
 *
 * Pure and dependency-free, like the rest of this leaf.
 */

import {
  CELL_BRIDGE_LIST_PARAMS,
  CELL_BRIDGE_READ_OPS,
  cellBridgeListKeys,
  isCellBridgeReadOp,
  type CellBridgeParamValue,
  type CellBridgeReadOp,
} from "./read-ops.js";
import {
  CELL_BRIDGE_PERSON_WRITE_OPS,
  isCellBridgeWriteOp,
  type CellBridgeWriteOp,
} from "./write-ops.js";
import {
  CELL_BRIDGE_LIVE_OP_NAMES,
  isCellBridgeLiveOp,
  type CellBridgeLiveOp,
} from "./live-room.js";

/** A declared param value meaning "any value of this param". */
export const CELL_BRIDGE_ANY_VALUE = "*" as const;

/** One declared read: an op of the ceiling, optionally pinned params. */
export interface CellBridgeDeclaredRead {
  op: CellBridgeReadOp;
  /** Param name (of the op's own list) → exact value, or `"*"`. */
  params?: Partial<Record<string, string | typeof CELL_BRIDGE_ANY_VALUE>>;
}

export type CellBridgeDeclaredReads = CellBridgeDeclaredRead[];

/**
 * One declared write: an op of the write ceiling, or (frame contract v6) a
 * LIVE op (`live-room.ts`: `document.room`), which only the renderer-bundle
 * install may declare (`parseDeclaredWrites` with `liveOps`).
 */
export interface CellBridgeDeclaredWrite {
  op: CellBridgeWriteOp | CellBridgeLiveOp;
}

export type CellBridgeDeclaredWrites = CellBridgeDeclaredWrite[];

/** The most entries one declaration may hold. */
export const CELL_BRIDGE_DECLARED_MAX = 50;

/**
 * The most reads a RENDERER BUNDLE's cells declare: the size of the read
 * ceiling (`CELL_BRIDGE_READ_OPS`), derived, never a literal. A bundle's
 * declaration is the set of read ops its cells and kit call
 * (`bundleDeclaredReads`: each op once, each checked against the ceiling),
 * so it can never hold more than the ceiling does; the 50 of
 * `CELL_BRIDGE_DECLARED_MAX` bounds a declaration a person or an agent
 * writes by hand (finding cc552a04: Synap's own bundle reached 62 read ops
 * and every pod refused it). Only the renderer-bundle install passes it
 * (`DefineCellInput.bundleReads`), and the frame read door reads a stored
 * declaration with it (`storedDeclaredReads`): every hand-written one was
 * already held to 50 when it was written.
 */
export const RENDERER_BUNDLE_DECLARED_READS_MAX =
  Object.keys(CELL_BRIDGE_READ_OPS).length;

/** Machine code of a read the server refuses because it was not declared. */
export const FRAME_READ_UNDECLARED = "FRAME_READ_UNDECLARED" as const;

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/**
 * A caller's declared reads, checked against the ceiling: every op in
 * `CELL_BRIDGE_READ_OPS`, every param in that op's list, every value a
 * non-empty string of at most 200 characters (or `"*"`), and at most `max`
 * entries (`CELL_BRIDGE_DECLARED_MAX` by default; a renderer bundle's
 * install passes `RENDERER_BUNDLE_DECLARED_READS_MAX`). The first problem is
 * the error; nothing is dropped silently.
 */
export function parseDeclaredReads(
  raw: unknown,
  options: { max?: number } = {}
): Parsed<CellBridgeDeclaredReads> {
  const max = options.max ?? CELL_BRIDGE_DECLARED_MAX;
  if (!Array.isArray(raw)) {
    return { ok: false, error: "`reads` must be a list of { op, params? }." };
  }
  if (raw.length > max) {
    return {
      ok: false,
      error: `\`reads\` holds at most ${max} entries.`,
    };
  }
  const out: CellBridgeDeclaredReads = [];
  for (const [i, entry] of raw.entries()) {
    if (!isPlainObject(entry)) {
      return { ok: false, error: `reads[${i}] must be { op, params? }.` };
    }
    const op = entry.op;
    if (!isCellBridgeReadOp(op)) {
      return {
        ok: false,
        error: `reads[${i}].op ${JSON.stringify(op)} is not a frame read (one of ${Object.keys(CELL_BRIDGE_READ_OPS).join(", ")}).`,
      };
    }
    if (entry.params === undefined) {
      out.push({ op });
      continue;
    }
    if (!isPlainObject(entry.params)) {
      return {
        ok: false,
        error: `reads[${i}].params must be an object of param → value.`,
      };
    }
    const allowed = CELL_BRIDGE_READ_OPS[op] as readonly string[];
    const params: Record<string, string> = {};
    for (const [name, value] of Object.entries(entry.params)) {
      if (!allowed.includes(name)) {
        return {
          ok: false,
          error: `reads[${i}].params.${name} is not a param of "${op}" (${allowed.join(", ") || "it takes none"}).`,
        };
      }
      if (
        typeof value !== "string" ||
        value.length === 0 ||
        value.length > 200
      ) {
        return {
          ok: false,
          error: `reads[${i}].params.${name} must be a value (a string of 1 to 200 characters) or "*".`,
        };
      }
      params[name] = value;
    }
    out.push({ op, params });
  }
  return { ok: true, value: out };
}

/**
 * A caller's declared writes, checked against the write ceiling. A live op
 * (`document.room`) is refused unless `options.liveOps` is true: only the
 * renderer-bundle install passes it, for a bundle from source `synap`
 * (`FRAME_ROOM_SOURCE`, design 03ceae14 §2). Every other door (define,
 * update, a package's cell) refuses it.
 */
export function parseDeclaredWrites(
  raw: unknown,
  options: { liveOps?: boolean } = {}
): Parsed<CellBridgeDeclaredWrites> {
  if (!Array.isArray(raw)) {
    return { ok: false, error: "`writes` must be a list of { op }." };
  }
  if (raw.length > CELL_BRIDGE_DECLARED_MAX) {
    return {
      ok: false,
      error: `\`writes\` holds at most ${CELL_BRIDGE_DECLARED_MAX} entries.`,
    };
  }
  const out: CellBridgeDeclaredWrites = [];
  for (const [i, entry] of raw.entries()) {
    if (isPlainObject(entry) && isCellBridgeLiveOp(entry.op)) {
      if (!options.liveOps) {
        return {
          ok: false,
          error: `writes[${i}].op "${entry.op}" is declared only by a renderer bundle from Synap.`,
        };
      }
      out.push({ op: entry.op });
      continue;
    }
    if (!isPlainObject(entry) || !isCellBridgeWriteOp(entry.op)) {
      return {
        ok: false,
        error: `writes[${i}].op must be a frame write (create_entity, update_entity, delete_entity or create_relation${options.liveOps ? `, or ${[...CELL_BRIDGE_PERSON_WRITE_OPS, ...CELL_BRIDGE_LIVE_OP_NAMES].join(", ")}` : ""}).`,
      };
    }
    // A person-gesture op (`act`, frame contract 23) acts as the person at a
    // door with no view trust: like the live room, only a renderer bundle
    // from Synap declares it (the install refuses any other source).
    if (CELL_BRIDGE_PERSON_WRITE_OPS.has(entry.op) && !options.liveOps) {
      return {
        ok: false,
        error: `writes[${i}].op "${entry.op}" is declared only by a renderer bundle from Synap.`,
      };
    }
    out.push({ op: entry.op });
  }
  return { ok: true, value: out };
}

/**
 * The declaration a surface STORES, as the door reads it: `null` when it
 * declares nothing (absent or null), else the parsed list. A stored value
 * that does not parse declares nothing ALLOWED: `[]` (every read refused),
 * never "undeclared".
 */
export function storedDeclaredReads(
  stored: unknown
): CellBridgeDeclaredReads | null {
  if (stored === null || stored === undefined) return null;
  // A stored list is read with the larger cap: a renderer bundle's cells are
  // stored with up to `RENDERER_BUNDLE_DECLARED_READS_MAX`, and every other
  // declaration was held to `CELL_BRIDGE_DECLARED_MAX` when it was written.
  const parsed = parseDeclaredReads(stored, {
    max: RENDERER_BUNDLE_DECLARED_READS_MAX,
  });
  return parsed.ok ? parsed.value : [];
}

/**
 * The bridge ops a frame's SOURCE names (`query("op"` / `mutate("op"`), each
 * once, first appearance first: what a reviewer is told a cell reads and
 * writes, and what a cell that states no `reads` is stored with
 * (`readsNamedInSource`). A text read: an op name built at run time is not
 * seen (that cell states its `reads`).
 */
export function cellBridgeOpsNamedIn(source: string): {
  reads: string[];
  writes: string[];
} {
  const reads: string[] = [];
  const writes: string[] = [];
  for (const m of source.matchAll(
    /\b(query|mutate)\(\s*(["'`])([\w.:-]+)\2/g
  )) {
    const list = m[1] === "query" ? reads : writes;
    if (!list.includes(m[3]!)) list.push(m[3]!);
  }
  return { reads, writes };
}

/**
 * The declaration of a cell whose writer states none: the frame reads its
 * source names that are in the ceiling, each once, sorted, no params. A
 * name outside the ceiling is dropped (the door would refuse it anyway);
 * `[]` when the source names none.
 */
export function readsNamedInSource(source: string): CellBridgeDeclaredReads {
  const ops = cellBridgeOpsNamedIn(source).reads.filter(isCellBridgeReadOp);
  return [...new Set(ops)].sort().map((op) => ({ op }));
}

/**
 * What a cell write that states no `reads` leaves on the row: the stored
 * declaration kept whole (its entries, their pinned params), plus each op
 * the new source names that it does not already name (the person writing,
 * or approving, the source is shown those ops: `cellBridgeOpsNamedIn`). A
 * row that declares nothing gets the source's ops. Never a NULL.
 */
export function withReadsNamedInSource(
  stored: unknown,
  source: string
): CellBridgeDeclaredReads {
  const kept = storedDeclaredReads(stored);
  const named = readsNamedInSource(source);
  if (kept === null) return named;
  const have = new Set(kept.map((entry) => entry.op));
  return [...kept, ...named.filter((entry) => !have.has(entry.op))];
}

/**
 * Is this read (its op and the params the host forwards, already narrowed by
 * `pickBridgeParams`) inside the declaration? An entry matches when its op is
 * the op and every param it names holds its value (`"*"`: anything, or
 * absent). Values compare as strings (`limit: 10` matches `"10"`). A list
 * param (`profileSlugs`, `playbookIds`) pinned to `"a,b"` allows any of
 * those keys: every key asked must be one the entry names.
 */
export function isReadDeclared(
  declared: readonly CellBridgeDeclaredRead[],
  op: CellBridgeReadOp,
  params: Readonly<Record<string, CellBridgeParamValue>>
): boolean {
  return declared.some((entry) => {
    if (entry.op !== op) return false;
    for (const [name, want] of Object.entries(entry.params ?? {})) {
      if (want === undefined || want === CELL_BRIDGE_ANY_VALUE) continue;
      const got = Object.prototype.hasOwnProperty.call(params, name)
        ? params[name]
        : undefined;
      if (got === undefined) return false;
      if (CELL_BRIDGE_LIST_PARAMS.has(name)) {
        const allowed = cellBridgeListKeys(want) ?? [];
        const asked = cellBridgeListKeys(got) ?? [];
        if (!asked.length || asked.some((k) => !allowed.includes(k))) {
          return false;
        }
        continue;
      }
      if (String(got) !== want) return false;
    }
    return true;
  });
}

/**
 * The reads a PUBLISHED page may carry onto the public web (surfaces review
 * D2 / M2, 27 Nov 2026): at publish, each declared read runs once and its
 * answer is frozen into the public page, so only reads of records a person
 * would show a stranger are publishable: entities, documents, views and
 * kinds. Work status (`sessions.*`, `attention.*`, `lifecycle.*`,
 * `lens.page`, `flow.of`), playbooks, projects and the graph never are.
 * The ONE allowlist: the publish door refuses the rest, and the review card
 * names what will be frozen public through it.
 */
export const CELL_BRIDGE_PUBLISHABLE_READ_OPS: ReadonlySet<CellBridgeReadOp> =
  new Set<CellBridgeReadOp>([
    "entities.list",
    "entities.get",
    "documents.get",
    "views.list",
    "views.get",
    "views.execute",
    "profiles.list",
    "profiles.get",
  ]);

/**
 * Why a declared read may NOT be published, or null when it may. Outside the
 * allowlist: refused. `entities.list` must name its kind (`profileSlug`,
 * pinned to one value) and may hold no `"*"` param: a list of every record
 * the publisher sees is never frozen public.
 */
export function publishedReadRefusal(
  entry: CellBridgeDeclaredRead
): string | null {
  if (!CELL_BRIDGE_PUBLISHABLE_READ_OPS.has(entry.op)) {
    return `"${entry.op}" is not a read a published page may carry: only entity, document, view and kind reads are published.`;
  }
  if (entry.op === "entities.list") {
    const params = entry.params ?? {};
    const kind = params.profileSlug;
    if (!kind || kind === CELL_BRIDGE_ANY_VALUE) {
      return 'A published page lists records of ONE kind: declare "entities.list" with a profileSlug value, not "*".';
    }
    if (Object.values(params).some((v) => v === CELL_BRIDGE_ANY_VALUE)) {
      return 'A published "entities.list" holds no "*" param: pin each param it names.';
    }
  }
  return null;
}

/** One declared read as words: `entities.list (profileSlug: deal)`. */
export function describeDeclaredRead(entry: CellBridgeDeclaredRead): string {
  const params = Object.entries(entry.params ?? {}).filter(
    ([, v]) => v !== undefined
  );
  return params.length === 0
    ? entry.op
    : `${entry.op} (${params.map(([k, v]) => `${k}: ${v}`).join(", ")})`;
}
