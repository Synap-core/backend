/**
 * "Who can do what" — every holder of the pod against every area, and the
 * inverse question "who can [change] [Tasks]?" (Access in pod admin P4,
 * design 8a6437cb §4, variant 4A, founder approval of 29 Nov 2026).
 *
 * Both read the per-holder reading the pod already computes
 * (`resolveHolderAccess` → `AreaAccess` per area, `access.list`): nothing is
 * re-derived here, a cell IS that holder's area, with its level, its source
 * and the ceiling that holds it.
 *
 *   accessMatrix(holders) → groups of rows (computers with the agents they
 *                           host, agents, devices, apps, keys, members),
 *                           one cell per area;
 *   whoCan(holders, q)    → the holders whose level in the area (or in the
 *                           area a subject belongs to) reaches the asked
 *                           level, widest first.
 *
 * A subject's answer is the answer of its AREA: a holder that holds only
 * some of the area (`partial`) is listed with `partial: true` — it may or may
 * not reach that one subject, and the surface says "only some", never a yes.
 *
 * Pure: no I/O, no words (a surface words areas, levels and kinds).
 */

import {
  ACCESS_AREAS,
  areaOfSubject,
  levelAbove,
  type AccessAreaId,
  type AccessSource,
  type AreaLevel,
} from "./access-areas.js";
import type { HolderKind } from "./holder.js";
import type { Place } from "./reach.js";

/** One area of one holder, as the pod reads it (`AreaAccess`). */
export interface AccessMatrixArea {
  readonly area: AccessAreaId;
  readonly level: AreaLevel;
  readonly partial: boolean;
  readonly places: readonly Place[];
  readonly source: AccessSource | null;
  readonly clippedBy: {
    readonly source: AccessSource;
    readonly wanted: AreaLevel;
  } | null;
}

/** A holder's state, as its reading says it. */
export type AccessMatrixHolderState = "nothing" | "limited" | "full" | "ended";

/** One holder of the pod and its areas (one `access.list` entry). */
export interface AccessMatrixHolder {
  readonly kind: HolderKind;
  readonly id: string;
  readonly name: string;
  readonly state: AccessMatrixHolderState;
  readonly areas: readonly AccessMatrixArea[];
  /**
   * The computer above it: a hosted agent's host, a device's machine user.
   * null/absent = none.
   */
  readonly computerId?: string | null;
}

/** One cell: the holder's area, or `unread` when the holder had no reading of it. */
export type AccessMatrixCell =
  | (AccessMatrixArea & { readonly unread?: false })
  | {
      readonly area: AccessAreaId;
      readonly unread: true;
    };

export interface AccessMatrixRow {
  readonly holder: AccessMatrixHolder;
  /** 0 = a row of its group; 1 = an agent nested under its computer. */
  readonly depth: 0 | 1;
  /** The computer row it sits under (depth 1). */
  readonly parentId: string | null;
  readonly cells: Readonly<Record<AccessAreaId, AccessMatrixCell>>;
}

export interface AccessMatrixGroup {
  readonly kind: HolderKind;
  /** Holders of this kind (a nested agent counts in `agent`, not here). */
  readonly count: number;
  readonly rows: readonly AccessMatrixRow[];
}

export interface AccessMatrix {
  readonly areas: readonly AccessAreaId[];
  /** Only kinds that have a holder: an empty kind is absent (OMIT). */
  readonly groups: readonly AccessMatrixGroup[];
}

/** The order the groups read in: what acts on its own first, people last. */
export const MATRIX_HOLDER_ORDER: readonly HolderKind[] = [
  "computer",
  "agent",
  "device",
  "app",
  "key",
  "member",
];

const byName = (a: AccessMatrixHolder, b: AccessMatrixHolder) =>
  a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

function cellsOf(
  h: AccessMatrixHolder
): Record<AccessAreaId, AccessMatrixCell> {
  const out = {} as Record<AccessAreaId, AccessMatrixCell>;
  for (const a of ACCESS_AREAS) {
    const got = h.areas.find((x) => x.area === a.id);
    out[a.id] = got ? got : { area: a.id, unread: true };
  }
  return out;
}

