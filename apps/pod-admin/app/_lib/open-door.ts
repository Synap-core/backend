/**
 * The ONE host door for "open this". A page that is a window of its own (the
 * desktop app's palette) takes every address opened on it and hands it on,
 * instead of leaving. Whoever opens by code asks here first; a link is heard
 * here. With no taker, as in any browser, nothing changes: the page goes.
 */

let taker: ((url: string) => void) | null = null;

/** True when the address was handed on: do not navigate. */
export function handOver(href: string): boolean {
  if (!taker) return false;
  const url = new URL(href, window.location.href);
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  taker(url.href);
  return true;
}

/** Takes what is opened on this page, until the answer is called. */
export function takeOpens(take: (url: string) => void): () => void {
  taker = take;
  // In the capture phase: Next's link leaves a prevented click alone, and
  // the link's own handler (closing the bar) still runs.
  const onClick = (event: MouseEvent) => {
    const link =
      event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (link instanceof HTMLAnchorElement && handOver(link.href))
      event.preventDefault();
  };
  document.addEventListener("click", onClick, true);
  return () => {
    document.removeEventListener("click", onClick, true);
    if (taker === take) taker = null;
  };
}
