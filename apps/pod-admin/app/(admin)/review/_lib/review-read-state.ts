/**
 * What the Requests list says about its ONE read (the lens page's Blocking
 * class, `signals.list({ lens: "page" })`): FAILED is not EMPTY.
 *
 *   - `loading`  nothing read yet;
 *   - `rows`     every half was read, and there are rows to show;
 *   - `partial`  rows are shown, but a half of the read failed
 *                (`page.blocking.unreadable`), or a refresh failed over rows
 *                already shown: the list is a floor, said once with Retry;
 *   - `failed`   no row to show and something failed: never "nothing waits";
 *   - `empty`    every half was read and none holds a row for this view.
 *
 * Before this (report 1eb818d9, wave 095fd53a §4.2) the page read the single
 * needs-you lens, which throws on the first failed half: one broken read
 * blanked every request behind "Couldn't load what is waiting for you".
 */

export type ReviewReadState =
  "loading" | "rows" | "partial" | "failed" | "empty";

export interface ReviewRead {
  isLoading: boolean;
  /** The request itself failed (first load, or a refresh over kept rows). */
  isError: boolean;
  /** Halves the pod could not read (`page.blocking.unreadable`). */
  unreadable: readonly string[] | undefined;
}

/** `visible`: the rows this view shows (after its filter). */
export function reviewReadState(
  read: ReviewRead,
  visible: number
): ReviewReadState {
  const somethingFailed = read.isError || (read.unreadable?.length ?? 0) > 0;
  if (visible > 0) return somethingFailed ? "partial" : "rows";
  if (read.isLoading) return "loading";
  return somethingFailed ? "failed" : "empty";
}
