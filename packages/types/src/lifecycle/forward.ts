/**
 * FORWARD MOVES (founder, 4 Dec 2026, request 4520800f): what an approval may
 * still do when the thing moved since the request was filed, and how two
 * successive moves an AI asks for become ONE path request.
 *
 * "Forward" is read off the lifecycle's own declaration, never a second order:
 * the MAIN PATH is its open / active / done options in DECLARED order (the one
 * derivation a step strip draws, {@link stepsFromLifecycle}). A paused or lost
 * option stands off that path: it has no place in the order, so a move from,
 * to or through it is never "forward". The category never goes back either: a
 * declaration listing a done option before an active one does not make
 * done → active a forward step (that is a reopen, and a reopen asks again).
 *
 * Pure: no I/O. The pod decides with it at approval (`entity/transition`) and
 * at filing (`moveStatus`), and projects it on the request's card.
 */
import type { LifecycleCategory, LifecycleOption } from "./option.js";
import { stepsFromLifecycle } from "./steps.js";

type Declaration =
  { readonly options: readonly LifecycleOption[] } | null | undefined;

/** Why a request can no longer apply from where the thing stands now. */
export const FORWARD_REFUSALS = [
  // It went back along the path (Fixed → Fixing).
  "moved_back",
  // It left the path: paused, lost, abandoned, or a status not declared.
  "other_branch",
  // It already stands at, or beyond, the status asked for.
  "at_or_past_target",
  // The lifecycle declares no forward step from where it is to the target.
  "not_declared",
] as const;
export type ForwardRefusal = (typeof FORWARD_REFUSALS)[number];

/**
 * What an approval does when the thing stands at `current` and the request
 * was filed against `filedFrom`, asking for `to`:
 *  - `as_filed`: nothing moved, the request applies as it was filed;
 *  - `forward`: it moved forward along the path and `to` is still ahead, so
 *    the move applies from `current`;
 *  - `refused`: a real conflict, with its reason.
 */
export type ForwardMoveDecision =
  | { kind: "as_filed" }
  | { kind: "forward"; from: string }
  | { kind: "refused"; reason: ForwardRefusal };

const CATEGORY_RANK: Readonly<Record<LifecycleCategory, number>> = {
  open: 0,
  active: 1,
  done: 2,
  // Off the path: never compared (the index check refuses them first).
  paused: -1,
  lost: -1,
};

/** The main path, in declared order: the keys and their categories. */
function mainPath(decl: Declaration): {
  keys: string[];
  category: Map<string, LifecycleCategory>;
} {
  const steps = stepsFromLifecycle(decl, null);
  return {
    keys: steps.map((s) => s.key),
    category: new Map(
      steps.flatMap((s) => (s.category ? [[s.key, s.category]] : []))
    ),
  };
}

/** May the thing go from `a` to `b` forward: later on the path, category never back? */
function isForward(
  path: ReturnType<typeof mainPath>,
  a: string,
  b: string
): boolean {
  const i = path.keys.indexOf(a);
  const j = path.keys.indexOf(b);
  if (i < 0 || j < 0 || j <= i) return false;
  return (
    CATEGORY_RANK[path.category.get(b)!] >= CATEGORY_RANK[path.category.get(a)!]
  );
}

/** The ONE decision: may an approval apply from where the thing stands now? */
export function decideForwardMove(
  decl: Declaration,
  move: {
    /** The status the request was filed against (`expectedFrom`). */
    filedFrom: string | null;
    /** The status the thing stands at now. */
    current: string | null;
    /** The status the request moves it to. */
    to: string;
  }
): ForwardMoveDecision {
  const { filedFrom, current, to } = move;
  if (current === filedFrom) return { kind: "as_filed" };
  const path = mainPath(decl);
  // No place in the order (an initial or undeclared status, a pause, a loss):
  // where it went cannot be called forward.
  if (
    filedFrom === null ||
    current === null ||
    !path.keys.includes(filedFrom) ||
    !path.keys.includes(current)
  ) {
    return { kind: "refused", reason: "other_branch" };
  }
  if (!isForward(path, filedFrom, current)) {
    return { kind: "refused", reason: "moved_back" };
  }
  if (!path.keys.includes(to)) {
    return { kind: "refused", reason: "not_declared" };
  }
  if (path.keys.indexOf(to) <= path.keys.indexOf(current)) {
    return { kind: "refused", reason: "at_or_past_target" };
  }
  if (!isForward(path, current, to)) {
    return { kind: "refused", reason: "not_declared" };
  }
  return { kind: "forward", from: current };
}

/**
 * The steps a request asks for, in order: its `path` when it carries one that
 * ends at `to` and holds only strings, else `[to]`. Read off the stored
 * payload (`proposals.data`), so a malformed path falls back to the one move.
 */
export function movePathOf(payload: {
  readonly to: string;
  readonly path?: unknown;
}): string[] {
  const path = payload.path;
  if (
    Array.isArray(path) &&
    path.length > 0 &&
    path.every((s) => typeof s === "string" && s.length > 0) &&
    path[path.length - 1] === payload.to
  ) {
    return [...(path as string[])];
  }
  return [payload.to];
}

/**
 * What an approval of a path request applies: the steps of `path` (cut at
 * `stopAt`, "Stop at Fixed") still ahead of `current`, each from the one
 * before, starting from `current`. Refused as {@link decideForwardMove}
 * refuses the last step asked for; `stopAt` not a step of the path is
 * refused as `not_declared`.
 */
export function planPathApproval(
  decl: Declaration,
  input: {
    filedFrom: string | null;
    current: string | null;
    path: readonly string[];
    stopAt?: string | null;
  }
):
  | { ok: true; from: string | null; steps: string[] }
  | { ok: false; reason: ForwardRefusal } {
  let steps = [...input.path];
  if (input.stopAt != null) {
    const at = steps.indexOf(input.stopAt);
    if (at < 0) return { ok: false, reason: "not_declared" };
    steps = steps.slice(0, at + 1);
  }
  const end = steps[steps.length - 1]!;
  const decision = decideForwardMove(decl, {
    filedFrom: input.filedFrom,
    current: input.current,
    to: end,
  });
  if (decision.kind === "refused")
    return { ok: false, reason: decision.reason };
  if (decision.kind === "as_filed") {
    return { ok: true, from: input.filedFrom, steps };
  }
  const keys = mainPath(decl).keys;
  const now = keys.indexOf(decision.from);
  return {
    ok: true,
    from: decision.from,
    steps: steps.filter((s) => keys.indexOf(s) > now),
  };
}

/**
 * Two successive moves from the same AI on the same thing, as ONE path: the
 * older request's steps, then the newer target, when both were filed against
 * the same status and every step goes forward along the main path from it.
 * `null` when they do not chain (the newer target is not past the older one,
 * a step is off the path): the two stay separate requests.
 */
export function mergeMovePath(
  decl: Declaration,
  older: { filedFrom: string | null; path: readonly string[] },
  newer: { filedFrom: string | null; to: string }
): string[] | null {
  if (older.filedFrom === null || older.filedFrom !== newer.filedFrom) {
    return null;
  }
  const merged = [...older.path, newer.to];
  const path = mainPath(decl);
  let at = older.filedFrom;
  for (const step of merged) {
    if (!isForward(path, at, step)) return null;
    at = step;
  }
  return merged;
}
