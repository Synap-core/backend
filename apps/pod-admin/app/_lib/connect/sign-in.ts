/**
 * The ONE web start of a provider sign-in (P2 slice 4): open a tab inside the
 * person's press, then point it at the broker's hosted page once the pod hands
 * it over. PURE over a window-like opener so it is tested at the seam; the hook
 * that calls `connectors.session` with it is `useStartSignIn`
 * (`provider-connect.tsx`), shared by every web connect: the capability page,
 * an install's setup, the Accounts landing and Review's provide-a-connection
 * ask. Before this file, Review's ask hand-rolled its own `window.open` +
 * `connectors.session` twin (`ask-answer.tsx`).
 */

import { safeConnectLink } from "../../(admin)/review/_lib/provide-connect";

/** The slice of a browser tab this reads and writes. */
export interface SignInTab {
  closed: boolean;
  opener: unknown;
  location: { href: string };
  close(): void;
}

export type OpenTab = (url: string, target: string) => SignInTab | null;

/**
 * Opened NOW, inside the press, so the browser lets it through; blank until
 * the pod answers. The opener is cut so the broker's page cannot reach back.
 */
export function openSignInTab(open: OpenTab): SignInTab | null {
  const tab = open("", "_blank");
  if (tab) tab.opener = null;
  return tab;
}

export type PointedSignIn =
  | { ok: true; link: string; blocked: boolean }
  | { ok: false };

/**
 * Point the tab at the pod's sign-in link. A link that is not a web address is
 * never opened (the tab is closed). `blocked`: the browser refused the tab or
 * it was closed meanwhile, so the page offers the link to open by hand.
 */
export function pointSignInTab(
  tab: SignInTab | null,
  connectLink: unknown
): PointedSignIn {
  const link = safeConnectLink(connectLink);
  if (!link) {
    tab?.close();
    return { ok: false };
  }
  const blocked = !tab || tab.closed;
  if (!blocked) tab.location.href = link;
  return { ok: true, link, blocked };
}
