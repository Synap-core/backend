/**
 * The command bar's rules, pure (`command-bar.tsx` runs them): who gets the
 * bar, with which role, and where focus goes back when it closes.
 */

import type { ConsoleRole } from "../../../lib/route-policy";

/**
 * Whether this page gets the bar: a signed-in reader only. `signedIn` is the
 * identity the proxy found on the request that loaded the app; a shell that
 * reports a role (`useCommandBarRole`) is a page the proxy let in, so it
 * counts as signed in too (a sign-in that moved on without a full load). A
 * signed-out reader gets no bar, no listener and no request.
 */
export function commandBarEnabled(
  signedIn: boolean,
  reported: ConsoleRole | null
): boolean {
  return signedIn || reported !== null;
}

/**
 * The role the bar offers: the one a shell reported (the console's, after a
 * member preview; an `/open` page's own probe), else the proxy's
 * (`x-pod-console-role`). On a page where the proxy did not ask (`/open` is
 * self-service), its header is absent and `parseConsoleRole` already read it
 * as `member`: a missing answer never offers an admin door.
 */
export function commandBarRole(
  fallback: ConsoleRole,
  reported: ConsoleRole | null
): ConsoleRole {
  return reported ?? fallback;
}

/**
 * The tooltip of the input's icon-only controls (`input-extras.tsx`, the
 * dictation setup door): the side nav's timing, shown soon and gone at once.
 */
export const ICON_TIP = { delay: 300, closeDelay: 0 } as const;

/** What focus can go back to: an element, an iframe included. */
export interface FocusTarget {
  isConnected?: boolean;
  focus: (options?: { preventScroll?: boolean }) => void;
}

/**
 * Gives focus back to where it was when the bar opened. When that was a
 * frame (the chord came from inside it), focusing the iframe element puts
 * the reader back in the frame, on what they were in. Nothing when it has
 * left the page meanwhile.
 */
export function returnFocus(target: FocusTarget | null | undefined): boolean {
  if (!target || target.isConnected === false) return false;
  if (typeof target.focus !== "function") return false;
  target.focus({ preventScroll: true });
  return true;
}

/**
 * What the bar opens on. Only words handed over count (Home's pill): the
 * chord passes nothing and a press passes its event, and both open it empty.
 */
export function handedQuery(query: unknown): string {
  return typeof query === "string" ? query : "";
}
