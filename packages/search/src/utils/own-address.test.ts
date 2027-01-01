import { describe, expect, it } from "vitest";
import { EntityIndexer } from "../indexers/entity-indexer.js";
import { ownHosts, typedHost } from "./own-address.js";

describe("a record's own host", () => {
  it("is read with or without a scheme or www", () => {
    for (const url of [
      "https://mysite.com",
      "mysite.com",
      "http://www.MySite.com/",
    ]) {
      expect(ownHosts({ url })).toEqual(["mysite.com", "www.mysite.com"]);
    }
    expect(ownHosts({ website: "mysite.com" })).toContain("mysite.com");
    expect(typedHost("www.mysite.com")).toBe("mysite.com");
  });

  it("is never the host of one page, of an email, or of several words", () => {
    expect(ownHosts({ url: "https://github.com/a/b" })).toEqual([]);
    expect(ownHosts({ url: "ana@mysite.com" })).toEqual([]);
    expect(typedHost("github.com/a/b")).toBeNull();
    expect(typedHost("mysite com")).toBeNull();
    expect(typedHost("mysite")).toBeNull();
  });
});

describe("the index makes it findable", () => {
  it("puts the record's own host among its search aliases", async () => {
    const at = new Date();
    const doc = await new EntityIndexer().toSearchDocument({
      id: "e1",
      title: "My Site",
      content: null,
      preview: null,
      userId: "u1",
      workspaceId: null,
      createdAt: at,
      updatedAt: at,
      properties: { url: "https://mysite.com" },
    } as never);
    expect(doc.searchAliases).toContain("mysite.com");
  });
});
