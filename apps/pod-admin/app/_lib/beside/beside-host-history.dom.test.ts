// @vitest-environment jsdom
/**
 * The beside host writes `?beside=` with `history.replaceState`, and Next
 * keeps `useSearchParams` in step with it ONLY for a call that is not its
 * own: Next's patched `replaceState` skips the sync when the state passed
 * carries `__NA` (Next 16, `app-router.js`). Passing the entry's own state
 * (which carries `__NA`) made every beside door write the address and open
 * nothing (dogfood, 18 Dec 2026: History on a document did nothing until a
 * reload).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { BROWSER } from "./beside-host";

afterEach(() => vi.restoreAllMocks());

describe("the beside host's address write", () => {
  it("never hands Next its own state back: Next syncs useSearchParams", () => {
    // The entry as Next leaves it on an app-router page.
    window.history.replaceState({ __NA: true }, "", "/open/document/d1");
    const spy = vi.spyOn(window.history, "replaceState");
    BROWSER.replace("/open/document/d1?beside=time%3Ad1");
    expect(spy).toHaveBeenCalledTimes(1);
    const [state, , url] = spy.mock.calls[0]!;
    expect((state as { __NA?: unknown } | null)?.__NA).toBeUndefined();
    expect(url).toBe("/open/document/d1?beside=time%3Ad1");
  });
});
