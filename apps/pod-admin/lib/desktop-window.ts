/**
 * A page shown in a window of Synap's desktop app (its user agent carries
 * `SynapDesktop/<version>`). The app opens one thing per window and has its
 * own palette and settings, so the console's bars are left out there.
 *
 * It decides what is DRAWN only: a browser that claims the name sees fewer
 * bars, never more data. The user agent, not a query: it is still there after
 * a sign-in redirect and on every link followed.
 */
export function isDesktopWindow(userAgent: string | null | undefined): boolean {
  return /(?:^|\s)SynapDesktop\/\d/.test(userAgent ?? "");
}
