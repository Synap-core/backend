// @vitest-environment jsdom
/**
 * The one door to `/login` (`lib/sign-in-href.ts`): what a link built there
 * brings the person back to, read back the way `/login` reads it.
 *
 * Rows, each ruling out a wrong rule:
 *  - path, query and hash all survive the round trip (rules out "path
 *    only", which dropped `/device?code=…` and every anchor);
 *  - `refresh` and `credential` are carried (rules out a re-auth link that
 *    lets a signed-in person straight through);
 *  - an off-origin or `/login` destination becomes `/` (rules out "any
 *    string", an open redirect);
 *  - `hereNow` reads path, query AND hash (rules out the pathname-only read
 *    `apps/[publicId]` had);
 *  - `flowDestination` unwraps both shapes a flow's `return_to` takes, and
 *    refuses another origin.
 */
import { afterEach, describe, expect, it } from "vitest";
import { flowDestination, hereNow, signInHref } from "./sign-in-href";
import { safeReturnTo } from "./safe-return-to";

const ORIGIN = "https://pod-admin.example.com";

/** What `/login` would read from the link: its `return`, its flags. */
function read(href: string) {
  const url = new URL(href, ORIGIN);
  return {
    path: url.pathname,
    returnTo: safeReturnTo(url.searchParams.get("return") ?? undefined),
    refresh: url.searchParams.get("refresh"),
    credential: url.searchParams.get("credential"),
  };
}

afterEach(() => {
  window.history.replaceState({}, "", "/");
});

describe("signInHref", () => {
  it("keeps path, query and hash of the destination", () => {
    const dest = "/device?code=ABCD-EFGH&x=a b#two-factor";
    const link = read(signInHref(dest));
    expect(link.path).toBe("/login");
    expect(link.returnTo).toBe(safeReturnTo(dest));
    expect(new URL(link.returnTo, ORIGIN).hash).toBe("#two-factor");
    expect(new URL(link.returnTo, ORIGIN).searchParams.get("code")).toBe(
      "ABCD-EFGH"
    );
    expect(link.refresh).toBeNull();
  });

  it("carries a re-auth and a pod-only credential", () => {
    const link = read(
      signInHref("/start/access", { refresh: true, credential: "pod" })
    );
    expect(link).toEqual({
      path: "/login",
      returnTo: "/start/access",
      refresh: "1",
      credential: "pod",
    });
  });

  it("refuses a destination off this origin, or /login itself", () => {
    for (const bad of [
      "https://evil.example/x",
      "//evil.example/x",
      "/\\evil.example",
      "/login?return=/x",
    ]) {
      expect(read(signInHref(bad)).returnTo, bad).toBe("/");
      expect(signInHref(bad), bad).not.toContain("evil");
    }
  });
});

describe("hereNow", () => {
  it("reads path, query and hash", () => {
    window.history.replaceState({}, "", "/apps/abc?tab=2#top");
    expect(hereNow()).toBe("/apps/abc?tab=2#top");
  });
});

describe("flowDestination", () => {
  it("a re-auth flow returns to the destination itself", () => {
    expect(flowDestination(`${ORIGIN}/start/access#two-factor`, ORIGIN)).toBe(
      "/start/access#two-factor"
    );
  });

  it("a first sign-in flow returns to /login, whose own return is the destination", () => {
    expect(
      flowDestination(
        `${ORIGIN}/login?return=${encodeURIComponent("/start/access")}`,
        ORIGIN
      )
    ).toBe("/start/access");
    expect(flowDestination(`${ORIGIN}/login`, ORIGIN)).toBeNull();
  });

  it("refuses another origin, and names nothing for no return_to", () => {
    expect(flowDestination("https://evil.example/start", ORIGIN)).toBeNull();
    expect(
      flowDestination(
        `${ORIGIN}/login?return=${encodeURIComponent("https://evil.example")}`,
        ORIGIN
      )
    ).toBe("/");
    expect(flowDestination(undefined, ORIGIN)).toBeNull();
  });
});