const row = (
  holder: AccessMatrixHolder,
  depth: 0 | 1,
  parentId: string | null
): AccessMatrixRow => ({ holder, depth, parentId, cells: cellsOf(holder) });

/**
 * The matrix of holders × areas. A hosted agent sits under its computer
 * (when that computer is a holder here); an agent whose computer is not
 * listed stays in the agents' group. Rows are by name inside each group.
 */
export function accessMatrix(
  holders: readonly AccessMatrixHolder[]
): AccessMatrix {
  const computers = holders.filter((h) => h.kind === "computer").sort(byName);
  const computerIds = new Set(computers.map((c) => c.id));
  const hosted = (computerId: string) =>
    holders
      .filter(
        (h) => h.kind === "agent" && (h.computerId ?? null) === computerId
      )
      .sort(byName);
  const groups: AccessMatrixGroup[] = [];
  for (const kind of MATRIX_HOLDER_ORDER) {
    let rows: AccessMatrixRow[];
    let count: number;
    if (kind === "computer") {
      rows = computers.flatMap((c) => [
        row(c, 0, null),
        ...hosted(c.id).map((a) => row(a, 1, c.id)),
      ]);
      count = computers.length;
    } else if (kind === "agent") {
      const loose = holders
        .filter(
          (h) =>
            h.kind === "agent" &&
            !(h.computerId && computerIds.has(h.computerId))
        )
        .sort(byName);
      rows = loose.map((a) => row(a, 0, null));
      count = loose.length;
    } else {
      const of = holders.filter((h) => h.kind === kind).sort(byName);
      rows = of.map((h) => row(h, 0, null));
      count = of.length;
    }
    if (rows.length > 0) groups.push({ kind, count, rows });
  }
  return { areas: ACCESS_AREAS.map((a) => a.id), groups };
}

// ─── Who can … ? ─────────────────────────────────────────────────────────

/** The question: at least this level, in an area or in one subject's area. */
export type WhoCanQuery =
  | { readonly level: Exclude<AreaLevel, "none">; readonly area: AccessAreaId }
  | {
      readonly level: Exclude<AreaLevel, "none">;
      /** A subject or a kind-qualified one: `entity`, `entity.task`, `document`. */
      readonly subject: string;
    };

export interface WhoCanRow {
  readonly holder: AccessMatrixHolder;
  readonly level: AreaLevel;
  /** It holds only some of the area: it may not reach the asked subject. */
  readonly partial: boolean;
  readonly places: readonly Place[];
  readonly source: AccessSource | null;
}

/** The area a question asks about, or null (a subject no area names). */
export function whoCanArea(query: WhoCanQuery): AccessAreaId | null {
  if ("area" in query) return query.area;
  const root = query.subject.split(".")[0] ?? "";
  return areaOfSubject(root);
}

/**
 * Who can do it: every holder whose level in the area reaches the asked
 * level (an ended holder never can), widest level first, then the ones that
 * hold all of the area, then by name. A subject no area names: nobody.
 */
export function whoCan(
  holders: readonly AccessMatrixHolder[],
  query: WhoCanQuery
): WhoCanRow[] {
  const area = whoCanArea(query);
  if (area === null) return [];
  const out: WhoCanRow[] = [];
  for (const h of holders) {
    if (h.state === "ended") continue;
    const a = h.areas.find((x) => x.area === area);
    if (!a || levelAbove(query.level, a.level)) continue;
    out.push({
      holder: h,
      level: a.level,
      partial: a.partial,
      places: a.places,
      source: a.source,
    });
  }
  return out.sort(
    (x, y) =>
      (levelAbove(y.level, x.level)
        ? 1
        : levelAbove(x.level, y.level)
          ? -1
          : 0) ||
      Number(x.partial) - Number(y.partial) ||
      byName(x.holder, y.holder)
  );
}
