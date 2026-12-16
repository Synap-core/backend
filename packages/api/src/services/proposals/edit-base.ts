/**
 * The base of a governed edit: what each field it touches held when the edit
 * was proposed. An approval applies the edit only if every one of those fields
 * still holds that value; otherwise it is refused and nothing is written. This
 * is the rule `entity/update` already follows (`previousData`,
 * `entityFieldsChangedSinceFiled`), for the objects whose approvals replayed a
 * stored body last-write-wins: approving two edits of one skill erased the
 * first (finding 3e98af1b), a later playbook version dropped an approved stage
 * edit (4f3db0c9).
 *
 * The base stores a fingerprint per field, not the value, so a long skill body
 * does not ride twice in the proposal row. An edit that touches field A is not
 * refused because field B changed meanwhile: only the fields it writes count.
 */
import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { stableStringify } from "../../utils/stable-stringify.js";

/** Field path → fingerprint of the value it held. `a.b` reads one level into a JSON column. */
export type EditBase = Record<string, string>;

/** A short fingerprint of a value; absent and `null` fingerprint the same. */
export function valueFingerprint(value: unknown): string {
  return createHash("sha256")
    .update(stableStringify(value ?? null))
    .digest("hex")
    .slice(0, 16);
}

function readPath(row: Record<string, unknown>, path: string): unknown {
  const dot = path.indexOf(".");
  if (dot < 0) return row[path];
  const bag = row[path.slice(0, dot)];
  return bag && typeof bag === "object"
    ? (bag as Record<string, unknown>)[path.slice(dot + 1)]
    : undefined;
}

/** The base of an edit that writes `paths` of `row`, as `row` stands now. */
export function editBaseOf(
  row: Record<string, unknown>,
  paths: readonly string[]
): EditBase {
  const base: EditBase = {};
  for (const path of paths) base[path] = valueFingerprint(readPath(row, path));
  return base;
}

/** The fields of `base` that `row` no longer holds, or `[]`. */
export function fieldsChangedSinceBase(
  row: Record<string, unknown>,
  base: EditBase
): string[] {
  return Object.entries(base)
    .filter(([path, was]) => valueFingerprint(readPath(row, path)) !== was)
    .map(([path]) => path);
}

/**
 * Refuse the write when a field the edit touches changed since its base.
 * Same answer as a stale `entity/update` approval: CONFLICT, nothing written.
 */
export function assertUnchangedSinceBase(
  noun: string,
  row: Record<string, unknown>,
  base: EditBase
): void {
  const changed = fieldsChangedSinceBase(row, base);
  if (changed.length > 0) {
    throw new TRPCError({
      code: "CONFLICT",
      message: `STALE_REVISION: this ${noun} changed since the edit was proposed (${changed.join(", ")}). Not overwritten: ask for the change again against the current version.`,
    });
  }
}

/** Zod-free shape check for a stored base (a proposal payload is untyped JSON). */
export function isEditBase(value: unknown): value is EditBase {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.values(value as Record<string, unknown>).every(
      (v) => typeof v === "string"
    )
  );
}

// ── Stage lists (playbooks) ────────────────────────────────────────────────
//
// A playbook's `stages` is ONE column holding a list keyed by stage `key`; an
// edit of one stage replays the WHOLE list it was proposed with. Judged as one
// field, two approved edits of two different stages would refuse the second
// for nothing. So a stage list's base is kept per stage (`stages@<key>`) plus
// its key order (`stages@order`, the key list itself as JSON), and the
// approval merges: the stages the edit changed, added or removed are applied
// onto the CURRENT list, each only if it still holds its base; every other
// stage keeps its current value (finding 4f3db0c9).

type Stage = Record<string, unknown>;

const STAGE_PREFIX = "stages@";
const STAGE_ORDER = "stages@order";

const stageKeyOf = (s: unknown): string | null =>
  !!s && typeof s === "object" && typeof (s as Stage).key === "string"
    ? ((s as Stage).key as string)
    : null;

function keyedStages(list: unknown): Map<string, Stage> {
  const map = new Map<string, Stage>();
  for (const s of Array.isArray(list) ? list : []) {
    const key = stageKeyOf(s);
    if (key) map.set(key, s as Stage);
  }
  return map;
}

/** The per-stage base of a stage list, as it stands now. */
export function stagesEditBase(stages: unknown): EditBase {
  const keyed = keyedStages(stages);
  const base: EditBase = {
    [STAGE_ORDER]: JSON.stringify([...keyed.keys()]),
  };
  for (const [key, stage] of keyed) {
    base[`${STAGE_PREFIX}${key}`] = valueFingerprint(stage);
  }
  return base;
}

/** True when `base` holds a per-stage base (`stagesEditBase`). */
export function hasStagesBase(base: EditBase): boolean {
  return STAGE_ORDER in base;
}

/** `base` without its per-stage entries: the plain fields it covers. */
export function withoutStagesBase(base: EditBase): EditBase {
  return Object.fromEntries(
    Object.entries(base).filter(([k]) => !k.startsWith(STAGE_PREFIX))
  );
}

/**
 * Apply the stage list an edit was proposed with (`proposed`) onto the
 * `current` list, given the list's base at filing. Returns the merged list, or
 * the stages that changed since the base among those the edit touches.
 */
