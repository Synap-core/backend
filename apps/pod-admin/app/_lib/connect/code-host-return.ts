/**
 * GitHub's return to pod admin: the mark a press leaves, so the page that
 * comes back knows it is the return (used by the connect hook and the Add a
 * source step).
 */

/**
 * GitHub's sign-in is a full-page trip: the page that pressed Connect is gone
 * when the person comes back. The press leaves this mark (session storage,
 * valid for a while), so the page that comes back knows it is the return.
 */
export const CODE_HOST_PRESSED_KEY = "synap.codeHost.pressedAt";
export const CODE_HOST_PRESSED_TTL_MS = 30 * 60_000;

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function storage(): StorageLike | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    // empty-ok: storage blocked; the CP's `codeHost` result still moves the step on
    return null;
  }
}

export function markCodeHostPressed(now = Date.now(), s = storage()): void {
  try {
    s?.setItem(CODE_HOST_PRESSED_KEY, String(now));
  } catch {
    // empty-ok: a mark that cannot be kept only loses the early move-on
  }
}

export function codeHostPressed(now = Date.now(), s = storage()): boolean {
  try {
    const at = Number(s?.getItem(CODE_HOST_PRESSED_KEY));
    return Number.isFinite(at) && at > 0 && now - at < CODE_HOST_PRESSED_TTL_MS;
  } catch {
    // empty-ok: see markCodeHostPressed
    return false;
  }
}

export function clearCodeHostPressed(s = storage()): void {
  try {
    s?.removeItem(CODE_HOST_PRESSED_KEY);
  } catch {
    // empty-ok: see markCodeHostPressed
  }
}
