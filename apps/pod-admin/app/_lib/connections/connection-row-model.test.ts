import { describe, expect, it } from "vitest";
import { addAnotherHref, rowViewOf } from "./connection-row-model";

const card = {
  id: "c1",
  provider: "spotify",
  kind: "account" as const,
  name: "Spotify",
  store: "connection",
  ownerName: "Ada",
  ownedByCaller: true,
  account: "me@x.test",
  state: "live" as const,
};

describe("rowViewOf", () => {
  it("a failed read is its own view, never empty", () => {
    expect(rowViewOf({ state: "failed" })).toEqual({ view: "failed" });
  });
  it("loading is not empty", () => {
    expect(rowViewOf({ state: "loading" })).toEqual({ view: "loading" });
  });
  it("an answered read with none is empty", () => {
    expect(rowViewOf({ state: "ok", connections: [], partial: false })).toEqual(
      { view: "empty" }
    );
  });
  it("cards keep their order and the partial mark", () => {
    expect(
      rowViewOf({ state: "ok", connections: [card], partial: true })
    ).toEqual({ view: "cards", connections: [card], partial: true });
  });
});

describe("addAnotherHref", () => {
  it("opens Add a source on the service and comes back to the page", () => {
    expect(
      addAnotherHref({ service: "spotify", returnTo: "/open/capability/abc" })
    ).toBe(
      "/sources/add?step=service&service=spotify&add=1&return=%2Fopen%2Fcapability%2Fabc"
    );
  });
  it("drops a return that is not a path of this console", () => {
    expect(
      addAnotherHref({ service: "spotify", returnTo: "https://evil.test/x" })
    ).toBe("/sources/add?step=service&service=spotify&add=1");
    expect(addAnotherHref({ service: null, returnTo: "//evil.test" })).toBe(
      "/sources/add"
    );
  });
  it("a reconnect names the one connection it replaces, and adds nothing", () => {
    expect(
      addAnotherHref({ service: "spotify", returnTo: null, replaces: "brk-1" })
    ).toBe("/sources/add?step=service&service=spotify&replaces=brk-1");
  });
  it("a service the marks do not know opens the plain list", () => {
    expect(addAnotherHref({ service: null, returnTo: "/a" })).toBe(
      "/sources/add?return=%2Fa"
    );
  });
});