export function mergeStagesOnBase(
  current: unknown,
  proposed: unknown,
  base: EditBase
): { ok: true; stages: Stage[] } | { ok: false; changed: string[] } {
  const baseOrder = JSON.parse(base[STAGE_ORDER] ?? "[]") as string[];
  const baseFp = (key: string) => base[`${STAGE_PREFIX}${key}`];
  const cur = keyedStages(current);
  const prop = keyedStages(proposed);
  // A stage with no key (or a repeated one) cannot be merged by key: refuse
  // rather than drop it.
  const length = (list: unknown) => (Array.isArray(list) ? list.length : 0);
  if (cur.size !== length(current) || prop.size !== length(proposed)) {
    return { ok: false, changed: ["stages"] };
  }
  const propOrder = [...prop.keys()];
  const curOrder = [...cur.keys()];

  const removed = baseOrder.filter((k) => !prop.has(k));
  const added = propOrder.filter((k) => baseFp(k) === undefined);
  const edited = propOrder.filter(
    (k) =>
      baseFp(k) !== undefined && valueFingerprint(prop.get(k)) !== baseFp(k)
  );
  const kept = baseOrder.filter((k) => prop.has(k));
  const reordered =
    JSON.stringify(propOrder.filter((k) => baseFp(k) !== undefined)) !==
    JSON.stringify(kept);

  const changed: string[] = [];
  for (const key of [...edited, ...removed]) {
    const now = cur.get(key);
    if (!now || valueFingerprint(now) !== baseFp(key)) {
      changed.push(`stages.${key}`);
    }
  }
  for (const key of added) {
    if (cur.has(key)) changed.push(`stages.${key}`);
  }
  if (reordered && JSON.stringify(curOrder) !== JSON.stringify(baseOrder)) {
    changed.push("stages order");
  }
  if (changed.length > 0) return { ok: false, changed };

  const take = (key: string): Stage =>
    edited.includes(key) || added.includes(key)
      ? prop.get(key)!
      : cur.get(key)!;

  // A reordering edit: the current list is the base list (checked above), so
  // the proposed order is laid out with each stage's current value.
  if (reordered) return { ok: true, stages: propOrder.map(take) };

  // Otherwise: the current list (its own order, other people's stages kept),
  // with the removed stages dropped, the edited ones replaced, and each added
  // stage inserted after the stage it follows in the proposed list.
  const out: string[] = curOrder.filter((k) => !removed.includes(k));
  for (const key of added) {
    const at = propOrder.indexOf(key);
    const before = propOrder
      .slice(0, at)
      .reverse()
      .find((k) => out.includes(k));
    out.splice(before === undefined ? 0 : out.indexOf(before) + 1, 0, key);
  }
  return { ok: true, stages: out.map(take) };
}

// ── JSON bags (workspace settings) ─────────────────────────────────────────
//
// A settings bag is written whole (REPLACE), so a proposal filed on an older
// snapshot reverted every key changed since. Its base is kept per top-level
// key (`<prefix>.<key>`, every key of the bag and of the edit at filing); the
// approval writes only the keys the edit changed, onto the CURRENT bag, each
// only if it still holds its base.

/** The per-key base of `bag` for `keys`, under `prefix`. */
export function bagEditBase(
  prefix: string,
  bag: unknown,
  keys: Iterable<string>
): EditBase {
  const row = { [prefix]: bag };
  return editBaseOf(
    row,
    [...new Set(keys)].map((k) => `${prefix}.${k}`)
  );
}

/** `base` split into the entries under `prefix` and the rest. */
export function splitBase(
  base: EditBase,
  prefix: string
): { bag: EditBase; rest: EditBase } {
  const bag: EditBase = {};
  const rest: EditBase = {};
  for (const [k, v] of Object.entries(base)) {
    if (k.startsWith(`${prefix}.`)) bag[k] = v;
    else rest[k] = v;
  }
  return { bag, rest };
}

/**
 * Apply the keys of `proposed` that differ from their base onto `current`
 * (a key absent from `proposed` is removed). Refuses with the keys that
 * changed since the base among those the edit changes.
 */
export function mergeBagOnBase(
  prefix: string,
  current: unknown,
  proposed: unknown,
  bagBase: EditBase
):
  | { ok: true; bag: Record<string, unknown> }
  | { ok: false; changed: string[] } {
  const cur = (current && typeof current === "object" ? current : {}) as Record<
    string,
    unknown
  >;
  const prop = (
    proposed && typeof proposed === "object" ? proposed : {}
  ) as Record<string, unknown>;
  const out: Record<string, unknown> = { ...cur };
  const changed: string[] = [];
  for (const [path, was] of Object.entries(bagBase)) {
    const key = path.slice(prefix.length + 1);
    if (valueFingerprint(prop[key]) === was) continue; // not edited
    if (valueFingerprint(cur[key]) !== was) {
      changed.push(path);
      continue;
    }
    if (key in prop && prop[key] !== undefined) out[key] = prop[key];
    else delete out[key];
  }
  return changed.length > 0 ? { ok: false, changed } : { ok: true, bag: out };
}
