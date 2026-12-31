/**
 * The one host door for "open this" (`open-door.ts`), as a frame's links
 * reach it (`browserFrameLinkEnv`): with a taker nothing navigates and the
 * whole address is handed on; with none, the browser goes as it always did.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { handOver, takeOpens } from "./open-door";
import {
  asksForAnotherSite,
  browserFrameLinkEnv,
} from "./object/content/html-frame-links";

const assign = vi.fn();
const open = vi.fn();

beforeEach(() => {
  const href = "https://admin.pod.test/desktop/palette";
  vi.stubGlobal("window", {
    location: { href, origin: new URL(href).origin, assign },
    open,
  });
  vi.stubGlobal("document", {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("what a frame opens", () => {
  const env = browserFrameLinkEnv(() => undefined);

  it("in a browser: the page goes, or a tab opens", () => {
    env.here("/open/entity/e1");
    env.newTab("https://site.test/a");
    expect(assign).toHaveBeenCalledWith("/open/entity/e1");
    expect(open).toHaveBeenCalledOnce();
  });

  it("with a taker: handed on whole, and the page stays; let go, it goes again", () => {
    const taken = vi.fn();
    const letGo = takeOpens(taken);
    env.here("/open/entity/e1");
    env.newTab("https://site.test/a");
    expect(taken.mock.calls).toEqual([
      ["https://admin.pod.test/open/entity/e1"],
      ["https://site.test/a"],
    ]);
    expect(assign).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    letGo();
    env.here("/home");
    expect(assign).toHaveBeenCalledWith("/home");
  });

  it("hands on web addresses only", () => {
    const taken = vi.fn();
    const letGo = takeOpens(taken);
    for (const href of ["javascript:alert(1)", "file:///etc", "mailto:a@b.c"])
      expect(handOver(href), href).toBe(false);
    expect(taken).not.toHaveBeenCalled();
    letGo();
  });

  it("knows another site from the console's own pages", () => {
    const link = (href: string) => ({
      type: "synap:navigate",
      href,
      newTab: false,
    });
    expect(asksForAnotherSite(link("https://site.test/a"))).toBe(true);
    expect(
      asksForAnotherSite(link("https://admin.pod.test/open/entity/e1"))
    ).toBe(false);
    expect(asksForAnotherSite({ type: "synap:command-bar:dismiss" })).toBe(
      false
    );
  });
});
