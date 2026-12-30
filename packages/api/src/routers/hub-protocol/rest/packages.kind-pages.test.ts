/**
 * A package that declares the page of one of its kinds (`layoutConfig.kindPages`)
 * is refused, at the door's own schema, when the page cannot hold: a kind the
 * package does not declare, a cell it does not ship, or one kind twice.
 */
import { describe, it, expect } from "vitest";

import { PackageApplySchema } from "./packages.js";

const base = {
  _meta: { slug: "acme" },
  workspaceName: "Acme",
  profiles: [{ slug: "playlist", displayName: "Playlist" }],
  cells: [{ key: "playlist-page", name: "Playlist page", code: "export {}" }],
};
const withPages = (kindPages: unknown[], over: object = {}) =>
  PackageApplySchema.safeParse({
    ...base,
    ...over,
    layoutConfig: { kindPages },
  });
const messages = (r: ReturnType<typeof withPages>) =>
  r.success ? [] : r.error.issues.map((i) => i.message);

describe("a package's declared kind pages", () => {
  it("a kind it declares, on a cell it ships: accepted, and kept", () => {
    const r = withPages([
      { kind: "playlist", cell: "cell:acme:playlist-page" },
    ]);
    expect(r.success).toBe(true);
    if (r.success)
      expect(r.data.layoutConfig?.kindPages).toEqual([
        { kind: "playlist", cell: "cell:acme:playlist-page" },
      ]);
  });

  it("a cell the package does not ship: refused", () => {
    const r = withPages([{ kind: "playlist", cell: "cell:acme:elsewhere" }]);
    expect(messages(r).join()).toContain("does not ship");
  });

  it("a kind the package does not declare: refused", () => {
    const r = withPages([{ kind: "song", cell: "cell:acme:playlist-page" }]);
    expect(messages(r).join()).toContain("does not declare");
  });

  it("one kind twice: refused", () => {
    const r = withPages([
      { kind: "playlist", cell: "cell:acme:playlist-page" },
      { kind: "playlist", cell: "cell:acme:playlist-page" },
    ]);
    expect(messages(r).join()).toContain("two declared pages");
  });

  it("a cell may say it is a page: kept, not stripped", () => {
    const r = withPages([], {
      cells: [{ ...base.cells[0], presentation: "page" }],
    });
    expect(r.success && r.data.cells?.[0]?.presentation).toBe("page");
  });
});
