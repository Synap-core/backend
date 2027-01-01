/**
 * A graph that STOPPED part-way, or a capture that filed PART of itself, read
 * from the pod's own record of it (one model for every surface, wave 7 slice
 * 6a: pod admin's `FailedApproval`, the desktop and the phone draw it).
 *
 * When a capture graph's op throws, what landed before it stays (outside a
 * plan there is no rollback); a capture applies what it can (founder, 3 Dec
 * 2026). The pod stamps exactly that on the request (`data.materialized`,
 * backend `stamp-materialized.ts`): `byOp` (what landed), `opCount`,
 * `failedOps` (every member that could not be filed, with its reason),
 * `waiting` (the links that wait for one of them), `notRun`, `skipped`; an
 * older run recorded only its first failure (`failedOp`). The status stays
 * `approval_failed`, so "N of M filed" is derived from the record here, never
 * from the status.
 *
 * Before (proposal e8fc00d6, 2026-10-22) the page said only "Profile not
 * found: trend": the four records that HAD been filed were invisible.
 *
 * Pure and defensive: the input is JSONB from the wire, so every field is
 * read by shape. Returns null for anything that is not a stopped graph (the
 * failure then shows the pod's sentence alone). No words: each surface's
 * catalog says them. Moved from pod admin (`stopped-graph-model.ts`) on
 * 4 Dec 2026.
 */

export interface StoppedItem {
  key: string;
  label: string;
  /** A record the run filed or linked; absent for a link between two. */
  entityId?: string;
  /** The record already existed: the run linked it, it did not create it. */
  linked?: boolean;
}

export interface StoppedGraphReport {
  /** Every op the run was given. */
  total: number;
  /** Ops that landed. */
  filed: number;
  /** The members that could not be filed (1 for a run recorded with only its first). */
  couldNot: number;
  notTried: number;
  /** Ops that wait for a member that could not be filed. */
  waitingCount: number;
  landed: StoppedItem[];
  failed?: StoppedItem & { reason: string };
  /**
   * EVERY member that could not be filed, each with its reason and, for a
   * missing kind, where the kind exists (a capture applies what it can,
   * founder 3 Dec 2026: the rest landed, these wait for a fix).
   */
  failedItems: FailedItem[];
  /** Links that wait for one of `failedItems` (`on` = their keys). */
  waiting: Array<StoppedItem & { on: string[] }>;
  /** The missing kind, when that is why it stopped (for the named sentence). */
  kindMissing?: KindMissingView;
  skipped: Array<StoppedItem & { reason: string }>;
  notRun: StoppedItem[];
}

export interface FailedItem extends StoppedItem {
  reason: string;
  kindMissing?: KindMissingView;
}

export interface KindMissingView {
  kind: string;
  space?: string;
  elsewhere: string[];
}

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : undefined;
const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim() : undefined;
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** `<sourceRef>-><targetRef>:<type>` — the key the pod gives a relation op. */
function parseEdgeKey(key: string): { from: string; to: string } | null {
  const arrow = key.indexOf("->");
  const colon = key.lastIndexOf(":");
  if (arrow <= 0 || colon <= arrow + 2) return null;
  return { from: key.slice(0, arrow), to: key.slice(arrow + 2, colon) };
}

/**
 * How a person knows an op of the request: its title (the review graph
 * first, it resolves a linked record's real title, then the op's own), an
 * edge as "A → B", else its key.
 */
function opLabels(
  data: Rec | undefined,
  graph: unknown
): (key: string, title?: string) => string {
  const titleByRef = new Map<string, string>();
  for (const op of arr(data?.operations)) {
    const o = rec(op);
    const ref = str(o?.ref);
    const title = str(o?.title) ?? str(o?.name);
    if (ref && title) titleByRef.set(ref, title);
  }
  for (const e of arr(rec(graph)?.entities)) {
    const o = rec(e);
    const ref = str(o?.ref);
    const title = str(o?.title);
    if (ref && title) titleByRef.set(ref, title);
  }
  return (key: string, title?: string): string => {
    const edge = parseEdgeKey(key);
    if (edge) {
      return `${titleByRef.get(edge.from) ?? edge.from} → ${
        titleByRef.get(edge.to) ?? edge.to
      }`;
    }
    return titleByRef.get(key) ?? title ?? key;
  };
}

