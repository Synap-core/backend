/**
 * The one web start of a sign-in, at the seam (`sign-in.ts`): the tab opened
 * inside the press loses its opener, a non-web link is never opened, and a
 * blocked tab hands the link to the page.
 */
import { describe, expect, it } from "vitest";
import {
  followSignInLink,
  openSignInTab,
  pointSignInTab,
  type SignInTab,
} from "./sign-in";

function fakeTab(): SignInTab & { closedBy: number } {
  const tab = {
    closed: false,
    opener: {} as unknown,
    location: { href: "" },
    closedBy: 0,
    close() {
      tab.closed = true;
      tab.closedBy += 1;
    },
  };
  return tab;
}

describe("openSignInTab", () => {
  it("opens a blank tab in a new window and cuts its opener", () => {
    const tab = fakeTab();
    const calls: Array<[string, string]> = [];
    const opened = openSignInTab((url, target) => {
      calls.push([url, target]);
      return tab;
    });
    expect(calls).toEqual([["", "_blank"]]);
    expect(opened).toBe(tab);
    expect(tab.opener).toBeNull();
  });

  it("a refused tab is null, not an error", () => {
    expect(openSignInTab(() => null)).toBeNull();
  });
});

describe("pointSignInTab", () => {
  it("points the open tab at the pod's https sign-in", () => {
    const tab = fakeTab();
    const r = pointSignInTab(tab, "https://connect.example/s/abc");
    expect(r).toEqual({
      ok: true,
      link: "https://connect.example/s/abc",
      blocked: false,
    });
    expect(tab.location.href).toBe("https://connect.example/s/abc");
  });

  it("never opens a script link: closes the tab, answers not ok", () => {
    const tab = fakeTab();
    expect(pointSignInTab(tab, "javascript:alert(1)")).toEqual({ ok: false });
    expect(tab.closedBy).toBe(1);
    expect(tab.location.href).toBe("");
  });

  it("a blocked or closed tab hands the link over to open by hand", () => {
    expect(pointSignInTab(null, "https://c.example/x")).toEqual({
      ok: true,
      link: "https://c.example/x",
      blocked: true,
    });
    const closed = fakeTab();
    closed.closed = true;
    expect(pointSignInTab(closed, "https://c.example/x")).toMatchObject({
      blocked: true,
    });
    expect(closed.location.href).toBe("");
  });
});

describe("followSignInLink", () => {
  it("leaves the mark, then takes this window to the pod's https sign-in", () => {
    const order: string[] = [];
    const r = followSignInLink(
      (url) => order.push(`assign ${url}`),
      "https://connect.example/s/abc",
      () => order.push("mark")
    );
    expect(r).toEqual({
      ok: true,
      link: "https://connect.example/s/abc",
      blocked: false,
    });
    // The mark first: the page is gone the moment it navigates.
    expect(order).toEqual(["mark", "assign https://connect.example/s/abc"]);
  });

  it("never navigates to a link that is not a web address", () => {
    for (const bad of [
      "javascript:alert(1)",
      "data:text/html,x",
      "//evil.example/x",
      "",
      null,
      42,
    ]) {
      const order: string[] = [];
      const r = followSignInLink(
        (url) => order.push(url),
        bad,
        () => order.push("mark")
      );
      expect(r).toEqual({ ok: false });
      expect(order).toEqual([]);
    }
  });
});