export function stoppedGraphReport(input: {
  data: unknown;
  graph?: unknown;
}): StoppedGraphReport | null {
  const data = rec(input.data);
  const materialized = rec(data?.materialized);
  const total = materialized?.opCount;
  if (typeof total !== "number" || total <= 0) return null;
  const labelOf = opLabels(data, input.graph);
  const itemOf = (v: unknown): StoppedItem | null => {
    const o = rec(v);
    const key = str(o?.key);
    if (!o || !key) return null;
    return { key, label: labelOf(key, str(o.title)) };
  };

  const landed: StoppedItem[] = [];
  for (const [key, entry] of Object.entries(rec(materialized?.byOp) ?? {})) {
    const e = rec(entry);
    if (!e || e.revertedAt) continue;
    const entityId = str(e.entityId);
    landed.push({
      key,
      label: labelOf(key),
      ...(entityId ? { entityId } : {}),
      ...(e.linked === true ? { linked: true } : {}),
    });
  }

  const failedItem = itemOf(materialized?.failedOp);
  const failedReason = str(rec(materialized?.failedOp)?.reason);
  const failed =
    failedItem && failedReason
      ? { ...failedItem, reason: failedReason }
      : undefined;
  const notRun = arr(materialized?.notRun)
    .map(itemOf)
    .filter((i): i is StoppedItem => i !== null);
  const skipped = arr(materialized?.skipped).flatMap((s) => {
    const item = itemOf(s);
    const reason = str(rec(s)?.reason);
    return item && reason ? [{ ...item, reason }] : [];
  });

  const kindMissing =
    rec(data?.failure)?.errorClass === "kind_missing"
      ? kindMissingViewOf(rec(data?.failure)?.kindMissing)
      : undefined;

  // Every member that could not be filed (`failedOps`), else the one the
  // run stopped at.
  const failedItems: FailedItem[] = arr(materialized?.failedOps).flatMap(
    (f) => {
      const item = itemOf(f);
      const reason = str(rec(f)?.reason);
      if (!item || !reason) return [];
      const view =
        rec(f)?.errorClass === "kind_missing"
          ? kindMissingViewOf(rec(f)?.kindMissing)
          : undefined;
      return [{ ...item, reason, ...(view ? { kindMissing: view } : {}) }];
    }
  );
  if (failedItems.length === 0 && failed) {
    failedItems.push({ ...failed, ...(kindMissing ? { kindMissing } : {}) });
  }
  const waiting = arr(materialized?.waiting).flatMap((w) => {
    const item = itemOf(w);
    if (!item) return [];
    const on = arr(rec(w)?.on).filter(
      (k): k is string => typeof k === "string"
    );
    return [{ ...item, on }];
  });

  const couldNot = failedItems.length;
  return {
    total,
    filed: Math.max(
      0,
      total - couldNot - waiting.length - notRun.length - skipped.length
    ),
    couldNot,
    notTried: notRun.length,
    waitingCount: waiting.length,
    landed,
    ...(failed ? { failed } : {}),
    ...(kindMissing ? { kindMissing } : {}),
    failedItems,
    waiting,
    skipped,
    notRun,
  };
}

/** A recorded missing kind, as the page names it. */
function kindMissingViewOf(v: unknown): KindMissingView | undefined {
  const km = rec(v);
  const kind = str(km?.kindName) ?? str(km?.profileSlug);
  if (!kind) return undefined;
  return {
    kind,
    ...(str(km?.workspaceName) ? { space: str(km?.workspaceName) } : {}),
    elsewhere: arr(km?.foundIn)
      .map((f) => str(rec(f)?.name))
      .filter((n): n is string => !!n),
  };
}

/** One part of an APPLIED request that did not apply, and why. */
export interface NotAppliedItem {
  key: string;
  label: string;
  reason: string;
}

/**
 * What an APPROVED request did NOT apply, read from the pod's receipt of it
 * (`data.materialized.receipt`, backend `stamp-materialized.ts`): an op left
 * out (`skipped`, e.g. an update whose record was gone) and, on an op that
 * landed, each part of it that did not (`notApplied`: a role that did not
 * attach, a stage that did not move). One item per reason, in plan order;
 * `[]` when everything applied or the request carries no receipt. Pure and
 * defensive (JSONB from the wire). No words: each surface's catalog says
 * them ("Not applied: <item> — <reason>").
 */
export function notAppliedReport(input: {
  data: unknown;
  graph?: unknown;
}): NotAppliedItem[] {
  const data = rec(input.data);
  const receipt = arr(rec(data?.materialized)?.receipt);
  if (receipt.length === 0) return [];
  const labelOf = opLabels(data, input.graph);
  return receipt.flatMap((entry) => {
    const e = rec(entry);
    const key = str(e?.key);
    if (!e || !key) return [];
    const label = labelOf(key);
    if (e.state === "skipped") {
      const reason = str(e.reason);
      return reason ? [{ key, label, reason }] : [];
    }
    if (e.state === "landed" || e.state === "linked") {
      return arr(e.notApplied).flatMap((r) => {
        const reason = str(r);
        return reason ? [{ key, label, reason }] : [];
      });
    }
    return [];
  });
}
